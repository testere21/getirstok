/**
 * DPS xlsx içindeki CDI'yi depo günlerine yazar.
 *
 * Depo kuralı: kuryenin o gündeki siparişleri tek depoya yazılır —
 * son siparişin (Depo İçi Süre zamanına göre) deposu. Sipariş deposuna göre bölünmez.
 */
import {
  groupCdiOrdersByDay,
  toCdiOrderMeta,
  type CdiOrderMeta,
} from "./courierCdiMerge";
import { parseCdiSheet, type CdiOrderRow } from "./courierCdiParse";
import {
  courierWarehouseMap,
  patchCourierCdiState,
  readCourierCdiState,
  removeCourierCdiOrdersFromDay,
  writeCourierCdiDayMerge,
  type CourierCdiEntry,
} from "./courierCdiStore";
import { isPickerStatsWarehouseId, PICKER_STATS_WAREHOUSE_IDS } from "./franchiseWarehouses";

const DAY_WRITE_CONCURRENCY = 8;

export interface CdiSyncWriteResult {
  orders: number;
  kept: number;
  unassigned: number;
  ordersWritten: number;
  daysWritten: number;
  noRecords: boolean;
  newCouriers: string[];
  latestDay: string | null;
}

async function runLimited<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += limit) {
    await Promise.all(items.slice(i, i + limit).map(worker));
  }
}

function resolveOrderWarehouse(
  order: CdiOrderRow,
  options: {
    orderWarehouses: ReadonlyMap<string, string>;
    courierWarehouses: ReadonlyMap<string, string>;
    singleWarehouseId: string | null;
  }
): string | null {
  const fromOrder = options.orderWarehouses.get(order.orderId);
  if (fromOrder && isPickerStatsWarehouseId(fromOrder)) return fromOrder;
  const fromCourier = options.courierWarehouses.get(order.courierKey);
  if (fromCourier && isPickerStatsWarehouseId(fromCourier)) return fromCourier;
  if (options.singleWarehouseId && isPickerStatsWarehouseId(options.singleWarehouseId)) {
    return options.singleWarehouseId;
  }
  return null;
}

/** Kurye+gün grubunda son siparişin deposunu seçer (zaman varsa zamana göre). */
function homeWarehouseForCourierDay(
  items: Array<{ warehouseId: string; at: number; order: { orderId: string } }>
): string {
  const withTime = items.filter((i) => i.at > 0);
  if (withTime.length > 0) {
    let best = withTime[0];
    for (const i of withTime) {
      if (
        i.at > best.at ||
        (i.at === best.at && i.order.orderId > best.order.orderId)
      ) {
        best = i;
      }
    }
    return best.warehouseId;
  }
  let best = items[0];
  for (const i of items) {
    if (i.order.orderId > best.order.orderId) best = i;
  }
  return best.warehouseId;
}

/**
 * İndirilmiş DPS dosyasından CDI'yi okuyup Firestore'a yazar.
 * `orderWarehouses` / `orderTimes`: Depo İçi Süre sipariş id → depo / zaman.
 */
