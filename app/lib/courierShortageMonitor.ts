/**
 * Bayi paneli Canlı Harita → Kuryeler izleme ve Telegram uyarıları:
 *
 * 1. Eksik kurye: Sistemde bulunan < Planlanan (Bostanlı + Soğukkuyu)
 *    - Planlanan: GET /warehouses/courier-plan/{cityId}?currentDate={epochMs}
 *    - Sistemde:  POST /courier/filter { isLoggedIn: true }
 * 2. Uzun süreli durum: 20 dakikadan fazla "Dönüşte" (status 900) veya
 *    "Meşgul / Mola" (status 200) kalan kuryeler (statusLastChangedAt üzerinden).
 *
 * Uyarılar TELEGRAM_COURIER_ALERT_CHAT_ID grubuna gönderilir.
 */
import { FRANCHISE_WAREHOUSES, type FranchiseWarehouse } from "./franchiseWarehouses";
import { gatewayJson } from "./getirDpsReportService";
import { getGetirFranchiseToken } from "./getirTokenService";

const GATEWAY = "https://franchise-api-gateway.getirapi.com";
/** İzmir (Bostanlı + Soğukkuyu) şehir ID'si */
export const IZMIR_CITY_ID = "5dcf11d00000010002000000";
/** Dönüşte / Mola uyarı eşiği (dakika) */
export const LONG_STATUS_THRESHOLD_MINUTES = 20;

/** Uzun süreli durum (+20 dk) uyarısından hariç tutulan kuryeler (normalize isim) */
const EXCLUDED_LONG_STATUS_COURIER_NAMES = new Set<string>(["muharrem özmen"]);

function normalizeCourierName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLocaleLowerCase("tr-TR");
}

export interface CourierStatusBreakdown {
  total: number;
  available: number; // status 100 (Müsait)
  onOrder: number; // status 500, 600, 700, 800 (Siparişte)
  returning: number; // status 900 (Dönüşte)
  busy: number; // status 200 (Meşgul / Mola)
}

export interface WarehouseCourierSnapshot {
  warehouseId: string;
  warehouseName: string;
  planned: number;
  active: number;
  shortage: number; // max(0, planned - active)
  breakdown: CourierStatusBreakdown;
}

export interface LongStatusCourierAlert {
  courierId: string;
  courierName: string;
  warehouseId: string;
  warehouseName: string;
  kind: "returning" | "busy";
  /** Varsa Getir'den gelen meşguliyet nedeni (örn. "Mola", "Eğitim") */
  reason?: string;
  minutes: number;
  statusLastChangedAt: string;
}

export interface CourierShortageCheckResult {
  checkedAt: string;
  warehouses: WarehouseCourierSnapshot[];
  shortages: WarehouseCourierSnapshot[];
  longStatusAlerts: LongStatusCourierAlert[];
  alertSent: boolean;
  alertError?: string;
}

function emptyBreakdown(): CourierStatusBreakdown {
  return { total: 0, available: 0, onOrder: 0, returning: 0, busy: 0 };
}

/**
 * `/warehouses/courier-plan/{cityId}` yanıtından depo başına planlanan kurye toplamını çıkarır.
 */
export function parseCourierPlanByWarehouse(json: unknown): Map<string, number> {
  const result = new Map<string, number>();
  const list = (json as { warehouse?: unknown } | null)?.warehouse;
  if (!Array.isArray(list)) return result;

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as {
      warehouseId?: unknown;
      courierPlanByCourierType?: unknown;
    };
    if (typeof rec.warehouseId !== "string" || !rec.warehouseId) continue;

    const plan = rec.courierPlanByCourierType;
    let total = 0;
    if (plan && typeof plan === "object") {
      for (const value of Object.values(plan as Record<string, unknown>)) {
        if (typeof value === "number" && Number.isFinite(value) && value > 0) {
          total += value;
        }
      }
    }
    result.set(rec.warehouseId, total);
  }
  return result;
}

/**
 * `/courier/filter` ({ isLoggedIn: true }) yanıtından depo başına aktif kurye sayılarını çıkarır.
 */
export function countActiveCouriersByWarehouse(
  json: unknown
): Map<string, CourierStatusBreakdown> {
  const result = new Map<string, CourierStatusBreakdown>();
  const list = (json as { couriers?: unknown } | null)?.couriers;
  if (!Array.isArray(list)) return result;

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as { warehouse?: unknown; status?: unknown };
    if (typeof rec.warehouse !== "string" || !rec.warehouse) continue;

    let b = result.get(rec.warehouse);
    if (!b) {
      b = emptyBreakdown();
      result.set(rec.warehouse, b);
    }
    b.total += 1;
    const status = typeof rec.status === "number" ? rec.status : -1;
    if (status === 100) b.available += 1;
    else if (status === 200) b.busy += 1;
    else if (status === 900) b.returning += 1;
    else if (status >= 500 && status <= 800) b.onOrder += 1;
  }
  return result;
}

/**
 * `/courier/filter` yanıtında eşik süreyi (varsayılan 20 dk) aşan Dönüşte (900)
 * ve Meşgul/Mola (200) kuryelerini bulur.
 */
