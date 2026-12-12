/**
 * Bayi paneli Canlı Harita → Kuryeler izleme ve Telegram uyarıları:
 *
 * 1. Eksik kurye (toplam + araç tipi) — fingerprint değişince
 * 2. Mola/meşgul geçiş (status 200) — anında
 * 3. Uzun süre: dönüş ≥15 dk, mola ≥20 dk, meşgul >2 dk
 * 4. Sisteme giriş / çıkış
 * 5. Saatlik depo durumu
 * 6. 08:00 giriş yapanlar listesi
 * 7. Gün sonu: depo başına eksik dakika / eksiksiz kapanış
 *
 * fleetVehicleType: 200=moto, 400=car, 500=eBike
 * Chat: TELEGRAM_COURIER_ALERT_CHAT_ID
 */
import {
  PICKER_STATS_WAREHOUSE_IDS,
  PICKER_STATS_WAREHOUSES,
  type FranchiseWarehouse,
} from "./franchiseWarehouses";
import { gatewayJson } from "./getirDpsReportService";
import { getGetirFranchiseToken } from "./getirTokenService";
import {
  emptyCourierMonitorState,
  istanbulDayKey,
  istanbulHourKey,
  readCourierMonitorState,
  shortageFingerprint,
  writeCourierMonitorState,
  type CourierMonitorState,
  type CourierPrevStatus,
} from "./courierMonitorState";
import {
  cacheCoversLocalDay,
  parseWeeklyCourierPlanSlots,
  plannedTypesAtLocalHour,
  readCourierPlanWeekCache,
  refreshCourierPlanWeekFromApi,
} from "./courierPlanCache";

const GATEWAY = "https://franchise-api-gateway.getirapi.com";
export const IZMIR_CITY_ID = "5dcf11d00000010002000000";
/** Dönüşte uyarı eşiği (dakika) — eşiği geçince */
export const RETURNING_THRESHOLD_MINUTES = 15;
/** Mola uzun süre (dakika) — süre dolunca (≥) */
export const MOLA_LONG_THRESHOLD_MINUTES = 20;
/** Meşgul uzun süre (dakika) — eşiği geçince (>) */
export const BUSY_LONG_THRESHOLD_MINUTES = 2;
/** Sabah giriş listesi saati (İstanbul) */
export const MORNING_LOGIN_HOUR = 8;
/** @deprecated alias */
export const LONG_STATUS_THRESHOLD_MINUTES = RETURNING_THRESHOLD_MINUTES;

export type CourierVehicleKind = "moto" | "car" | "eBike";

export const FLEET_VEHICLE_TYPE_TO_KIND: Readonly<Record<number, CourierVehicleKind>> = {
  200: "moto",
  400: "car",
  500: "eBike",
};

export const COURIER_VEHICLE_KIND_LABELS: Record<CourierVehicleKind, string> = {
  moto: "Motor",
  car: "Araç",
  eBike: "Elektrikli bisiklet",
};

const PLAN_TYPE_KEYS: readonly CourierVehicleKind[] = ["moto", "car", "eBike"];

const EXCLUDED_ALERT_COURIER_NAMES = new Set<string>(["muharrem özmen"]);

function normalizeCourierName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLocaleLowerCase("tr-TR");
}

/** Sebep metninde "mola" varsa mola, yoksa meşgul. */
export function classifyBusyReason(reason?: string | null): "mola" | "busy" {
  if (!reason) return "busy";
  const n = reason.toLocaleLowerCase("tr-TR");
  return n.includes("mola") ? "mola" : "busy";
}

export function courierStatusLabel(status: number, reason?: string): string {
  if (status === 100) return "Müsait";
  if (status === 200) {
    return classifyBusyReason(reason) === "mola" ? "Mola" : "Meşgul";
  }
  if (status === 900) return "Dönüşte";
  if (status >= 500 && status <= 800) return "Siparişte";
  return `Durum ${status}`;
}

export function istanbulHourNumber(date = new Date()): number {
  const hour = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Istanbul",
    hour: "2-digit",
    hour12: false,
  }).format(date);
  return Number.parseInt(hour, 10);
}

export interface CourierStatusBreakdown {
  total: number;
  available: number;
  onOrder: number;
  returning: number;
  busy: number;
}

export interface VehicleTypeCounts {
  moto: number;
  car: number;
  eBike: number;
  unknown: number;
}

export interface VehicleTypeShortage {
  kind: CourierVehicleKind;
  planned: number;
  active: number;
  shortage: number;
}

export interface WarehouseCourierSnapshot {
  warehouseId: string;
  warehouseName: string;
  planned: number;
  active: number;
  shortage: number;
  plannedByType: Pick<VehicleTypeCounts, CourierVehicleKind>;
  activeByType: VehicleTypeCounts;
  typeShortages: VehicleTypeShortage[];
  breakdown: CourierStatusBreakdown;
}