export async function writeCdiFromDpsReport(options: {
  file: ArrayBuffer;
  reportId: string;
  reportCreatedAt: string;
  singleWarehouseId: string | null;
  orderWarehouses: ReadonlyMap<string, string>;
  orderTimes?: ReadonlyMap<string, string>;
}): Promise<CdiSyncWriteResult> {
  const now = new Date().toISOString();
  const state = await readCourierCdiState();
  const courierWarehouses = courierWarehouseMap(state.couriers);
  const parsed = await parseCdiSheet(options.file);

  if (parsed.noRecords) {
    return {
      orders: 0,
      kept: 0,
      unassigned: 0,
      ordersWritten: 0,
      daysWritten: 0,
      noRecords: true,
      newCouriers: [],
      latestDay: state.latestDay,
    };
  }

  const unassigned: CdiOrderRow[] = [];
  type Tagged = { order: CdiOrderRow; warehouseId: string; at: number };
  const tagged: Tagged[] = [];

  for (const order of parsed.orders) {
    const warehouseId = resolveOrderWarehouse(order, {
      orderWarehouses: options.orderWarehouses,
      courierWarehouses,
      singleWarehouseId: options.singleWarehouseId,
    });
    if (!warehouseId) {
      unassigned.push(order);
      continue;
    }
    const iso = options.orderTimes?.get(order.orderId);
    const at = iso ? Date.parse(iso) : 0;
    tagged.push({ order, warehouseId, at: Number.isFinite(at) ? at : 0 });
  }

  const byCourierDay = new Map<string, Tagged[]>();
  for (const t of tagged) {
    const key = `${t.order.courierKey}|${t.order.orderDate}`;
    const list = byCourierDay.get(key);
    if (list) list.push(t);
    else byCourierDay.set(key, [t]);
  }

  const byWarehouse = new Map<string, CdiOrderRow[]>();
  const addedCouriers: Record<string, CourierCdiEntry> = {};
  const newCourierNames: string[] = [];
  const cleanups: Array<{ ymd: string; homeWh: string; orderIds: string[] }> = [];

  for (const items of byCourierDay.values()) {
    const homeWh = homeWarehouseForCourierDay(items);
    const ymd = items[0].order.orderDate;
    const orders = items.map((i) => i.order);
    const list = byWarehouse.get(homeWh);
    if (list) list.push(...orders);
    else byWarehouse.set(homeWh, [...orders]);

    cleanups.push({ ymd, homeWh, orderIds: orders.map((o) => o.orderId) });

    const sample = items[0].order;
    const prev = state.couriers[sample.courierKey];
    if (!prev) {
      if (!addedCouriers[sample.courierKey]) {
        addedCouriers[sample.courierKey] = {
          name: sample.courierName,
          warehouseId: homeWh,
          firstSeenAt: now,
        };
        newCourierNames.push(sample.courierName);
      } else {
        addedCouriers[sample.courierKey].warehouseId = homeWh;
      }
    } else if (prev.warehouseId !== homeWh) {
      addedCouriers[sample.courierKey] = {
        name: sample.courierName,
        warehouseId: homeWh,
        firstSeenAt: prev.firstSeenAt,
      };
    }
  }

  let latestDay = state.latestDay;
  const dayJobs: { warehouseId: string; ymd: string; orders: CdiOrderRow[] }[] = [];
  for (const [warehouseId, orders] of byWarehouse) {
    for (const [ymd, dayOrders] of groupCdiOrdersByDay(orders)) {
      if (!latestDay || ymd > latestDay) latestDay = ymd;
      dayJobs.push({ warehouseId, ymd, orders: dayOrders });
    }
  }

  let ordersWritten = 0;
  let daysWritten = 0;
  await runLimited(dayJobs, DAY_WRITE_CONCURRENCY, async ({ warehouseId, ymd, orders }) => {
    const incoming: Record<string, CdiOrderMeta> = {};
    for (const o of orders) {
      incoming[o.orderId] = toCdiOrderMeta(o, options.reportCreatedAt);
    }
    const written = await writeCourierCdiDayMerge(warehouseId, ymd, incoming);
    if (written === 0) return;
    ordersWritten += written;
    daysWritten++;
  });

  await runLimited(cleanups, DAY_WRITE_CONCURRENCY, async ({ ymd, homeWh, orderIds }) => {
    for (const warehouseId of PICKER_STATS_WAREHOUSE_IDS) {
      if (warehouseId === homeWh) continue;
      await removeCourierCdiOrdersFromDay(warehouseId, ymd, orderIds);
    }
  });

  const kept = parsed.orders.length - unassigned.length;
  await patchCourierCdiState({
    ...(Object.keys(addedCouriers).length > 0 ? { couriers: addedCouriers } : {}),
    ...(latestDay ? { latestDay } : {}),
    lastSyncAt: now,
  });

  return {
    orders: parsed.orders.length,
    kept,
    unassigned: unassigned.length,
    ordersWritten,
    daysWritten,
    noRecords: parsed.noRecords,
    newCouriers: newCourierNames,
    latestDay,
  };
}
