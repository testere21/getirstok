/**
 * Haftalık kurye planı önbelleği (Firestore).
 * Panel: POST /plan/courier-plan/warehouse/between-dates
 *   body: { warehouseIds, startDate, endDate }  // yerel hafta Pazartesi 00:00 → +7 gün (Z sonekli duvar saati)
 * Response: { courierPlan: [{ warehouseId, startDateL, courierPlanByCourierType }] }
 * startDateL = yerel saat duvar saati (Z soneki yanıltıcı; İstanbul saati olarak okunur).
 */
import { doc, getDoc, setDoc } from "firebase/firestore";
import { db } from "./firebase";
import { istanbulDayKey, istanbulHourKey } from "./courierMonitorState";
import { PICKER_STATS_WAREHOUSE_IDS } from "./franchiseWarehouses";
import { gatewayJson } from "./getirDpsReportService";

const GATEWAY = "https://franchise-api-gateway.getirapi.com";
export const COURIER_PLAN_BETWEEN_DATES_PATH = "/plan/courier-plan/warehouse/between-dates";

const COLLECTION = "courier_monitor";
const DOC_ID = "plan_week";

export type PlanTypeCounts = { moto: number; car: number; eBike: number };

export type CourierPlanSlot = {
  warehouseId: string;
  startDateL: string;
  endDateL?: string;
  moto: number;
  car: number;
  eBike: number;
};

export type CourierPlanWeekCache = {
  updatedAt: string;
  /** Kapsanan yerel günler (min-max startDateL günü) */
  dayFrom: string | null;
  dayTo: string | null;
  slots: CourierPlanSlot[];
};

function emptyTypes(): PlanTypeCounts {
  return { moto: 0, car: 0, eBike: 0 };
}

/** startDateL "2026-12-12T12:00:00.000Z" → "2026-12-12-12" (yerel duvar saati) */
export function wallHourKeyFromStartDateL(startDateL: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):/.exec(startDateL);
  if (!m) return null;
  return `${m[1]}-${m[2]}`;
}

export function wallDayFromStartDateL(startDateL: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(startDateL);
  return m ? m[1] : null;
}

export function parseWeeklyCourierPlanSlots(json: unknown): CourierPlanSlot[] {
  const list = (json as { courierPlan?: unknown } | null)?.courierPlan;
  if (!Array.isArray(list)) return [];

  const slots: CourierPlanSlot[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as {
      warehouseId?: unknown;
      startDateL?: unknown;
      endDateL?: unknown;
      courierPlanByCourierType?: unknown;
    };
    if (typeof rec.warehouseId !== "string" || !rec.warehouseId) continue;
    if (typeof rec.startDateL !== "string" || !rec.startDateL) continue;

    const counts = emptyTypes();
    const plan = rec.courierPlanByCourierType;
    if (plan && typeof plan === "object") {
      for (const key of ["moto", "car", "eBike"] as const) {
        const v = (plan as Record<string, unknown>)[key];
        if (typeof v === "number" && Number.isFinite(v) && v > 0) {
          counts[key] = Math.floor(v);
        }
      }
    }

    slots.push({
      warehouseId: rec.warehouseId,
      startDateL: rec.startDateL,
      ...(typeof rec.endDateL === "string" ? { endDateL: rec.endDateL } : {}),
      ...counts,
    });
  }
  return slots;
}

/** Belirli anda (İstanbul saati) depo → planlanan tip sayıları */
export function plannedTypesAtLocalHour(
  slots: readonly CourierPlanSlot[],
  nowMs: number = Date.now()
): Map<string, PlanTypeCounts> {
  const want = istanbulHourKey(new Date(nowMs));
  const result = new Map<string, PlanTypeCounts>();

  for (const slot of slots) {
    const key = wallHourKeyFromStartDateL(slot.startDateL);
    if (key !== want) continue;
    result.set(slot.warehouseId, {
      moto: slot.moto,
      car: slot.car,
      eBike: slot.eBike,
    });
  }
  return result;
}

function dayRange(slots: readonly CourierPlanSlot[]): { dayFrom: string | null; dayTo: string | null } {
  let dayFrom: string | null = null;
  let dayTo: string | null = null;
  for (const s of slots) {
    const d = wallDayFromStartDateL(s.startDateL);
    if (!d) continue;
    if (!dayFrom || d < dayFrom) dayFrom = d;
    if (!dayTo || d > dayTo) dayTo = d;
  }
  return { dayFrom, dayTo };
}