export type LongStatusKind = "returning" | "mola" | "busy";

export interface LongStatusCourierAlert {
  courierId: string;
  courierName: string;
  warehouseId: string;
  warehouseName: string;
  kind: LongStatusKind;
  reason?: string;
  minutes: number;
  statusLastChangedAt: string;
}

export interface LoggedInCourier {
  courierId: string;
  courierName: string;
  warehouseId: string;
  warehouseName: string;
  statusLabel: string;
}

export interface MolaEnterAlert {
  courierId: string;
  courierName: string;
  warehouseId: string;
  warehouseName: string;
  reason?: string;
  statusLastChangedAt: string;
}

export interface CourierSessionAlert {
  courierId: string;
  courierName: string;
  warehouseId: string;
  warehouseName: string;
  kind: "login" | "logout";
}

export interface CourierShortageCheckResult {
  checkedAt: string;
  warehouses: WarehouseCourierSnapshot[];
  shortages: WarehouseCourierSnapshot[];
  longStatusAlerts: LongStatusCourierAlert[];
  molaEnterAlerts: MolaEnterAlert[];
  sessionAlerts: CourierSessionAlert[];
  morningLoginCouriers: LoggedInCourier[];
  hourlySent: boolean;
  dailySent: boolean;
  morningSent: boolean;
  alertSent: boolean;
  alertError?: string;
}

function emptyBreakdown(): CourierStatusBreakdown {
  return { total: 0, available: 0, onOrder: 0, returning: 0, busy: 0 };
}

function emptyTypeCounts(): VehicleTypeCounts {
  return { moto: 0, car: 0, eBike: 0, unknown: 0 };
}

function emptyPlannedTypes(): Pick<VehicleTypeCounts, CourierVehicleKind> {
  return { moto: 0, car: 0, eBike: 0 };
}

function sumKnownTypes(c: Pick<VehicleTypeCounts, CourierVehicleKind>): number {
  return c.moto + c.car + c.eBike;
}

export function fleetVehicleTypeToKind(type: unknown): CourierVehicleKind | null {
  if (typeof type !== "number" || !Number.isFinite(type)) return null;
  return FLEET_VEHICLE_TYPE_TO_KIND[type] ?? null;
}

export function parseCourierPlanByType(
  json: unknown,
  nowMs: number = Date.now()
): Map<string, Pick<VehicleTypeCounts, CourierVehicleKind>> {
  const result = new Map<string, Pick<VehicleTypeCounts, CourierVehicleKind>>();

  // Haftalık panel formatı: { courierPlan: [{ startDateL, warehouseId, courierPlanByCourierType }] }
  const weekly = (json as { courierPlan?: unknown } | null)?.courierPlan;
  if (Array.isArray(weekly) && weekly.length > 0) {
    const slots = parseWeeklyCourierPlanSlots(json);
    for (const [id, counts] of plannedTypesAtLocalHour(slots, nowMs)) {
      result.set(id, counts);
    }
    return result;
  }

  // Eski anlık format: { warehouse: [{ warehouseId, courierPlanByCourierType }] }
  const list = (json as { warehouse?: unknown } | null)?.warehouse;
  if (!Array.isArray(list)) return result;

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as {
      warehouseId?: unknown;
      courierPlanByCourierType?: unknown;
    };
    if (typeof rec.warehouseId !== "string" || !rec.warehouseId) continue;

    const counts = emptyPlannedTypes();
    const plan = rec.courierPlanByCourierType;
    if (plan && typeof plan === "object") {
      for (const key of PLAN_TYPE_KEYS) {
        const value = (plan as Record<string, unknown>)[key];
        if (typeof value === "number" && Number.isFinite(value) && value > 0) {
          counts[key] = Math.floor(value);
        }
      }
    }
    result.set(rec.warehouseId, counts);
  }
  return result;
}

export function parseCourierPlanByWarehouse(json: unknown): Map<string, number> {
  const byType = parseCourierPlanByType(json);
  const result = new Map<string, number>();
  for (const [id, counts] of byType) {
    result.set(id, sumKnownTypes(counts));
  }
  return result;
}

export function countActiveCouriersByWarehouse(
  json: unknown
): Map<string, CourierStatusBreakdown> {
  const detailed = countActiveCouriersDetailed(json);
  const result = new Map<string, CourierStatusBreakdown>();
  for (const [id, row] of detailed) {
    result.set(id, row.breakdown);
  }
  return result;
}

