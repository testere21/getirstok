/**
 * Kurye Disiplin İndeksi raporunu indirip Günlük Kurye Detayı satırlarını yazar.
 * DPS xlsx CDI sayfası artık kullanılmaz.
 */
import { parseCdiDailySheet, type CdiDailyCourierRow } from "./courierCdiDailyParse";
import {
  patchCourierCdiState,
  readCourierCdiState,
  writeCourierCdiDayCouriers,
  type CourierCdiEntry,
} from "./courierCdiStore";
import type { StoredCdiCourier } from "./courierCdiMerge";
import {
  DpsReportApiError,
  downloadCdiReport,
  listCdiReports,
  requireFranchiseToken,
  type DpsReportSummary,
} from "./getirDpsReportService";

const DAY_WRITE_CONCURRENCY = 8;
/** Günlük Kurye Detayı şeması */
export const CDI_DAILY_SCHEMA = 4;

export interface CdiSyncResult {
  processed: number;
  remaining: number;
  report: {
    id: string;
    startDate: string | null;
    endDate: string | null;
    warehouseIds: string[];
    rows: number;
    kept: number;
    unassigned: number;
    couriersWritten: number;
    daysWritten: number;
    noRecords: boolean;
    fileGone: boolean;
  } | null;
  newCouriers: string[];
}

async function runLimited<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += limit) {
    await Promise.all(items.slice(i, i + limit).map(worker));
  }
}

function toStored(row: CdiDailyCourierRow): StoredCdiCourier {
  return {
    n: row.courierName,
    c: row.orderCount,
    see: row.seeScore,
    hand: row.handScore,
    road: row.roadScore,
    ret: row.returnScore,
    disc: row.disciplineScore,
    x: row.excluded ? row.orderCount : 0,
  };
}

function needsCdiProcessing(report: DpsReportSummary, processed: Record<string, { fileGone?: boolean; schema?: number }>): boolean {
  const info = processed[report.id];
  if (!info) return true;
  if (info.fileGone) return false;
  if (info.schema !== CDI_DAILY_SCHEMA) return true;
  return false;
}

/** Eskiden yeniye: daha yeni rapor aynı günü ezer */
function pendingCdiReports(
  reports: DpsReportSummary[],
  processed: Record<string, { fileGone?: boolean; schema?: number }>
): DpsReportSummary[] {
  return reports
    .filter((r) => needsCdiProcessing(r, processed))
    .sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
}

/**
 * Okunmamış bir Kurye Disiplin İndeksi raporunu işler.
 * Panel `remaining` 0 olana kadar tekrar çağırır.
 */
export async function syncNextCdiReport(): Promise<CdiSyncResult> {
  const now = new Date().toISOString();
  const token = await requireFranchiseToken();
  const [reports, state] = await Promise.all([listCdiReports(token), readCourierCdiState()]);
  const pending = pendingCdiReports(reports, state.processedReports);
  const report = pending[0];

  if (!report) {
    await patchCourierCdiState({ lastSyncAt: now });
    return { processed: 0, remaining: 0, report: null, newCouriers: [] };
  }

  const reportInfoBase = {
    at: now,
    startDate: report.startDate,
    endDate: report.endDate,
    schema: CDI_DAILY_SCHEMA,
  };

  let file: ArrayBuffer;
  try {
    file = await downloadCdiReport(report, token);
  } catch (error) {
    if (!(error instanceof DpsReportApiError) || error.code !== "FILE_GONE") throw error;
    await patchCourierCdiState({
      processedReports: {
        [report.id]: { ...reportInfoBase, rows: 0, kept: 0, daysWritten: 0, fileGone: true },
      },
      lastSyncAt: now,
    });
    return {
      processed: 1,
      remaining: pending.length - 1,
      report: {
        id: report.id,
        startDate: report.startDate,
        endDate: report.endDate,
        warehouseIds: report.warehouseIds,
        rows: 0,
        kept: 0,
        unassigned: 0,
        couriersWritten: 0,
        daysWritten: 0,
        noRecords: false,
        fileGone: true,
      },
      newCouriers: [],
    };
  }

  const parsed = await parseCdiDailySheet(file);
  if (parsed.noRecords) {
    await patchCourierCdiState({
      processedReports: {
        [report.id]: { ...reportInfoBase, rows: 0, kept: 0, daysWritten: 0 },
      },
      lastSyncAt: now,
    });
    return {
      processed: 1,
      remaining: pending.length - 1,
      report: {
        id: report.id,
        startDate: report.startDate,
        endDate: report.endDate,
        warehouseIds: report.warehouseIds,
        rows: 0,
        kept: 0,
        unassigned: 0,
        couriersWritten: 0,
        daysWritten: 0,
        noRecords: true,
        fileGone: false,
      },
      newCouriers: [],
    };
  }

  const byWhDay = new Map<string, Record<string, StoredCdiCourier>>();
  const addedCouriers: Record<string, CourierCdiEntry> = {};
  const newCourierNames: string[] = [];
  let latestDay = state.latestDay;
  let unassigned = 0;

  for (const row of parsed.rows) {
    if (!row.warehouseId) {
      unassigned++;
      continue;
    }
    const key = `${row.warehouseId}|${row.day}`;
    let map = byWhDay.get(key);
    if (!map) {
      map = {};
      byWhDay.set(key, map);
    }
    map[row.courierKey] = toStored(row);
    if (!latestDay || row.day > latestDay) latestDay = row.day;

    const prev = state.couriers[row.courierKey] ?? addedCouriers[row.courierKey];
    if (!prev) {
      addedCouriers[row.courierKey] = {
        name: row.courierName,
        warehouseId: row.warehouseId,
        firstSeenAt: now,
      };
      newCourierNames.push(row.courierName);
    } else if (prev.warehouseId !== row.warehouseId) {
      addedCouriers[row.courierKey] = {
        name: row.courierName,
        warehouseId: row.warehouseId,
        firstSeenAt: prev.firstSeenAt,
      };
    }
  }

  unassigned += parsed.skipped.badDepo;
  const kept = parsed.rows.length - parsed.skipped.badDepo;

  let couriersWritten = 0;
  let daysWritten = 0;
  const jobs = [...byWhDay.entries()].map(([key, couriers]) => {
    const sep = key.indexOf("|");
    return { warehouseId: key.slice(0, sep), ymd: key.slice(sep + 1), couriers };
  });

  await runLimited(jobs, DAY_WRITE_CONCURRENCY, async ({ warehouseId, ymd, couriers }) => {
    const n = await writeCourierCdiDayCouriers(warehouseId, ymd, couriers);
    if (n > 0) {
      couriersWritten += n;
      daysWritten++;
    }
  });

  await patchCourierCdiState({
    processedReports: {
      [report.id]: {
        ...reportInfoBase,
        rows: parsed.rows.length,
        kept,
        daysWritten,
      },
    },
    ...(Object.keys(addedCouriers).length > 0 ? { couriers: addedCouriers } : {}),
    ...(latestDay ? { latestDay } : {}),
    lastSyncAt: now,
  });

  return {
    processed: 1,
    remaining: pending.length - 1,
    report: {
      id: report.id,
      startDate: report.startDate,
      endDate: report.endDate,
      warehouseIds: report.warehouseIds,
      rows: parsed.rows.length,
      kept,
      unassigned,
      couriersWritten,
      daysWritten,
      noRecords: false,
      fileGone: false,
    },
    newCouriers: newCourierNames,
  };
}
