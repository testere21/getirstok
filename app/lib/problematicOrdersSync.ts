/**
 * DPS xlsx "Sorunsuz Teslimat" satırlarını depo günlerine yazar.
 * Depo: sipariş id → Depo İçi Süre; yoksa toplayıcı deposu; yoksa tek depo raporu.
 */
import { isPickerStatsWarehouseId } from "./franchiseWarehouses";
import {
  parseProblematicOrdersSheet,
  type ProblematicOrderRow,
} from "./problematicOrdersParse";
import {
  patchProblematicOrdersState,
  readProblematicOrdersState,
  toStoredProblematicItem,
  writeProblematicOrderDayMerge,
  type StoredProblematicItem,
} from "./problematicOrdersStore";

const DAY_WRITE_CONCURRENCY = 8;

export interface ProblematicOrdersSyncResult {
  rows: number;
  kept: number;
  unassigned: number;
  rowsWritten: number;
  daysWritten: number;
  noRecords: boolean;
  latestDay: string | null;
}

async function runLimited<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += limit) {
    await Promise.all(items.slice(i, i + limit).map(worker));
  }
}

function resolveWarehouse(
  row: ProblematicOrderRow,
  options: {
    orderWarehouses: ReadonlyMap<string, string>;
    pickerWarehouses: ReadonlyMap<string, string>;
    singleWarehouseId: string | null;
  }
): string | null {
  if (row.orderId) {
    const fromOrder = options.orderWarehouses.get(row.orderId);
    if (fromOrder && isPickerStatsWarehouseId(fromOrder)) return fromOrder;
  }
  const fromPicker = options.pickerWarehouses.get(row.pickerKey);
  if (fromPicker && isPickerStatsWarehouseId(fromPicker)) return fromPicker;
  if (options.singleWarehouseId && isPickerStatsWarehouseId(options.singleWarehouseId)) {
    return options.singleWarehouseId;
  }
  return null;
}

export async function writeProblematicOrdersFromDpsReport(options: {
  file: ArrayBuffer;
  reportId: string;
  reportCreatedAt: string;
  singleWarehouseId: string | null;
  orderWarehouses: ReadonlyMap<string, string>;
  pickerWarehouses: ReadonlyMap<string, string>;
}): Promise<ProblematicOrdersSyncResult> {
  const now = new Date().toISOString();
  const state = await readProblematicOrdersState();
  const parsed = await parseProblematicOrdersSheet(options.file);

  if (parsed.noRecords) {
    return {
      rows: 0,
      kept: 0,
      unassigned: 0,
      rowsWritten: 0,
      daysWritten: 0,
      noRecords: true,
      latestDay: state.latestDay,
    };
  }

  const byWarehouseDay = new Map<string, Record<string, StoredProblematicItem>>();
  let unassigned = 0;
  let latestDay = state.latestDay;

  for (const row of parsed.rows) {
    const warehouseId = resolveWarehouse(row, {
      orderWarehouses: options.orderWarehouses,
      pickerWarehouses: options.pickerWarehouses,
      singleWarehouseId: options.singleWarehouseId,
    });
    if (!warehouseId) {
      unassigned++;
      continue;
    }
    if (!latestDay || row.orderDate > latestDay) latestDay = row.orderDate;
    const key = `${warehouseId}|${row.orderDate}`;
    let bucket = byWarehouseDay.get(key);
    if (!bucket) {
      bucket = {};
      byWarehouseDay.set(key, bucket);
    }
    bucket[row.id] = toStoredProblematicItem(row, options.reportCreatedAt);
  }

  let rowsWritten = 0;
  let daysWritten = 0;
  const jobs = [...byWarehouseDay.entries()].map(([key, items]) => {
    const [warehouseId, ymd] = key.split("|");
    return { warehouseId, ymd, items };
  });

  await runLimited(jobs, DAY_WRITE_CONCURRENCY, async ({ warehouseId, ymd, items }) => {
    const written = await writeProblematicOrderDayMerge(warehouseId, ymd, items);
    if (written === 0) return;
    rowsWritten += written;
    daysWritten++;
  });

  await patchProblematicOrdersState({
    lastSyncAt: now,
    ...(latestDay ? { latestDay } : {}),
  });

  return {
    rows: parsed.rows.length,
    kept: parsed.rows.length - unassigned,
    unassigned,
    rowsWritten,
    daysWritten,
    noRecords: false,
    latestDay,
  };
}