export function countActiveCouriersDetailed(
  json: unknown
): Map<string, { breakdown: CourierStatusBreakdown; byType: VehicleTypeCounts }> {
  const result = new Map<string, { breakdown: CourierStatusBreakdown; byType: VehicleTypeCounts }>();
  const list = (json as { couriers?: unknown } | null)?.couriers;
  if (!Array.isArray(list)) return result;

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as {
      warehouse?: unknown;
      status?: unknown;
      fleetVehicleType?: unknown;
    };
    if (typeof rec.warehouse !== "string" || !rec.warehouse) continue;

    let row = result.get(rec.warehouse);
    if (!row) {
      row = { breakdown: emptyBreakdown(), byType: emptyTypeCounts() };
      result.set(rec.warehouse, row);
    }
    row.breakdown.total += 1;
    const status = typeof rec.status === "number" ? rec.status : -1;
    if (status === 100) row.breakdown.available += 1;
    else if (status === 200) row.breakdown.busy += 1;
    else if (status === 900) row.breakdown.returning += 1;
    else if (status >= 500 && status <= 800) row.breakdown.onOrder += 1;

    const kind = fleetVehicleTypeToKind(rec.fleetVehicleType);
    if (kind) row.byType[kind] += 1;
    else row.byType.unknown += 1;
  }
  return result;
}

/**
 * Uzun süre: dönüş >15 dk, mola ≥20 dk, meşgul >2 dk.
 * thresholdMinutes verilirse geriye uyumluluk: yalnız dönüşte o eşik.
 */
export function findLongStatusCouriers(
  json: unknown,
  nowMs: number,
  warehouses: readonly FranchiseWarehouse[] = PICKER_STATS_WAREHOUSES,
  thresholdMinutes?: number
): LongStatusCourierAlert[] {
  const list = (json as { couriers?: unknown } | null)?.couriers;
  if (!Array.isArray(list)) return [];

  const warehouseNames = new Map(warehouses.map((w) => [w.id, w.name]));
  const returningOnly =
    typeof thresholdMinutes === "number" ? thresholdMinutes * 60_000 : null;
  const alerts: LongStatusCourierAlert[] = [];

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as {
      _id?: unknown;
      name?: unknown;
      warehouse?: unknown;
      status?: unknown;
      statusLastChangedAt?: unknown;
      lastBusyOption?: { tr?: unknown } | null;
    };

    if (typeof rec.warehouse !== "string") continue;
    const wName = warehouseNames.get(rec.warehouse);
    if (!wName) continue;

    const status = typeof rec.status === "number" ? rec.status : -1;
    if (status !== 900 && status !== 200) continue;
    if (returningOnly !== null && status !== 900) continue;

    if (typeof rec.statusLastChangedAt !== "string") continue;
    const changedMs = Date.parse(rec.statusLastChangedAt);
    if (!Number.isFinite(changedMs)) continue;

    const elapsedMs = nowMs - changedMs;
    const reason =
      typeof rec.lastBusyOption?.tr === "string" && rec.lastBusyOption.tr.trim()
        ? rec.lastBusyOption.tr.trim()
        : undefined;

    let kind: LongStatusKind;
    let over = false;
    if (status === 900) {
      kind = "returning";
      const thr = returningOnly ?? RETURNING_THRESHOLD_MINUTES * 60_000;
      over = elapsedMs > thr;
    } else {
      kind = classifyBusyReason(reason);
      over =
        kind === "mola"
          ? elapsedMs >= MOLA_LONG_THRESHOLD_MINUTES * 60_000
          : elapsedMs > BUSY_LONG_THRESHOLD_MINUTES * 60_000;
    }
    if (!over) continue;

    const courierName =
      typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : "Bilinmeyen kurye";
    if (EXCLUDED_ALERT_COURIER_NAMES.has(normalizeCourierName(courierName))) continue;

    alerts.push({
      courierId: typeof rec._id === "string" ? rec._id : "",
      courierName,
      warehouseId: rec.warehouse,
      warehouseName: wName,
      kind,
      ...(reason ? { reason } : {}),
      minutes: Math.floor(elapsedMs / 60_000),
      statusLastChangedAt: rec.statusLastChangedAt,
    });
  }

  return alerts.sort((a, b) => b.minutes - a.minutes || a.courierName.localeCompare(b.courierName, "tr"));
}

