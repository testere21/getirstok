/**
 * Sorunlu sipariş Firestore katmanı.
 * - problematic_order_days/{depoId}_{YYYY-MM-DD}: items (tek JSON string)
 * - problematic_order_meta/state: latestDay, lastSyncAt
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
import { isPickerStatsWarehouseId } from "./franchiseWarehouses";
import type { ProblematicKind, ProblematicOrderRow } from "./problematicOrdersParse";

export const PROBLEMATIC_ORDER_DAYS_COLLECTION = "problematic_order_days";
export const PROBLEMATIC_ORDER_META_COLLECTION = "problematic_order_meta";
const STATE_DOC_ID = "state";
const YMD_MAX = "9999-99-99";

/** Compact stored row inside day JSON */
export interface StoredProblematicItem {
  id: string;
  oid: string;
  at: string;
  d: string;
  pn: string;
  pk: string;
  cn: string;
  ck: string;
  desc: string;
  pc: number;
  prod: string;
  k: ProblematicKind;
  rc: string;
}

export interface ProblematicOrdersState {
  lastSyncAt: string | null;
  latestDay: string | null;
}

function stateRef() {
  return doc(db, PROBLEMATIC_ORDER_META_COLLECTION, STATE_DOC_ID);
}

export function problematicOrderDayDocId(warehouseId: string, ymd: string): string {
  return `${warehouseId}_${ymd}`;
}

function dayRef(warehouseId: string, ymd: string) {
  return doc(db, PROBLEMATIC_ORDER_DAYS_COLLECTION, problematicOrderDayDocId(warehouseId, ymd));
}

function asRecord<T>(v: unknown): Record<string, T> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, T>) : {};
}

function parseItems(raw: unknown): Record<string, StoredProblematicItem> {
  if (typeof raw !== "string" || !raw) return {};
  try {
    return asRecord<StoredProblematicItem>(JSON.parse(raw) as unknown);
  } catch {
    return {};
  }
}

export function parseProblematicOrdersState(data: unknown): ProblematicOrdersState {
  const o = asRecord<unknown>(data);
  return {
    lastSyncAt: typeof o.lastSyncAt === "string" ? o.lastSyncAt : null,
    latestDay: typeof o.latestDay === "string" ? o.latestDay : null,
  };
}

export async function readProblematicOrdersState(): Promise<ProblematicOrdersState> {
  const snap = await getDoc(stateRef());
  return parseProblematicOrdersState(snap.exists() ? snap.data() : null);
}

export async function patchProblematicOrdersState(patch: {
  lastSyncAt?: string | null;
  latestDay?: string | null;
}): Promise<void> {
  const updates: Record<string, unknown> = {};
  if (patch.lastSyncAt !== undefined) updates.lastSyncAt = patch.lastSyncAt;
  if (patch.latestDay !== undefined) updates.latestDay = patch.latestDay;
  if (Object.keys(updates).length === 0) return;
  await setDoc(stateRef(), updates, { merge: true });
}

export function toStoredProblematicItem(
  row: ProblematicOrderRow,
  reportCreatedAt: string
): StoredProblematicItem {
  return {
    id: row.id,
    oid: row.orderId,
    at: row.atDisplay,
    d: row.orderDate,
    pn: row.pickerName,
    pk: row.pickerKey,
    cn: row.courierName,
    ck: row.courierKey,
    desc: row.description,
    pc: row.productCount,
    prod: row.productName,
    k: row.kind,
    rc: reportCreatedAt,
  };
}

export function fromStoredProblematicItem(item: StoredProblematicItem): ProblematicOrderRow {
  return {
    id: item.id,
    orderId: item.oid,
    atDisplay: item.at,
    orderDate: item.d,
    pickerName: item.pn,
    pickerKey: item.pk,
    courierName: item.cn,
    courierKey: item.ck,
    description: item.desc,
    productCount: item.pc,
    productName: item.prod,
    kind: item.k,
  };
}

function shouldReplace(prev: StoredProblematicItem | undefined, next: StoredProblematicItem): boolean {
  if (!prev) return true;
  return next.rc >= prev.rc;
}

export async function writeProblematicOrderDayMerge(
  warehouseId: string,
  ymd: string,
  incoming: Record<string, StoredProblematicItem>
): Promise<number> {
  if (!isPickerStatsWarehouseId(warehouseId)) return 0;
  if (Object.keys(incoming).length === 0) return 0;

  const ref = dayRef(warehouseId, ymd);
  const snap = await getDoc(ref);
  const existing = parseItems(snap.exists() ? snap.data()?.items : null);
  let changed = 0;
  const next = { ...existing };
  for (const [id, item] of Object.entries(incoming)) {
    if (!shouldReplace(existing[id], item)) continue;
    next[id] = item;
    changed++;
  }
  if (changed === 0) return 0;

  await setDoc(ref, {
    items: JSON.stringify(next),
    updatedAt: new Date().toISOString(),
    schema: 1,
  });
  return changed;
}

export async function readProblematicOrderDaysRange(
  warehouseId: string,
  fromYmd: string,
  toYmd: string
): Promise<ProblematicOrderRow[]> {
  const q = query(
    collection(db, PROBLEMATIC_ORDER_DAYS_COLLECTION),
    where(documentId(), ">=", problematicOrderDayDocId(warehouseId, fromYmd)),
    where(
      documentId(),
      "<=",
      problematicOrderDayDocId(warehouseId, toYmd > YMD_MAX ? YMD_MAX : toYmd)
    )
  );
  const snap = await getDocs(q);
  const out: ProblematicOrderRow[] = [];
  for (const d of snap.docs) {
    const ymd = d.id.slice(d.id.indexOf("_") + 1);
    if (ymd < fromYmd || ymd > toYmd) continue;
    const items = parseItems(d.data()?.items);
    for (const item of Object.values(items)) {
      out.push(fromStoredProblematicItem(item));
    }
  }
  return out;
}
