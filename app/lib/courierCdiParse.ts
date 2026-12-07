/**
 * DPS raporu (.xlsx) içindeki CDI sayfasını okur.
 */
import ExcelJS from "exceljs";
import { DpsReportParseError } from "./dpsReportParse";
import { normalizePickerName, pickerKey } from "./courierCdiMerge";

export const CDI_SHEET = "CDI";

const COLUMN = {
  orderId: "sipariş id",
  date: "date_l",
  courier: "kurye adı",
  see: "siparişi görme puanı",
  hand: "el değiştirme puanı",
  road: "yolda puanı",
  deliver: "müşteriye ulaşma ve teslim puanı",
  ret: "depoya dönüş puanı",
  disc: "kurye disiplin puanı",
  excluded: "is_new_courier_excluded",
} as const;

type ColumnKey = keyof typeof COLUMN;

const ORDER_ID_RE = /^[a-f0-9]{24}$/i;
const NO_RECORD_RE = /there is no record/i;

export interface CdiOrderRow {
  orderId: string;
  /** İstanbul/iş günü YYYY-MM-DD (CDI date_l gün kovası) */
  orderDate: string;
  courierName: string;
  courierKey: string;
  seeScore: number | null;
  handScore: number | null;
  roadScore: number | null;
  deliverScore: number | null;
  returnScore: number | null;
  disciplineScore: number;
  excluded: boolean;
}

export interface CdiParseResult {
  orders: CdiOrderRow[];
  skipped: {
    missingOrderId: number;
    missingCourier: number;
    badDate: number;
    badDiscipline: number;
  };
  noRecords: boolean;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function cellText(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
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

/** CDI date_l genelde gün başı; UTC alanları günü verir. */
function cdiDayYmd(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getUTCFullYear()}-${pad2(value.getUTCMonth() + 1)}-${pad2(value.getUTCDate())}`;
  }
  if (typeof value === "string") {
    const m = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  }
  if (value && typeof value === "object" && "result" in value) {
    return cdiDayYmd((value as { result?: unknown }).result);
  }
  return null;
}

export function cdiOrdersFromRows(header: unknown[], rows: unknown[][]): CdiParseResult {
  const emptySkipped = {
    missingOrderId: 0,
    missingCourier: 0,
    badDate: 0,
    badDiscipline: 0,
  };
  if ([header, ...rows.slice(0, 2)].some((r) => r.some((c) => NO_RECORD_RE.test(cellText(c))))) {
    return { orders: [], skipped: emptySkipped, noRecords: true };
  }

  const index = {} as Record<ColumnKey, number>;
  const missing: string[] = [];
  const normalizedHeader = header.map((h) =>
    cellText(h).replace(/\s+/g, " ").trim().toLocaleLowerCase("tr-TR")
  );
  for (const key of Object.keys(COLUMN) as ColumnKey[]) {
    const i = normalizedHeader.indexOf(COLUMN[key]);
    if (i === -1 && key !== "deliver" && key !== "excluded") missing.push(COLUMN[key]);
    index[key] = i;
  }
  if (missing.length > 0) {
    throw new DpsReportParseError(
      `"${CDI_SHEET}" sayfasında beklenen kolonlar yok: ${missing.join(", ")}. Getir rapor biçimini değiştirmiş olabilir.`
    );
  }

  const skipped = { ...emptySkipped };
  const byId = new Map<string, CdiOrderRow>();

  for (const row of rows) {
    const orderId = cellText(row[index.orderId]).trim();
    if (!ORDER_ID_RE.test(orderId)) {
      skipped.missingOrderId++;
      continue;
    }
    const courierName = normalizePickerName(cellText(row[index.courier]));
    if (!courierName) {
      skipped.missingCourier++;
      continue;
    }
    const orderDate = cdiDayYmd(row[index.date]);
    if (!orderDate) {
      skipped.badDate++;
      continue;
    }
    const disciplineScore = cellNumber(row[index.disc]);
    if (disciplineScore == null) {
      skipped.badDiscipline++;
      continue;
    }

    byId.set(orderId, {
      orderId,
      orderDate,
      courierName,
      courierKey: pickerKey(courierName),
      seeScore: cellNumber(row[index.see]),
      handScore: cellNumber(row[index.hand]),
      roadScore: index.road >= 0 ? cellNumber(row[index.road]) : null,
      deliverScore: index.deliver >= 0 ? cellNumber(row[index.deliver]) : null,
      returnScore: index.ret >= 0 ? cellNumber(row[index.ret]) : null,
      disciplineScore,
      excluded: index.excluded >= 0 ? cellBool(row[index.excluded]) : false,
    });
  }

  return { orders: [...byId.values()], skipped, noRecords: false };
}

export async function parseCdiSheet(content: ArrayBuffer | Uint8Array): Promise<CdiParseResult> {
  const workbook = new ExcelJS.Workbook();
  try {
    const bytes = content instanceof Uint8Array ? content : new Uint8Array(content);
    await workbook.xlsx.load(bytes as unknown as ExcelJS.Buffer);
  } catch {
    throw new DpsReportParseError("Rapor dosyası okunamadı (geçerli bir Excel dosyası değil).");
  }

  const sheet = workbook.worksheets.find(
    (ws) => ws.name.trim().toLocaleLowerCase("tr-TR") === CDI_SHEET.toLocaleLowerCase("tr-TR")
  );
  if (!sheet) {
    throw new DpsReportParseError(
      `Raporda "${CDI_SHEET}" sayfası yok. Sayfalar: ${workbook.worksheets.map((ws) => ws.name).join(", ")}`
    );
  }

  const rowValues = (r: number): unknown[] => {
    const values = sheet.getRow(r).values;
    return Array.isArray(values) ? values.slice(1) : [];
  };

  const header = rowValues(1);
  const rows: unknown[][] = [];
  for (let r = 2; r <= sheet.rowCount; r++) rows.push(rowValues(r));
  return cdiOrdersFromRows(header, rows);
}