/** Sisteme giriş yapmış (isLoggedIn filter sonucu) kuryeler. */
export function listLoggedInCouriers(
  json: unknown,
  warehouses: readonly FranchiseWarehouse[] = PICKER_STATS_WAREHOUSES
): LoggedInCourier[] {
  const list = (json as { couriers?: unknown } | null)?.couriers;
  if (!Array.isArray(list)) return [];

  const warehouseNames = new Map(warehouses.map((w) => [w.id, w.name]));
  const out: LoggedInCourier[] = [];

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as {
      _id?: unknown;
      name?: unknown;
      warehouse?: unknown;
      status?: unknown;
      lastBusyOption?: { tr?: unknown } | null;
    };
    if (typeof rec.warehouse !== "string") continue;
    const wName = warehouseNames.get(rec.warehouse);
    if (!wName) continue;

    const courierName =
      typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : "Bilinmeyen kurye";
    if (EXCLUDED_ALERT_COURIER_NAMES.has(normalizeCourierName(courierName))) continue;

    const status = typeof rec.status === "number" ? rec.status : -1;
    const reason =
      typeof rec.lastBusyOption?.tr === "string" && rec.lastBusyOption.tr.trim()
        ? rec.lastBusyOption.tr.trim()
        : undefined;

    out.push({
      courierId: typeof rec._id === "string" ? rec._id : "",
      courierName,
      warehouseId: rec.warehouse,
      warehouseName: wName,
      statusLabel: courierStatusLabel(status, reason),
    });
  }

  return out.sort(
    (a, b) =>
      a.warehouseName.localeCompare(b.warehouseName, "tr") ||
      a.courierName.localeCompare(b.courierName, "tr")
  );
}

/**
 * Önceki tick'te login listesinde olup şimdi olan / olmayanlar.
 * İlk baseline (prev boş) spam olmasın diye boş döner.
 */
export function findLoginLogoutAlerts(
  json: unknown,
  prevCouriers: Record<string, CourierPrevStatus>,
  warehouses: readonly FranchiseWarehouse[] = PICKER_STATS_WAREHOUSES
): CourierSessionAlert[] {
  if (Object.keys(prevCouriers).length === 0) return [];

  const current = snapshotCouriersFromJson(json);
  const warehouseNames = new Map(warehouses.map((w) => [w.id, w.name]));
  const alerts: CourierSessionAlert[] = [];

  for (const [id, cur] of Object.entries(current)) {
    if (prevCouriers[id]) continue;
    const wName = warehouseNames.get(cur.warehouseId);
    if (!wName) continue;
    const courierName = cur.name.trim() || "Bilinmeyen kurye";
    if (EXCLUDED_ALERT_COURIER_NAMES.has(normalizeCourierName(courierName))) continue;
    alerts.push({
      courierId: id,
      courierName,
      warehouseId: cur.warehouseId,
      warehouseName: wName,
      kind: "login",
    });
  }

  for (const [id, prev] of Object.entries(prevCouriers)) {
    if (current[id]) continue;
    const wName = warehouseNames.get(prev.warehouseId) ?? warehouseNameFallback(prev.warehouseId, warehouses);
    if (!wName) continue;
    const courierName = prev.name.trim() || "Bilinmeyen kurye";
    if (EXCLUDED_ALERT_COURIER_NAMES.has(normalizeCourierName(courierName))) continue;
    alerts.push({
      courierId: id,
      courierName,
      warehouseId: prev.warehouseId,
      warehouseName: wName,
      kind: "logout",
    });
  }

  return alerts.sort(
    (a, b) =>
      a.kind.localeCompare(b.kind) ||
      a.warehouseName.localeCompare(b.warehouseName, "tr") ||
      a.courierName.localeCompare(b.courierName, "tr")
  );
}

function warehouseNameFallback(
  id: string,
  warehouses: readonly FranchiseWarehouse[]
): string | undefined {
  return warehouses.find((w) => w.id === id)?.name;
}

/** Status 200'e yeni geçenler (önceki durum farklı veya yeni kurye). */
export function findMolaEnterAlerts(
  json: unknown,
  prevCouriers: Record<string, CourierPrevStatus>,
  warehouses: readonly FranchiseWarehouse[] = PICKER_STATS_WAREHOUSES
): MolaEnterAlert[] {
  const list = (json as { couriers?: unknown } | null)?.couriers;
  if (!Array.isArray(list)) return [];

  const warehouseNames = new Map(warehouses.map((w) => [w.id, w.name]));
  const alerts: MolaEnterAlert[] = [];

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as {
      _id?: unknown;
      name?: unknown;
      warehouse?: unknown;
      status?: unknown;
      statusLastChangedAt?: unknown;
      lastBusyOption?: { tr?: unknown } | null;
    };

    if (typeof rec._id !== "string" || typeof rec.warehouse !== "string") continue;
    const wName = warehouseNames.get(rec.warehouse);
    if (!wName) continue;
    if (rec.status !== 200) continue;
    if (typeof rec.statusLastChangedAt !== "string") continue;

    const courierName =
      typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : "Bilinmeyen kurye";
    if (EXCLUDED_ALERT_COURIER_NAMES.has(normalizeCourierName(courierName))) continue;

    const prev = prevCouriers[rec._id];
    const isNewMola =
      !prev ||
      prev.status !== 200 ||
      prev.statusLastChangedAt !== rec.statusLastChangedAt;
    if (!isNewMola) continue;

    const reason =
      typeof rec.lastBusyOption?.tr === "string" && rec.lastBusyOption.tr.trim()
        ? rec.lastBusyOption.tr.trim()
        : undefined;

    alerts.push({
      courierId: rec._id,
      courierName,
      warehouseId: rec.warehouse,
      warehouseName: wName,
      ...(reason ? { reason } : {}),
      statusLastChangedAt: rec.statusLastChangedAt,
    });
  }

  return alerts;
}

