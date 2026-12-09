/**
 * Kurye CDI Firestore katmanı.
 * - courier_cdi_days/{depoId}_{YYYY-MM-DD}: kurye özetleri + orderMeta (tek JSON string)
 * - courier_cdi_meta/state: kurye→depo map, latestDay
 *
 * Siparişleri map olarak tutmak Firestore index limitini aşıyor; orderMeta tek alan.
 */
import {
  collection,
  doc,
  documentId,
  getDoc,
  getDocs,
  query,
  setDoc,
  where,
} from "firebase/firestore";
import { db } from "./firebase";
import {
  buildCourierAggs,
  mergeCdiOrderMeta,
  type CdiOrderMeta,
  type StoredCdiCourier,
} from "./courierCdiMerge";
import { isPickerStatsWarehouseId } from "./franchiseWarehouses";

export const COURIER_CDI_DAYS_COLLECTION = "courier_cdi_days";
export const COURIER_CDI_META_COLLECTION = "courier_cdi_meta";
const STATE_DOC_ID = "state";
const YMD_MAX = "9999-99-99";

export interface CourierCdiEntry {
  name: string;
  warehouseId: string;
  firstSeenAt: string;
}

/** İşlenmiş Kurye Disiplin İndeksi raporu */
export interface CourierCdiProcessedReport {
  at: string;
  startDate: string | null;
  endDate: string | null;
  rows: number;
  kept: number;
  daysWritten: number;
  fileGone?: boolean;
  /** 4 = Günlük Kurye Detayı özet satırları */
  schema?: number;
}

export interface CourierCdiState {
  couriers: Record<string, CourierCdiEntry>;
  lastSyncAt: string | null;
  latestDay: string | null;
  processedReports: Record<string, CourierCdiProcessedReport>;
}

export interface CourierCdiDay {
  couriers: Record<string, StoredCdiCourier>;
  orderMeta: Record<string, CdiOrderMeta>;
}

function stateRef() {
  return doc(db, COURIER_CDI_META_COLLECTION, STATE_DOC_ID);
}

export function courierCdiDayDocId(warehouseId: string, ymd: string): string {
  return `${warehouseId}_${ymd}`;
}

function dayRef(warehouseId: string, ymd: string) {
  return doc(db, COURIER_CDI_DAYS_COLLECTION, courierCdiDayDocId(warehouseId, ymd));
}

function asRecord<T>(v: unknown): Record<string, T> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, T>) : {};
}

function parseOrderMeta(raw: unknown): Record<string, CdiOrderMeta> {
  if (typeof raw !== "string" || !raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return asRecord<CdiOrderMeta>(parsed);
  } catch {
    return {};
  }
}

export function parseCourierCdiState(data: unknown): CourierCdiState {
  const o = asRecord<unknown>(data);
  return {
    couriers: asRecord<CourierCdiEntry>(o.couriers),
    lastSyncAt: typeof o.lastSyncAt === "string" ? o.lastSyncAt : null,
    latestDay: typeof o.latestDay === "string" ? o.latestDay : null,
    processedReports: asRecord<CourierCdiProcessedReport>(o.processedReports),
  };
}

export async function readCourierCdiState(): Promise<CourierCdiState> {
  const snap = await getDoc(stateRef());
  return parseCourierCdiState(snap.exists() ? snap.data() : null);
}

export async function patchCourierCdiState(patch: {
  couriers?: Record<string, CourierCdiEntry>;
  lastSyncAt?: string | null;
  latestDay?: string | null;
  processedReports?: Record<string, CourierCdiProcessedReport>;
}): Promise<void> {
  const updates: Record<string, unknown> = {};
  if (patch.lastSyncAt !== undefined) updates.lastSyncAt = patch.lastSyncAt;
  if (patch.latestDay !== undefined) updates.latestDay = patch.latestDay;
  if (patch.couriers || patch.processedReports) {
    const snap = await getDoc(stateRef());
    const prevData = snap.exists() ? snap.data() : null;
    if (patch.couriers) {
      const prev = asRecord<CourierCdiEntry>(prevData?.couriers);
      updates.couriers = { ...prev, ...patch.couriers };
    }
    if (patch.processedReports) {
      const prev = asRecord<CourierCdiProcessedReport>(prevData?.processedReports);
      updates.processedReports = { ...prev, ...patch.processedReports };
    }
  }
  if (Object.keys(updates).length === 0) return;
  await setDoc(stateRef(), updates, { merge: true });
}

export async function readCourierCdiDay(warehouseId: string, ymd: string): Promise<CourierCdiDay> {
  const snap = await getDoc(dayRef(warehouseId, ymd));
  if (!snap.exists()) return { couriers: {}, orderMeta: {} };
  const data = snap.data();
  const orderMeta = parseOrderMeta(data?.orderMeta);
  const couriers = asRecord<StoredCdiCourier>(data?.couriers);
  // Eski bozuk şemadan kalma `orders` map'i yok sayılır
  return {
    couriers: Object.keys(couriers).length > 0 ? couriers : buildCourierAggs(orderMeta),
    orderMeta,
  };
}

function sameStoredCourier(a: StoredCdiCourier, b: StoredCdiCourier): boolean {
  return (
    a.n === b.n &&
    a.c === b.c &&
    a.see === b.see &&
    a.hand === b.hand &&
    a.road === b.road &&
    a.ret === b.ret &&
    a.disc === b.disc &&
    a.x === b.x
  );
}

