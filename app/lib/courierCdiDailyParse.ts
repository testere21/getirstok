/**
 * Kurye Disiplin İndeksi (.xlsx) → "Günlük Kurye Detayı" sayfası.
 * Getir'in günlük kurye özetini olduğu gibi okur (sipariş ortalaması yapılmaz).
 */
import ExcelJS from "exceljs";
import { DpsReportParseError } from "./dpsReportParse";
import {
  BOSTANLI_WAREHOUSE_ID,
  SOGUKKUYU_WAREHOUSE_ID,
  ULUPARK_WAREHOUSE_ID,
  isPickerStatsWarehouseId,
} from "./franchiseWarehouses";
import { normalizePickerName, pickerKey } from "./courierCdiMerge";
import type { CourierGrade } from "./courierCdiMerge";

export const CDI_DAILY_SHEET = "Günlük Kurye Detayı";

const COLUMN = {
  courier: "kurye adı",
  depo: "depo adı",
  date: "date_l",
  orders: "sipariş sayısı",
  see: "siparişi görme puanı",
  hand: "el değiştirme puanı",
  road: "yolda puanı",
  ret: "depoya dönüş puanı",
  disc: "kurye disiplin puanı",
  grade: "kurye harf notu",
  excluded: "is_new_courier_excluded",
} as const;

type ColumnKey = keyof typeof COLUMN;

const NO_RECORD_RE = /there is no record/i;

const DEPO_NAME_TO_ID: Record<string, string> = {
  soğukkuyu: SOGUKKUYU_WAREHOUSE_ID,
  sogukkuyu: SOGUKKUYU_WAREHOUSE_ID,
  bostanlıbüyük: BOSTANLI_WAREHOUSE_ID,
  bostanlibuyuk: BOSTANLI_WAREHOUSE_ID,
  bostanlı: BOSTANLI_WAREHOUSE_ID,
  bostanli: BOSTANLI_WAREHOUSE_ID,
  ulupark: ULUPARK_WAREHOUSE_ID,
};

const GRADES = new Set<CourierGrade>(["A++", "A+", "A", "C", "E", "F"]);

export interface CdiDailyCourierRow {
  courierName: string;
  courierKey: string;
  warehouseId: string;
  warehouseNameRaw: string;
  /** İstanbul takvim günü YYYY-MM-DD */
  day: string;
  orderCount: number;
  seeScore: number | null;
  handScore: number | null;
  roadScore: number | null;
  returnScore: number | null;
  disciplineScore: number;
  grade: CourierGrade | null;
  excluded: boolean;
}

export interface CdiDailyParseResult {
  rows: CdiDailyCourierRow[];
  skipped: {
    missingCourier: number;
    badDate: number;
    badDepo: number;
    badDiscipline: number;
    badOrders: number;
  };
  noRecords: boolean;
}

function cellText(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object" && "richText" in value) {
    const parts = (value as { richText?: { text?: string }[] }).richText ?? [];
    return parts.map((p) => p.text ?? "").join("");
  }
  if (typeof value === "object" && "result" in value) {
    return cellText((value as { result?: unknown }).result);
  }
  if (typeof value === "object" && "text" in value) {
    return cellText((value as { text?: unknown }).text);
  }
  return String(value);
}

function cellNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value && typeof value === "object" && "result" in value) {
    return cellNumber((value as { result?: unknown }).result);
  }
  if (typeof value === "string" && value.trim()) {
    const raw = value.trim();
    const hasPct = raw.includes("%");
    const n = Number(raw.replace("%", "").replace(",", "."));
    if (!Number.isFinite(n)) return null;
    return hasPct ? n / 100 : n > 1.5 ? n / 100 : n;
  }
  return null;
}

function cellBool(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  const t = cellText(value).trim().toLocaleLowerCase("tr-TR");
  return t === "true" || t === "1" || t === "evet";
}

function cellInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.round(value);
  if (value && typeof value === "object" && "result" in value) {
    return cellInt((value as { result?: unknown }).result);
  }
  const raw = cellText(value).trim().replace(",", ".");
  if (!raw || raw.includes("%")) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(n) : null;
}

/** date_l → İstanbul takvim günü (gece yarısı +3 kaymalarını bozmaz) */
export function cdiDailyDayYmd(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Istanbul" }).format(value);
  }
  if (typeof value === "string") {
    const m = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) {
      return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Istanbul" }).format(d);
    }
  }
  if (value && typeof value === "object" && "result" in value) {
    return cdiDailyDayYmd((value as { result?: unknown }).result);
  }
  return null;
}