export function evaluateCourierShortage(
  plannedByType: Map<string, Pick<VehicleTypeCounts, CourierVehicleKind>>,
  activeDetailed: Map<string, { breakdown: CourierStatusBreakdown; byType: VehicleTypeCounts }>,
  warehouses: readonly FranchiseWarehouse[] = PICKER_STATS_WAREHOUSES
): {
  warehouses: WarehouseCourierSnapshot[];
  shortages: WarehouseCourierSnapshot[];
} {
  const snapshots: WarehouseCourierSnapshot[] = warehouses.map((w) => {
    const plannedTypes = plannedByType.get(w.id) ?? emptyPlannedTypes();
    const activeRow = activeDetailed.get(w.id);
    const breakdown = activeRow?.breakdown ?? emptyBreakdown();
    const activeByType = activeRow?.byType ?? emptyTypeCounts();
    const planned = sumKnownTypes(plannedTypes);
    const active = breakdown.total;
    const shortage = Math.max(0, planned - active);

    const typeShortages: VehicleTypeShortage[] = [];
    for (const kind of PLAN_TYPE_KEYS) {
      const p = plannedTypes[kind];
      const a = activeByType[kind];
      const s = Math.max(0, p - a);
      if (s > 0) typeShortages.push({ kind, planned: p, active: a, shortage: s });
    }

    return {
      warehouseId: w.id,
      warehouseName: w.name,
      planned,
      active,
      shortage,
      plannedByType: { ...plannedTypes },
      activeByType: { ...activeByType },
      typeShortages,
      breakdown,
    };
  });

  return {
    warehouses: snapshots,
    shortages: snapshots.filter((s) => s.shortage > 0 || s.typeShortages.length > 0),
  };
}

function formatIstanbulTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString("tr-TR", {
      timeZone: "Europe/Istanbul",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function formatTypeLine(
  label: string,
  planned: number,
  active: number,
  shortage: number
): string {
  const mark = shortage > 0 ? ` — eksik <b>-${shortage}</b>` : "";
  return `  · ${label}: plan <b>${planned}</b> / sistem <b>${active}</b>${mark}`;
}

function appendWarehouseTypeBlock(lines: string[], s: WarehouseCourierSnapshot): void {
  lines.push(
    `📍 <b>${s.warehouseName}</b>`,
    `• Planlanan toplam: <b>${s.planned}</b>`,
    `• Sistemde toplam: <b>${s.active}</b>${s.shortage > 0 ? ` (Eksik: <b>-${s.shortage}</b>)` : ""}`,
    `• Araç tipi:`,
    formatTypeLine(
      COURIER_VEHICLE_KIND_LABELS.moto,
      s.plannedByType.moto,
      s.activeByType.moto,
      Math.max(0, s.plannedByType.moto - s.activeByType.moto)
    ),
    formatTypeLine(
      COURIER_VEHICLE_KIND_LABELS.eBike,
      s.plannedByType.eBike,
      s.activeByType.eBike,
      Math.max(0, s.plannedByType.eBike - s.activeByType.eBike)
    ),
    formatTypeLine(
      COURIER_VEHICLE_KIND_LABELS.car,
      s.plannedByType.car,
      s.activeByType.car,
      Math.max(0, s.plannedByType.car - s.activeByType.car)
    )
  );
  if (s.activeByType.unknown > 0) {
    lines.push(`  · Tipi bilinmeyen: <b>${s.activeByType.unknown}</b>`);
  }
  lines.push(
    `• Dağılım: Müsait ${s.breakdown.available} | Siparişte ${s.breakdown.onOrder} | Dönüşte ${s.breakdown.returning} | Meşgul ${s.breakdown.busy}`,
    ""
  );
}

export function buildCourierAlertMessage(
  shortages: readonly WarehouseCourierSnapshot[],
  longStatusAlerts: readonly LongStatusCourierAlert[],
  checkedAtIso: string,
  molaEnterAlerts: readonly MolaEnterAlert[] = [],
  sessionAlerts: readonly CourierSessionAlert[] = []
): string {
  const timeStr = formatIstanbulTime(checkedAtIso);
  const lines: string[] = [];

  const logins = sessionAlerts.filter((a) => a.kind === "login");
  const logouts = sessionAlerts.filter((a) => a.kind === "logout");

  if (logins.length > 0) {
    for (const a of logins) {
      lines.push(
        `🟢 <b>${a.courierName}</b> sisteme girdi (${timeStr})\n📍 ${a.warehouseName}`
      );
    }
    lines.push("");
  }

  if (logouts.length > 0) {
    for (const a of logouts) {
      lines.push(
        `🔴 <b>${a.courierName}</b> sistemden çıktı (${timeStr})\n📍 ${a.warehouseName}`
      );
    }
    lines.push("");
  }

  const molaEntered = molaEnterAlerts.filter((a) => classifyBusyReason(a.reason) === "mola");
  const busyEntered = molaEnterAlerts.filter((a) => classifyBusyReason(a.reason) === "busy");

  if (molaEntered.length > 0) {
    lines.push(`☕ <b>Molaya geçti</b> (${timeStr})`, "");
    for (const a of molaEntered) {
      const reason = a.reason ? ` (${a.reason})` : "";
      lines.push(`• <b>${a.courierName}</b> (${a.warehouseName})${reason}`);
    }
    lines.push("");
  }

  if (busyEntered.length > 0) {
    lines.push(`⚠️ <b>Meşgule geçti</b> (${timeStr})`, "");
    for (const a of busyEntered) {
      const reason = a.reason ? ` (${a.reason})` : "";
      lines.push(`• <b>${a.courierName}</b> (${a.warehouseName})${reason}`);
    }
    lines.push("");
  }

  if (shortages.length > 0) {
    lines.push(`🚨 <b>EKSİK KURYE UYARISI</b> (${timeStr})`, "");
    for (const s of shortages) appendWarehouseTypeBlock(lines, s);
  }

  const returning = longStatusAlerts.filter((a) => a.kind === "returning");
  const molaLong = longStatusAlerts.filter((a) => a.kind === "mola");
  const busyLong = longStatusAlerts.filter((a) => a.kind === "busy");

  if (returning.length > 0) {
    lines.push(
      `⏱️ <b>DÖNÜŞTE UZUN SÜRE (+${RETURNING_THRESHOLD_MINUTES} dk)</b> (${timeStr})`,
      ""
    );
    for (const a of returning) {
      lines.push(
        `• <b>${a.courierName}</b> (${a.warehouseName}) — Dönüşte: <b>${a.minutes} dk</b>`
      );
    }
    lines.push("");
  }

  if (molaLong.length > 0) {
    lines.push(
      `☕ <b>MOLADA UZUN SÜRE (+${MOLA_LONG_THRESHOLD_MINUTES} dk)</b> (${timeStr})`,
      ""
    );
    for (const a of molaLong) {
      const reason = a.reason ? ` (${a.reason})` : "";
      lines.push(
        `• <b>${a.courierName}</b> (${a.warehouseName})${reason} — Mola: <b>${a.minutes} dk</b>`
      );
    }
    lines.push("");
  }

  if (busyLong.length > 0) {
    lines.push(
      `⚠️ <b>MEŞGULDE UZUN SÜRE (+${BUSY_LONG_THRESHOLD_MINUTES} dk)</b> (${timeStr})`,
      ""
    );
    for (const a of busyLong) {
      const reason = a.reason ? ` (${a.reason})` : "";
      lines.push(
        `• <b>${a.courierName}</b> (${a.warehouseName})${reason} — Meşgul: <b>${a.minutes} dk</b>`
      );
    }
  }

  return lines.join("\n").trim();
}

export function buildMorningLoginMessage(
  couriers: readonly LoggedInCourier[],
  checkedAtIso: string
): string {
  const timeStr = formatIstanbulTime(checkedAtIso);
  const lines = [
    `🌅 <b>GÜN BAŞI GİRİŞ LİSTESİ</b> (${timeStr})`,
    `Sisteme giriş yapan kuryeler: <b>${couriers.length}</b>`,
    "",
  ];

  let lastWh = "";
  for (const c of couriers) {
    if (c.warehouseName !== lastWh) {
      if (lastWh) lines.push("");
      lines.push(`📍 <b>${c.warehouseName}</b>`);
      lastWh = c.warehouseName;
    }
    lines.push(`• <b>${c.courierName}</b> — ${c.statusLabel}`);
  }

  if (couriers.length === 0) {
    lines.push("• Henüz giriş yapan kurye yok.");
  }

  return lines.join("\n").trim();
}

export function buildHourlyStatusMessage(
  warehouses: readonly WarehouseCourierSnapshot[],
  checkedAtIso: string
): string {
  const timeStr = formatIstanbulTime(checkedAtIso);
  const lines = [`📊 <b>SAATLİK KURYE DURUMU</b> (${timeStr})`, ""];
  for (const s of warehouses) appendWarehouseTypeBlock(lines, s);
  return lines.join("\n").trim();
}

export function buildDailySummaryMessage(
  day: string,
  shortageAccumMs: Record<string, number>,
  warehouses: readonly FranchiseWarehouse[] = PICKER_STATS_WAREHOUSES
): string {
  const lines = [`🌙 <b>GÜNLÜK KURYE ÖZETİ</b> (${day})`, ""];
  for (const w of warehouses) {
    const ms = shortageAccumMs[w.id] ?? 0;
    const minutes = Math.round(ms / 60_000);
    if (minutes <= 0) {
      lines.push(`✅ <b>${w.name}</b> — eksiksiz kapandı`);
    } else {
      const h = Math.floor(minutes / 60);
      const m = minutes % 60;
      const dur = h > 0 ? `${h} sa ${m} dk` : `${m} dk`;
      lines.push(`⚠️ <b>${w.name}</b> — kurye eksik kaldığı süre: <b>${dur}</b>`);
    }
  }
  return lines.join("\n").trim();
}

function snapshotCouriersFromJson(json: unknown): Record<string, CourierPrevStatus> {
  const out: Record<string, CourierPrevStatus> = {};
  const list = (json as { couriers?: unknown } | null)?.couriers;
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as {
      _id?: unknown;
      name?: unknown;
      warehouse?: unknown;
      status?: unknown;
      statusLastChangedAt?: unknown;
    };
    if (typeof rec._id !== "string" || typeof rec.warehouse !== "string") continue;
    if (typeof rec.status !== "number" || typeof rec.statusLastChangedAt !== "string") continue;
    out[rec._id] = {
      status: rec.status,
      statusLastChangedAt: rec.statusLastChangedAt,
      warehouseId: rec.warehouse,
      name: typeof rec.name === "string" ? rec.name : "",
    };
  }
  return out;
}

export async function sendCourierAlertTelegram(
  message: string
): Promise<{ sent: boolean; error?: string }> {
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_COURIER_ALERT_CHAT_ID?.trim();

  if (!botToken) {
    return { sent: false, error: "TELEGRAM_BOT_TOKEN tanımlı değil." };
  }
  if (!chatId) {
    return { sent: false, error: "TELEGRAM_COURIER_ALERT_CHAT_ID tanımlı değil." };
  }

  const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      chat_id: chatId,
      text: message,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      disable_notification: false,
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    return {
      sent: false,
      error: `Telegram API ${res.status}: ${body.slice(0, 200)}`,
    };
  }
  return { sent: true };
}

