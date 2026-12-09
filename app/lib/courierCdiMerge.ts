/**
 * CDI siparişlerinden kurye gün/aralık özeti.
 * Harf notu Getir eşiklerine göre disiplin puanından üretilir (ham CDI harfine güvenilmez).
 *
 * Firestore'da sipariş sipariş map tutulmaz (index limiti); gün dokümanında
 * kurye özeti + tek `orderMeta` JSON alanı kullanılır.
 */
import { normalizePickerName, pickerKey } from "./pickerStatsMerge";

export { normalizePickerName, pickerKey };

export type CourierGrade = "A++" | "A+" | "A" | "C" | "E" | "F";

/** orderMeta JSON içindeki kompakt sipariş */
export interface CdiOrderMeta {
  n: string;
  p: string;
  see: number | null;
  hand: number | null;
  road: number | null;
  ret: number | null;
  disc: number;
  x: boolean;
  rc: string;
}

/** Gün dokümanındaki kurye özeti (az alan → index dostu) */
export interface StoredCdiCourier {
  n: string;
  c: number;
  see: number | null;
  hand: number | null;
  road: number | null;
  ret: number | null;
  disc: number | null;
  /** Hariç tutulan sipariş sayısı */
  x: number;
}

export interface CourierCdiRow {
  key: string;
  name: string;
  warehouseId: string;
  warehouseName: string;
  dateLabel: string;
  orderCount: number;
  seeScore: number | null;
  handScore: number | null;
  roadScore: number | null;
  returnScore: number | null;
  disciplineScore: number | null;
  grade: CourierGrade | null;
  excluded: boolean;
}

export function courierGradeFromDiscipline(score: number | null): CourierGrade | null {
  if (score == null || Number.isNaN(score)) return null;
  if (score >= 0.95) return "A++";
  if (score >= 0.91) return "A+";
  if (score >= 0.85) return "A";
  if (score >= 0.82) return "C";
  if (score >= 0.79) return "E";
  return "F";
}

export function formatCourierPct(score: number | null): string {
  if (score == null || Number.isNaN(score)) return "—";
  return `%${(score * 100).toFixed(2)}`;
}

function avg(values: Array<number | null | undefined>): number | null {
  let sum = 0;
  let n = 0;
  for (const v of values) {
    if (v == null || Number.isNaN(v)) continue;
    sum += v;
    n++;
  }
  return n ? sum / n : null;
}

export function toCdiOrderMeta(
  order: {
    courierName: string;
    courierKey: string;
    seeScore: number | null;
    handScore: number | null;
    roadScore: number | null;
    returnScore: number | null;
    disciplineScore: number;
    excluded: boolean;
  },
  reportCreatedAt: string
): CdiOrderMeta {
  return {
    n: order.courierName,
    p: order.courierKey,
    see: order.seeScore,
    hand: order.handScore,
    road: order.roadScore,
    ret: order.returnScore,
    disc: order.disciplineScore,
    x: order.excluded,
    rc: reportCreatedAt,
  };
}

function sameMeta(a: CdiOrderMeta, b: CdiOrderMeta): boolean {
  return (
    a.p === b.p &&
    a.see === b.see &&
    a.hand === b.hand &&
    a.road === b.road &&
    a.ret === b.ret &&
    a.disc === b.disc &&
    a.x === b.x
  );
}

/** Mevcut orderMeta + gelen siparişler; daha yeni rapor kazanır. */
export function mergeCdiOrderMeta(
  existing: Readonly<Record<string, CdiOrderMeta>>,
  incoming: Readonly<Record<string, CdiOrderMeta>>
): { next: Record<string, CdiOrderMeta>; changed: number } {
  const next: Record<string, CdiOrderMeta> = { ...existing };
  let changed = 0;
  for (const [orderId, row] of Object.entries(incoming)) {
    const prev = next[orderId];
    if (!prev) {
      next[orderId] = row;
      changed++;
      continue;
    }
    if (prev.rc > row.rc) continue;
    if (sameMeta(prev, row)) continue;
    next[orderId] = row;
    changed++;
  }
  return { next, changed };
}