export function resolveCdiDepoName(raw: string): string | null {
  const keyTr = raw.trim().toLocaleLowerCase("tr-TR").replace(/\s+/g, "");
  const ascii = keyTr
    .replace(/ı/g, "i")
    .replace(/İ/g, "i")
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ş/g, "s")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c");
  const id = DEPO_NAME_TO_ID[keyTr] ?? DEPO_NAME_TO_ID[ascii];
  return id && isPickerStatsWarehouseId(id) ? id : null;
}

function parseGrade(raw: string): CourierGrade | null {
  const g = raw.trim().toUpperCase() as CourierGrade;
  return GRADES.has(g) ? g : null;
}

export function cdiDailyRowsFromSheet(header: unknown[], rows: unknown[][]): CdiDailyParseResult {
  const emptySkipped = {
    missingCourier: 0,
    badDate: 0,
    badDepo: 0,
    badDiscipline: 0,
    badOrders: 0,
  };
  if ([header, ...rows.slice(0, 2)].some((r) => r.some((c) => NO_RECORD_RE.test(cellText(c))))) {
    return { rows: [], skipped: emptySkipped, noRecords: true };
  }

  const index = {} as Record<ColumnKey, number>;
  const missing: string[] = [];
  const normalizedHeader = header.map((h) =>
    cellText(h).replace(/\s+/g, " ").trim().toLocaleLowerCase("tr-TR")
  );
  for (const key of Object.keys(COLUMN) as ColumnKey[]) {
    const i = normalizedHeader.indexOf(COLUMN[key]);
    if (i === -1 && key !== "excluded" && key !== "grade") missing.push(COLUMN[key]);
    index[key] = i;
  }
  if (missing.length > 0) {
    throw new DpsReportParseError(
      `"${CDI_DAILY_SHEET}" sayfasında beklenen kolonlar yok: ${missing.join(", ")}. Getir rapor biçimini değiştirmiş olabilir.`
    );
  }

  const skipped = { ...emptySkipped };
  const out: CdiDailyCourierRow[] = [];

  for (const row of rows) {
    const courierName = normalizePickerName(cellText(row[index.courier]));
    if (!courierName) {
      skipped.missingCourier++;
      continue;
    }
    const day = cdiDailyDayYmd(row[index.date]);
    if (!day) {
      skipped.badDate++;
      continue;
    }
    const depoRaw = cellText(row[index.depo]).trim();
    const warehouseId = resolveCdiDepoName(depoRaw);
    if (!warehouseId) {
      skipped.badDepo++;
      continue;
    }
    const disciplineScore = cellNumber(row[index.disc]);
    if (disciplineScore == null) {
      skipped.badDiscipline++;
      continue;
    }
    const orderCount = cellInt(row[index.orders]);
    if (orderCount == null || orderCount < 0) {
      skipped.badOrders++;
      continue;
    }

    out.push({
      courierName,
      courierKey: pickerKey(courierName),
      warehouseId,
      warehouseNameRaw: depoRaw,
      day,
      orderCount,
      seeScore: cellNumber(row[index.see]),
      handScore: cellNumber(row[index.hand]),
      roadScore: index.road >= 0 ? cellNumber(row[index.road]) : null,
      returnScore: index.ret >= 0 ? cellNumber(row[index.ret]) : null,
      disciplineScore,
      grade: index.grade >= 0 ? parseGrade(cellText(row[index.grade])) : null,
      excluded: index.excluded >= 0 ? cellBool(row[index.excluded]) : false,
    });
  }

  return { rows: out, skipped, noRecords: false };
}

export async function parseCdiDailySheet(
  content: ArrayBuffer | Uint8Array
): Promise<CdiDailyParseResult> {
  const workbook = new ExcelJS.Workbook();
  try {
    const bytes = content instanceof Uint8Array ? content : new Uint8Array(content);
    await workbook.xlsx.load(bytes as unknown as ExcelJS.Buffer);
  } catch {
    throw new DpsReportParseError("Rapor dosyası okunamadı (geçerli bir Excel dosyası değil).");
  }

  const want = CDI_DAILY_SHEET.toLocaleLowerCase("tr-TR");
  const sheet = workbook.worksheets.find((ws) => ws.name.trim().toLocaleLowerCase("tr-TR") === want);
  if (!sheet) {
    throw new DpsReportParseError(
      `Raporda "${CDI_DAILY_SHEET}" sayfası yok. Sayfalar: ${workbook.worksheets.map((ws) => ws.name).join(", ")}`
    );
  }

  const rowValues = (r: number): unknown[] => {
    const values = sheet.getRow(r).values;
    return Array.isArray(values) ? values.slice(1) : [];
  };

  const header = rowValues(1);
  const rows: unknown[][] = [];
  for (let r = 2; r <= sheet.rowCount; r++) rows.push(rowValues(r));
  return cdiDailyRowsFromSheet(header, rows);
}