async function sendMany(messages: string[]): Promise<{ sent: boolean; error?: string }> {
  let sentAny = false;
  let lastError: string | undefined;
  for (const msg of messages) {
    if (!msg.trim()) continue;
    const res = await sendCourierAlertTelegram(msg);
    if (res.sent) sentAny = true;
    else lastError = res.error;
  }
  return sentAny ? { sent: true } : { sent: false, error: lastError };
}

export async function checkAndAlertCourierShortage(options?: {
  token?: string;
  dryRun?: boolean;
  cityId?: string;
  /** State okuma/yazmayı atla (birim test) */
  skipState?: boolean;
  nowMs?: number;
}): Promise<CourierShortageCheckResult> {
  const token = options?.token || (await getGetirFranchiseToken());
  if (!token) {
    throw new Error("Bayi paneli token'ı bulunamadı (Firestore getir_tokens).");
  }

  void options?.cityId; // geriye uyumluluk (eski cityId plan endpoint'i kalktı)
  const now = options?.nowMs ?? Date.now();
  const checkedAt = new Date(now).toISOString();
  const today = istanbulDayKey(new Date(now));
  const hourKey = istanbulHourKey(new Date(now));

  const couriersJson = await gatewayJson(
    `${GATEWAY}/courier/filter`,
    {
      method: "POST",
      body: JSON.stringify({ isLoggedIn: true }),
    },
    token
  );

  let state: CourierMonitorState = options?.skipState
    ? emptyCourierMonitorState(today)
    : await readCourierMonitorState();

  // Gün değiştiyse önceki günün özetini hazırla, sonra yeni güne sıfırla
  let dailyMessage: string | null = null;
  let previousDayForReport: string | null = null;
  if (state.day && state.day !== today) {
    if (state.lastDailyReportDay !== state.day) {
      previousDayForReport = state.day;
      dailyMessage = buildDailySummaryMessage(state.day, state.shortageAccumMs);
    }
    const keepDaily = state.lastDailyReportDay;
    const keepCouriers = state.couriers;
    state = emptyCourierMonitorState(today);
    state.lastDailyReportDay = keepDaily;
    // Giriş/çıkış spam olmasın: gün değişiminde login baseline korunur
    state.couriers = keepCouriers;
  }

  // Plan: haftalık Firestore önbelleği; gün kapsanmıyorsa between-dates API'den yenile (günde ~1)
  let plannedByType = new Map<string, Pick<VehicleTypeCounts, CourierVehicleKind>>();
  if (!options?.skipState) {
    let cache = await readCourierPlanWeekCache();
    if (!cacheCoversLocalDay(cache, today) && !options?.dryRun) {
      try {
        cache = await refreshCourierPlanWeekFromApi(token, PICKER_STATS_WAREHOUSE_IDS, new Date(now));
      } catch (err) {
        console.error("[courierShortageMonitor] haftalık plan yenilenemedi:", err);
      }
    }
    if (cacheCoversLocalDay(cache, today) && cache) {
      plannedByType = plannedTypesAtLocalHour(cache.slots, now);
    }
  }

  const activeDetailed = countActiveCouriersDetailed(couriersJson);
  const { warehouses, shortages } = evaluateCourierShortage(plannedByType, activeDetailed);

  // Eksik süre birikimi
  const lastTickMs = state.lastTickAt ? Date.parse(state.lastTickAt) : NaN;
  const deltaMs =
    Number.isFinite(lastTickMs) && now > lastTickMs
      ? Math.min(now - lastTickMs, 120_000)
      : 10_000;
  for (const id of PICKER_STATS_WAREHOUSE_IDS) {
    const snap = warehouses.find((w) => w.warehouseId === id);
    const isShort = !!(snap && (snap.shortage > 0 || snap.typeShortages.length > 0));
    if (isShort) {
      state.shortageAccumMs[id] = (state.shortageAccumMs[id] ?? 0) + deltaMs;
    }
    state.currentlyShort[id] = isShort;
  }

  // Sistem giriş / çıkış (prev boşsa baseline — uyarı yok)
  const sessionAlerts = findLoginLogoutAlerts(couriersJson, state.couriers);

  // Mola girişleri
  const molaRaw = findMolaEnterAlerts(couriersJson, state.couriers);
  const molaEnterAlerts = molaRaw.filter((a) => {
    const key = `${a.courierId}|${a.statusLastChangedAt}`;
    if (state.molaAlerted[key]) return false;
    state.molaAlerted[key] = true;
    return true;
  });

  // Uzun süre: dönüş / mola / meşgul
  const longRaw = findLongStatusCouriers(couriersJson, now);
  const longStatusAlerts = longRaw.filter((a) => {
    const key = `${a.kind}|${a.courierId}|${a.statusLastChangedAt}`;
    if (state.returningAlerted[key]) return false;
    state.returningAlerted[key] = true;
    return true;
  });

  // Eksik fingerprint
  const fp = shortageFingerprint(shortages);
  const shortageChanged = shortages.length > 0 && fp !== state.lastShortageFingerprint;
  if (shortages.length === 0) state.lastShortageFingerprint = null;
  else if (shortageChanged) state.lastShortageFingerprint = fp;

  // Saatlik
  let hourlyMessage: string | null = null;
  if (state.lastHourlyKey !== hourKey) {
    hourlyMessage = buildHourlyStatusMessage(warehouses, checkedAt);
    state.lastHourlyKey = hourKey;
  }

  // 08:00 gün başı giriş listesi (günde bir)
  const morningLoginCouriers = listLoggedInCouriers(couriersJson);
  let morningMessage: string | null = null;
  const hourNow = istanbulHourNumber(new Date(now));
  if (hourNow >= MORNING_LOGIN_HOUR && state.lastMorningReportDay !== today) {
    morningMessage = buildMorningLoginMessage(morningLoginCouriers, checkedAt);
  }

  const messages: string[] = [];
  if (dailyMessage) messages.push(dailyMessage);
  if (morningMessage) messages.push(morningMessage);
  if (hourlyMessage) messages.push(hourlyMessage);

  const eventMsg = buildCourierAlertMessage(
    shortageChanged ? shortages : [],
    longStatusAlerts,
    checkedAt,
    molaEnterAlerts,
    sessionAlerts
  );
  if (eventMsg) messages.push(eventMsg);

  let alertSent = false;
  let alertError: string | undefined;
  let hourlySent = false;
  let dailySent = false;
  let morningSent = false;

  const shouldPersist = !options?.skipState && !options?.dryRun;

  if (!options?.dryRun && messages.length > 0) {
    const res = await sendMany(messages);
    alertSent = res.sent;
    alertError = res.error;
    if (res.sent) {
      if (dailyMessage && previousDayForReport) {
        dailySent = true;
        state.lastDailyReportDay = previousDayForReport;
      }
      if (hourlyMessage) hourlySent = true;
      if (morningMessage) {
        morningSent = true;
        state.lastMorningReportDay = today;
      }
    }
  }

  state.couriers = snapshotCouriersFromJson(couriersJson);
  state.lastTickAt = checkedAt;
  state.day = today;

  if (shouldPersist) {
    await writeCourierMonitorState(state);
  }

  return {
    checkedAt,
    warehouses,
    shortages,
    longStatusAlerts,
    molaEnterAlerts,
    sessionAlerts,
    morningLoginCouriers,
    hourlySent,
    dailySent,
    morningSent,
    alertSent,
    ...(alertError ? { alertError } : {}),
  };
}