export function buildPlanWeekCache(slots: CourierPlanSlot[], updatedAt = new Date().toISOString()): CourierPlanWeekCache {
  const { dayFrom, dayTo } = dayRange(slots);
  return { updatedAt, dayFrom, dayTo, slots };
}

export function cacheCoversLocalDay(cache: CourierPlanWeekCache | null, day = istanbulDayKey()): boolean {
  if (!cache || cache.slots.length === 0) return false;
  if (!cache.dayFrom || !cache.dayTo) return false;
  return day >= cache.dayFrom && day <= cache.dayTo;
}

function ref() {
  return doc(db, COLLECTION, DOC_ID);
}

export async function readCourierPlanWeekCache(): Promise<CourierPlanWeekCache | null> {
  const snap = await getDoc(ref());
  if (!snap.exists()) return null;
  const raw = snap.data() as Partial<CourierPlanWeekCache>;
  if (!Array.isArray(raw.slots)) return null;
  return {
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
    dayFrom: typeof raw.dayFrom === "string" ? raw.dayFrom : null,
    dayTo: typeof raw.dayTo === "string" ? raw.dayTo : null,
    slots: raw.slots.filter(
      (s): s is CourierPlanSlot =>
        !!s &&
        typeof s.warehouseId === "string" &&
        typeof s.startDateL === "string" &&
        typeof s.moto === "number" &&
        typeof s.car === "number" &&
        typeof s.eBike === "number"
    ),
  };
}

/** Yeni slotları warehouse+startDateL ile birleştirir (aynı hafta birden fazla depo). */
export async function mergeCourierPlanWeekCache(incoming: CourierPlanSlot[]): Promise<CourierPlanWeekCache> {
  const prev = await readCourierPlanWeekCache();
  const map = new Map<string, CourierPlanSlot>();
  for (const s of prev?.slots ?? []) {
    map.set(`${s.warehouseId}|${s.startDateL}`, s);
  }
  for (const s of incoming) {
    map.set(`${s.warehouseId}|${s.startDateL}`, s);
  }
  const cache = buildPlanWeekCache([...map.values()]);
  await setDoc(ref(), cache, { merge: false });
  return cache;
}

/**
 * İstanbul takvim haftası (Pazartesi 00:00 → sonraki Pazartesi 00:00),
 * panelin beklediği "local-as-Z" ISO stringleri.
 */
export function istanbulWeekRangeLocalAsZ(now = new Date()): { startDate: string; endDate: string } {
  const dayStr = istanbulDayKey(now);
  const [y, mo, d] = dayStr.split("-").map((x) => Number(x));
  const dow = new Date(Date.UTC(y, mo - 1, d)).getUTCDay(); // 0=Pazar
  const mondayOffset = dow === 0 ? -6 : 1 - dow;
  const monday = new Date(Date.UTC(y, mo - 1, d + mondayOffset));
  const nextMonday = new Date(Date.UTC(y, mo - 1, d + mondayOffset + 7));
  const fmt = (dt: Date) => {
    const yy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(dt.getUTCDate()).padStart(2, "0");
    return `${yy}-${mm}-${dd}T00:00:00.000Z`;
  };
  return { startDate: fmt(monday), endDate: fmt(nextMonday) };
}

/** API'den haftalık planı çekip Firestore'a yazar. */
export async function refreshCourierPlanWeekFromApi(
  token: string,
  warehouseIds: readonly string[] = PICKER_STATS_WAREHOUSE_IDS,
  now = new Date()
): Promise<CourierPlanWeekCache> {
  const { startDate, endDate } = istanbulWeekRangeLocalAsZ(now);
  const json = await gatewayJson(
    `${GATEWAY}${COURIER_PLAN_BETWEEN_DATES_PATH}`,
    {
      method: "POST",
      body: JSON.stringify({
        warehouseIds: [...warehouseIds],
        startDate,
        endDate,
      }),
    },
    token
  );
  const slots = parseWeeklyCourierPlanSlots(json);
  if (slots.length === 0) {
    throw new Error("Kurye planı API boş döndü (courierPlan).");
  }
  // Hafta yenilenince eski slotları taşıma — tam overwrite
  const cache = buildPlanWeekCache(slots);
  await setDoc(ref(), cache, { merge: false });
  return cache;
}