export function buildCourierAggs(orders: Readonly<Record<string, CdiOrderMeta>>): Record<string, StoredCdiCourier> {
  type Acc = {
    n: string;
    see: Array<number | null>;
    hand: Array<number | null>;
    road: Array<number | null>;
    ret: Array<number | null>;
    disc: number[];
    c: number;
    x: number;
  };
  const byKey = new Map<string, Acc>();
  for (const o of Object.values(orders)) {
    let acc = byKey.get(o.p);
    if (!acc) {
      acc = { n: o.n, see: [], hand: [], road: [], ret: [], disc: [], c: 0, x: 0 };
      byKey.set(o.p, acc);
    }
    acc.n = o.n;
    acc.c++;
    if (o.x) acc.x++;
    acc.see.push(o.see);
    acc.hand.push(o.hand);
    acc.road.push(o.road);
    acc.ret.push(o.ret);
    acc.disc.push(o.disc);
  }
  const out: Record<string, StoredCdiCourier> = {};
  for (const [key, acc] of byKey) {
    out[key] = {
      n: acc.n,
      c: acc.c,
      see: avg(acc.see),
      hand: avg(acc.hand),
      road: avg(acc.road),
      ret: avg(acc.ret),
      disc: avg(acc.disc),
      x: acc.x,
    };
  }
  return out;
}

export function groupCdiOrdersByDay<T extends { orderDate: string }>(orders: T[]): Map<string, T[]> {
  const days = new Map<string, T[]>();
  for (const o of orders) {
    const list = days.get(o.orderDate);
    if (list) list.push(o);
    else days.set(o.orderDate, [o]);
  }
  return days;
}

/**
 * @param mergeAcrossWarehouses true = "Tüm depolar": aynı kurye tek satır,
 *   depo adları "Bostanlı-Ulupark" gibi birleşir. false = depo başına ayrı satır.
 */
export function aggregateCourierCdiRows(
  daysByWarehouse: Array<{
    warehouseId: string;
    warehouseName: string;
    couriers: Record<string, StoredCdiCourier>;
  }>,
  dateLabel: string,
  options: { mergeAcrossWarehouses?: boolean } = {}
): CourierCdiRow[] {
  const merge = options.mergeAcrossWarehouses === true;
  type Acc = {
    name: string;
    warehouseIds: Set<string>;
    warehouseNames: Map<string, string>;
    see: Array<number | null>;
    hand: Array<number | null>;
    road: Array<number | null>;
    ret: Array<number | null>;
    disc: Array<number | null>;
    orderCount: number;
    excludedCount: number;
  };
  const byKey = new Map<string, Acc>();

  for (const wh of daysByWarehouse) {
    for (const [courierKey, c] of Object.entries(wh.couriers)) {
      const mapKey = merge ? courierKey : `${wh.warehouseId}|${courierKey}`;
      let acc = byKey.get(mapKey);
      if (!acc) {
        acc = {
          name: c.n,
          warehouseIds: new Set(),
          warehouseNames: new Map(),
          see: [],
          hand: [],
          road: [],
          ret: [],
          disc: [],
          orderCount: 0,
          excludedCount: 0,
        };
        byKey.set(mapKey, acc);
      }
      acc.name = c.n;
      acc.warehouseIds.add(wh.warehouseId);
      acc.warehouseNames.set(wh.warehouseId, wh.warehouseName);
      acc.orderCount += c.c;
      acc.excludedCount += c.x;
      // Gün ortalamalarını sipariş sayısıyla ağırlıkla birleştir
      if (c.see != null) for (let i = 0; i < c.c; i++) acc.see.push(c.see);
      if (c.hand != null) for (let i = 0; i < c.c; i++) acc.hand.push(c.hand);
      if (c.road != null) for (let i = 0; i < c.c; i++) acc.road.push(c.road);
      if (c.ret != null) for (let i = 0; i < c.c; i++) acc.ret.push(c.ret);
      if (c.disc != null) for (let i = 0; i < c.c; i++) acc.disc.push(c.disc);
    }
  }

  const rows: CourierCdiRow[] = [];
  for (const [mapKey, acc] of byKey) {
    const disciplineScore = avg(acc.disc);
    const warehouseIds = [...acc.warehouseIds];
    // Depo sırası: eklenme sırası yerine isim (tr) — Bostanlı-Ulupark tutarlı görünsün
    const warehouseNameJoined = [...acc.warehouseNames.values()]
      .sort((a, b) => a.localeCompare(b, "tr"))
      .join("-");
    rows.push({
      key: mapKey,
      name: acc.name,
      warehouseId: warehouseIds.length === 1 ? warehouseIds[0]! : "all",
      warehouseName: warehouseNameJoined,
      dateLabel,
      orderCount: acc.orderCount,
      seeScore: avg(acc.see),
      handScore: avg(acc.hand),
      roadScore: avg(acc.road),
      returnScore: avg(acc.ret),
      disciplineScore,
      grade: courierGradeFromDiscipline(disciplineScore),
      excluded: acc.excludedCount === acc.orderCount && acc.orderCount > 0,
    });
  }

  rows.sort((a, b) => (b.disciplineScore ?? -1) - (a.disciplineScore ?? -1));
  return rows;
}