/**
 * Günlük Kurye Detayı özetlerini yazar (schema 4).
 * Sipariş ortalaması yok; Getir satırı birebir `couriers` alanına konur.
 */
export async function writeCourierCdiDayCouriers(
  warehouseId: string,
  ymd: string,
  incoming: Record<string, StoredCdiCourier>
): Promise<number> {
  if (!isPickerStatsWarehouseId(warehouseId)) return 0;
  if (Object.keys(incoming).length === 0) return 0;

  const ref = dayRef(warehouseId, ymd);
  const existing = await readCourierCdiDay(warehouseId, ymd);
  const next: Record<string, StoredCdiCourier> = { ...existing.couriers };
  let changed = 0;
  for (const [key, row] of Object.entries(incoming)) {
    const prev = next[key];
    if (prev && sameStoredCourier(prev, row)) continue;
    next[key] = row;
    changed++;
  }
  if (changed === 0) return 0;

  await setDoc(ref, {
    couriers: next,
    orderMeta: JSON.stringify(existing.orderMeta),
    updatedAt: new Date().toISOString(),
    schema: 4,
  });
  return changed;
}

/**
 * Gün dokümanını temiz yazar (eski noktalı/`orders` alanlarını siler).
 * orderMeta tek string alan → Firestore index limiti aşılmaz.
 * @deprecated CDI artık Günlük Kurye Detayı ile yazılır (`writeCourierCdiDayCouriers`)
 */
export async function writeCourierCdiDayMerge(
  warehouseId: string,
  ymd: string,
  incoming: Record<string, CdiOrderMeta>
): Promise<number> {
  if (!isPickerStatsWarehouseId(warehouseId)) return 0;
  if (Object.keys(incoming).length === 0) return 0;

  const ref = dayRef(warehouseId, ymd);
  const existing = await readCourierCdiDay(warehouseId, ymd);
  const { next, changed } = mergeCdiOrderMeta(existing.orderMeta, incoming);
  if (changed === 0 && Object.keys(existing.couriers).length > 0) {
    // Zaten doğru şemadaysa dokunma; bozuk eski doc'u temizlemek için couriers boşsa yaz
    return 0;
  }

  const couriers = buildCourierAggs(next);
  // merge:false → önceki bozuk alanlar (orders.*, orders map) tamamen gider
  await setDoc(ref, {
    couriers,
    orderMeta: JSON.stringify(next),
    updatedAt: new Date().toISOString(),
    schema: 3,
  });
  return changed > 0 ? changed : Object.keys(incoming).length;
}

/** Kurye son-depo kuralı sonrası yanlış depoya yazılmış siparişleri temizler. */
export async function removeCourierCdiOrdersFromDay(
  warehouseId: string,
  ymd: string,
  orderIds: readonly string[]
): Promise<number> {
  if (!isPickerStatsWarehouseId(warehouseId) || orderIds.length === 0) return 0;
  const ref = dayRef(warehouseId, ymd);
  const existing = await readCourierCdiDay(warehouseId, ymd);
  if (Object.keys(existing.orderMeta).length === 0) return 0;

  const remove = new Set(orderIds);
  let removed = 0;
  const next: Record<string, CdiOrderMeta> = {};
  for (const [id, meta] of Object.entries(existing.orderMeta)) {
    if (remove.has(id)) {
      removed++;
      continue;
    }
    next[id] = meta;
  }
  if (removed === 0) return 0;

  if (Object.keys(next).length === 0) {
    await setDoc(ref, {
      couriers: {},
      orderMeta: "{}",
      updatedAt: new Date().toISOString(),
      schema: 3,
    });
    return removed;
  }

  await setDoc(ref, {
    couriers: buildCourierAggs(next),
    orderMeta: JSON.stringify(next),
    updatedAt: new Date().toISOString(),
    schema: 3,
  });
  return removed;
}

export async function readCourierCdiDaysRange(
  warehouseId: string,
  fromYmd: string,
  toYmd: string
): Promise<Map<string, Record<string, StoredCdiCourier>>> {
  const q = query(
    collection(db, COURIER_CDI_DAYS_COLLECTION),
    where(documentId(), ">=", courierCdiDayDocId(warehouseId, fromYmd)),
    where(documentId(), "<=", courierCdiDayDocId(warehouseId, toYmd > YMD_MAX ? YMD_MAX : toYmd))
  );
  const snap = await getDocs(q);
  const out = new Map<string, Record<string, StoredCdiCourier>>();
  for (const d of snap.docs) {
    const ymd = d.id.slice(d.id.indexOf("_") + 1);
    if (ymd < fromYmd || ymd > toYmd) continue;
    const data = d.data();
    const couriers = asRecord<StoredCdiCourier>(data?.couriers);
    if (Object.keys(couriers).length > 0) {
      out.set(ymd, couriers);
      continue;
    }
    const orderMeta = parseOrderMeta(data?.orderMeta);
    if (Object.keys(orderMeta).length > 0) out.set(ymd, buildCourierAggs(orderMeta));
  }
  return out;
}

export function courierWarehouseMap(
  couriers: Record<string, CourierCdiEntry>
): Map<string, string> {
  const map = new Map<string, string>();
  for (const [key, c] of Object.entries(couriers)) {
    if (c.warehouseId) map.set(key, c.warehouseId);
  }
  return map;
}