export function findLongStatusCouriers(
  json: unknown,
  nowMs: number,
  warehouses: readonly FranchiseWarehouse[] = FRANCHISE_WAREHOUSES,
  thresholdMinutes: number = LONG_STATUS_THRESHOLD_MINUTES
): LongStatusCourierAlert[] {
  const list = (json as { couriers?: unknown } | null)?.couriers;
  if (!Array.isArray(list)) return [];

  const warehouseNames = new Map(warehouses.map((w) => [w.id, w.name]));
  const thresholdMs = thresholdMinutes * 60_000;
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

    if (typeof rec.statusLastChangedAt !== "string") continue;
    const changedMs = Date.parse(rec.statusLastChangedAt);
    if (!Number.isFinite(changedMs)) continue;

    const elapsedMs = nowMs - changedMs;
    if (elapsedMs <= thresholdMs) continue;

    const courierName =
      typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : "Bilinmeyen kurye";
    if (EXCLUDED_LONG_STATUS_COURIER_NAMES.has(normalizeCourierName(courierName))) continue;

    const reason =
      status === 200 && typeof rec.lastBusyOption?.tr === "string" && rec.lastBusyOption.tr.trim()
        ? rec.lastBusyOption.tr.trim()
        : undefined;

    alerts.push({
      courierId: typeof rec._id === "string" ? rec._id : "",
      courierName,
      warehouseId: rec.warehouse,
      warehouseName: wName,
      kind: status === 900 ? "returning" : "busy",
      ...(reason ? { reason } : {}),
      minutes: Math.floor(elapsedMs / 60_000),
      statusLastChangedAt: rec.statusLastChangedAt,
    });
  }

  return alerts.sort((a, b) => b.minutes - a.minutes || a.courierName.localeCompare(b.courierName, "tr"));
}

export function evaluateCourierShortage(
  plannedByWarehouse: Map<string, number>,
  activeByWarehouse: Map<string, CourierStatusBreakdown>,
  warehouses: readonly FranchiseWarehouse[] = FRANCHISE_WAREHOUSES
): {
  warehouses: WarehouseCourierSnapshot[];
  shortages: WarehouseCourierSnapshot[];
} {
  const snapshots: WarehouseCourierSnapshot[] = warehouses.map((w) => {
    const planned = plannedByWarehouse.get(w.id) ?? 0;
    const breakdown = activeByWarehouse.get(w.id) ?? emptyBreakdown();
    const active = breakdown.total;
    const shortage = Math.max(0, planned - active);
    return {
      warehouseId: w.id,
      warehouseName: w.name,
      planned,
      active,
      shortage,
      breakdown,
    };
  });

  return {
    warehouses: snapshots,
    shortages: snapshots.filter((s) => s.shortage > 0),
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

export function buildCourierAlertMessage(
  shortages: readonly WarehouseCourierSnapshot[],
  longStatusAlerts: readonly LongStatusCourierAlert[],
  checkedAtIso: string
): string {
  const timeStr = formatIstanbulTime(checkedAtIso);
  const lines: string[] = [];

  if (shortages.length > 0) {
    lines.push(`🚨 <b>EKSİK KURYE UYARISI</b> (${timeStr})`, "");
    for (const s of shortages) {
      lines.push(
        `📍 <b>${s.warehouseName}</b>`,
        `• Planlanan: <b>${s.planned}</b>`,
        `• Sistemde: <b>${s.active}</b> (Eksik: <b>-${s.shortage}</b>)`,
        `• Dağılım: Müsait ${s.breakdown.available} | Siparişte ${s.breakdown.onOrder} | Dönüşte ${s.breakdown.returning} | Meşgul ${s.breakdown.busy}`,
        ""
      );
    }
  }

  if (longStatusAlerts.length > 0) {
    lines.push(`⏱️ <b>UZUN SÜRELİ DURUM UYARISI (+${LONG_STATUS_THRESHOLD_MINUTES} dk)</b> (${timeStr})`, "");
    for (const a of longStatusAlerts) {
      const statusLabel =
        a.kind === "returning"
          ? "Dönüşte"
          : a.reason
            ? `Mola / Meşgul (${a.reason})`
            : "Mola / Meşgul";
      lines.push(`• <b>${a.courierName}</b> (${a.warehouseName}) — ${statusLabel}: <b>${a.minutes} dk</b>`);
    }
  }

  return lines.join("\n").trim();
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

export async function checkAndAlertCourierShortage(options?: {
  token?: string;
  dryRun?: boolean;
  cityId?: string;
}): Promise<CourierShortageCheckResult> {
  const token = options?.token || (await getGetirFranchiseToken());
  if (!token) {
    throw new Error("Bayi paneli token'ı bulunamadı (Firestore getir_tokens).");
  }

  const cityId = options?.cityId ?? IZMIR_CITY_ID;
  const now = Date.now();
  const checkedAt = new Date(now).toISOString();

  const [planJson, couriersJson] = await Promise.all([
    gatewayJson(
      `${GATEWAY}/warehouses/courier-plan/${cityId}?currentDate=${now}`,
      { method: "GET" },
      token
    ),
    gatewayJson(
      `${GATEWAY}/courier/filter`,
      {
        method: "POST",
        body: JSON.stringify({ isLoggedIn: true }),
      },
      token
    ),
  ]);

  const planned = parseCourierPlanByWarehouse(planJson);
  const active = countActiveCouriersByWarehouse(couriersJson);
  const { warehouses, shortages } = evaluateCourierShortage(planned, active);
  const longStatusAlerts = findLongStatusCouriers(couriersJson, now);

  let alertSent = false;
  let alertError: string | undefined;

  if ((shortages.length > 0 || longStatusAlerts.length > 0) && !options?.dryRun) {
    const msg = buildCourierAlertMessage(shortages, longStatusAlerts, checkedAt);
    const res = await sendCourierAlertTelegram(msg);
    alertSent = res.sent;
    alertError = res.error;
  }

  return {
    checkedAt,
    warehouses,
    shortages,
    longStatusAlerts,
    alertSent,
    ...(alertError ? { alertError } : {}),
  };
}
