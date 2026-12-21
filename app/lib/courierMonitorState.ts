/**
 * Kurye izleme kalıcı durumu (Firestore): mola dedupe, eksik süre birikimi, gün ortası/gün sonu özet.
 */
import { doc, getDoc, setDoc } from "firebase/firestore";
import { db } from "./firebase";
import { PICKER_STATS_WAREHOUSE_IDS } from "./franchiseWarehouses";

const COLLECTION = "courier_monitor";
const DOC_ID = "state";

export type CourierPrevStatus = {
  status: number;
  statusLastChangedAt: string;
  warehouseId: string;
  name: string;
};

export type CourierMonitorState = {
  /** Avrupa/İstanbul takvim günü YYYY-MM-DD */
  day: string;
  lastTickAt: string | null;
  /** Son saatlik rapor saati anahtarı YYYY-MM-DD-HH */
  lastHourlyKey: string | null;
  /** Son günlük özet gönderilen gün */
  lastDailyReportDay: string | null;
  /** Son gün ortası özet gönderilen gün */
  lastMiddayReportDay: string | null;
  /** kuryeId → son bilinen durum */
  couriers: Record<string, CourierPrevStatus>;
  /** mola/meşgul giriş uyarısı dedupe: `${courierId}|${statusLastChangedAt}` */
  molaAlerted: Record<string, true>;
  /** uzun süre uyarısı dedupe: `${kind}|${courierId}|${statusLastChangedAt}` */
  returningAlerted: Record<string, true>;
  /** 08:00 giriş listesi gönderilen gün */
  lastMorningReportDay: string | null;
  /** eksik uyarı fingerprint (spam olmasın) */
  lastShortageFingerprint: string | null;
  /** depo → bugün biriken eksik süre (ms) */
  shortageAccumMs: Record<string, number>;
  /** depo şu an eksik mi */
  currentlyShort: Record<string, boolean>;
};

export function istanbulDayKey(date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Istanbul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function istanbulHourKey(date = new Date()): string {
  const day = istanbulDayKey(date);
  const hour = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Istanbul",
    hour: "2-digit",
    hour12: false,
  }).format(date);
  return `${day}-${hour}`;
}

export function emptyCourierMonitorState(day = istanbulDayKey()): CourierMonitorState {
  const shortageAccumMs: Record<string, number> = {};
  const currentlyShort: Record<string, boolean> = {};
  for (const id of PICKER_STATS_WAREHOUSE_IDS) {
    shortageAccumMs[id] = 0;
    currentlyShort[id] = false;
  }
  return {
    day,
    lastTickAt: null,
    lastHourlyKey: null,
    lastDailyReportDay: null,
    lastMiddayReportDay: null,
    lastMorningReportDay: null,
    couriers: {},
    molaAlerted: {},
    returningAlerted: {},
    lastShortageFingerprint: null,
    shortageAccumMs,
    currentlyShort,
  };
}

function trimRecord(rec: Record<string, true>, max: number): Record<string, true> {
  const keys = Object.keys(rec);
  if (keys.length <= max) return rec;
  const keep = keys.slice(-max);
  const out: Record<string, true> = {};
  for (const k of keep) out[k] = true;
  return out;
}

function sanitizeState(raw: unknown, today: string): CourierMonitorState {
  const base = emptyCourierMonitorState(today);
  if (!raw || typeof raw !== "object") return base;
  const o = raw as Record<string, unknown>;
  const day = typeof o.day === "string" ? o.day : today;

  const couriers: Record<string, CourierPrevStatus> = {};
  if (o.couriers && typeof o.couriers === "object" && !Array.isArray(o.couriers)) {
    for (const [id, v] of Object.entries(o.couriers as Record<string, unknown>)) {
      if (!v || typeof v !== "object") continue;
      const c = v as Record<string, unknown>;
      if (typeof c.status !== "number" || typeof c.statusLastChangedAt !== "string") continue;
      if (typeof c.warehouseId !== "string" || typeof c.name !== "string") continue;
      couriers[id] = {
        status: c.status,
        statusLastChangedAt: c.statusLastChangedAt,
        warehouseId: c.warehouseId,
        name: c.name,
      };
    }
  }

  const asFlagMap = (v: unknown): Record<string, true> => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: Record<string, true> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (val) out[k] = true;
    }
    return out;
  };

  const shortageAccumMs = { ...base.shortageAccumMs };
  if (o.shortageAccumMs && typeof o.shortageAccumMs === "object") {
    for (const id of PICKER_STATS_WAREHOUSE_IDS) {
      const n = (o.shortageAccumMs as Record<string, unknown>)[id];
      if (typeof n === "number" && Number.isFinite(n) && n >= 0) shortageAccumMs[id] = n;
    }
  }

  const currentlyShort = { ...base.currentlyShort };
  if (o.currentlyShort && typeof o.currentlyShort === "object") {
    for (const id of PICKER_STATS_WAREHOUSE_IDS) {
      currentlyShort[id] = !!(o.currentlyShort as Record<string, unknown>)[id];
    }
  }

  return {
    day,
    lastTickAt: typeof o.lastTickAt === "string" ? o.lastTickAt : null,
    lastHourlyKey: typeof o.lastHourlyKey === "string" ? o.lastHourlyKey : null,
    lastDailyReportDay: typeof o.lastDailyReportDay === "string" ? o.lastDailyReportDay : null,
    lastMiddayReportDay: typeof o.lastMiddayReportDay === "string" ? o.lastMiddayReportDay : null,
    lastMorningReportDay: typeof o.lastMorningReportDay === "string" ? o.lastMorningReportDay : null,
    couriers,
    molaAlerted: trimRecord(asFlagMap(o.molaAlerted), 400),
    returningAlerted: trimRecord(asFlagMap(o.returningAlerted), 400),
    lastShortageFingerprint:
      typeof o.lastShortageFingerprint === "string" ? o.lastShortageFingerprint : null,
    shortageAccumMs,
    currentlyShort,
  };
}

function ref() {
  return doc(db, COLLECTION, DOC_ID);
}

export async function readCourierMonitorState(): Promise<CourierMonitorState> {
  const snap = await getDoc(ref());
  return sanitizeState(snap.exists() ? snap.data() : null, istanbulDayKey());
}

export async function writeCourierMonitorState(state: CourierMonitorState): Promise<void> {
  const cleaned: CourierMonitorState = {
    ...state,
    molaAlerted: trimRecord(state.molaAlerted, 400),
    returningAlerted: trimRecord(state.returningAlerted, 400),
  };
  await setDoc(ref(), cleaned, { merge: false });
}

/** Eksik fingerprint: depo → tip eksikleri */
export function shortageFingerprint(
  shortages: readonly { warehouseId: string; shortage: number; typeShortages: { kind: string; shortage: number }[] }[]
): string {
  return shortages
    .map((s) => {
      const types = s.typeShortages.map((t) => `${t.kind}:${t.shortage}`).join(",");
      return `${s.warehouseId}:t${s.shortage}|${types}`;
    })
    .sort()
    .join(";");
}
