/**
 * DPS "Sorunsuz Teslimat" sayfasını okur (aslında sorunlu/feedback satırları).
 * Ham Getir kolonları ve sadeleştirilmiş TARİH/TOPLAYICI biçimini destekler.
 */
import ExcelJS from "exceljs";
import { DpsReportParseError } from "./dpsReportParse";
import { normalizePickerName, pickerKey } from "./pickerStatsMerge";

export const PROBLEMATIC_ORDERS_SHEET = "Sorunsuz Teslimat";

const ORDER_ID_RE = /^[a-f0-9]{24}$/i;
const NO_RECORD_RE = /there is no record/i;

export type ProblematicKind = "feedback" | "low_star" | "cancel";

export interface ProblematicOrderRow {
  /** Satır kimliği (depo gününde tekil) */
  id: string;
  orderId: string;
  /** Görünen tarih: YYYY-MM-DD HH:MM:SS (İstanbul duvar saati) */
  atDisplay: string;
  /** Gün kovası YYYY-MM-DD */
  orderDate: string;
  pickerName: string;
  pickerKey: string;
  courierName: string;
  courierKey: string;
  description: string;
  productCount: number;
  productName: string;
  kind: ProblematicKind;
}

export interface ProblematicOrdersParseResult {
  rows: ProblematicOrderRow[];
  skipped: {
    empty: number;
    badDate: number;
    missingPicker: number;
  };
  noRecords: boolean;
  format: "raw" | "simple" | "empty";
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
    const n = Number(value.trim().replace(",", "."));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Excel tarihini İstanbul duvar saati olarak okur. */
function istanbulWall(value: unknown): { ymd: string; display: string } | null {
  let wall: Date | null = null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    wall = value;
  } else if (typeof value === "string") {
    const m = value
      .trim()
      .match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/);
    if (m) {
      const ms = m[7] ? Number(m[7].slice(0, 3).padEnd(3, "0")) : 0;
      wall = new Date(
        Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0, ms)
      );
    }
  } else if (value && typeof value === "object" && "result" in value) {
    return istanbulWall((value as { result?: unknown }).result);
  }
  if (!wall || Number.isNaN(wall.getTime())) return null;
  const y = wall.getUTCFullYear();
  const mo = pad2(wall.getUTCMonth() + 1);
  const d = pad2(wall.getUTCDate());
  const h = pad2(wall.getUTCHours());
  const mi = pad2(wall.getUTCMinutes());
  const s = pad2(wall.getUTCSeconds());
  return { ymd: `${y}-${mo}-${d}`, display: `${y}-${mo}-${d} ${h}:${mi}:${s}` };
}

function normHeader(h: unknown): string {
  return cellText(h).replace(/\s+/g, " ").trim().toLocaleLowerCase("tr-TR");
}

function findCol(header: string[], ...aliases: string[]): number {
  for (const a of aliases) {
    const i = header.indexOf(a.toLocaleLowerCase("tr-TR"));
    if (i >= 0) return i;
  }
  return -1;
}

function truthyFlag(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  const t = cellText(value).trim().toLocaleLowerCase("tr-TR");
  return t === "1" || t === "true" || t === "evet";
}

function rowId(parts: string[]): string {
  return parts
    .map((p) => p.replace(/\|/g, "_").trim())
    .filter(Boolean)
    .join("|")
    .slice(0, 180);
}

function detectFormat(header: string[]): "raw" | "simple" | "unknown" {
  if (findCol(header, "sipariş id", "siparis id") >= 0 && findCol(header, "kurye adı", "kurye adi") >= 0) {
    return "raw";
  }
  if (
    findCol(header, "tarih") >= 0 &&
    findCol(header, "toplayıcı", "toplayici") >= 0 &&
    findCol(header, "ad soyad") >= 0
  ) {
    return "simple";
  }
  return "unknown";
}

function parseSimple(header: string[], rows: unknown[][]): ProblematicOrdersParseResult {
  const iDate = findCol(header, "tarih");
  const iPicker = findCol(header, "toplayıcı", "toplayici");
  const iCourier = findCol(header, "ad soyad");
  const iDesc = findCol(header, "açıklama", "aciklama");
  const iCount = findCol(header, "ürün sayısı", "urun sayisi");
  const iProduct = findCol(header, "ürün", "urun", "ürün adı", "urun adi");

  const skipped = { empty: 0, badDate: 0, missingPicker: 0 };
  const out: ProblematicOrderRow[] = [];

  rows.forEach((row, idx) => {
    const pickerName = normalizePickerName(cellText(row[iPicker]));
    const courierName = normalizePickerName(cellText(row[iCourier]));
    const description = cellText(row[iDesc]).trim();
    const productName = cellText(row[iProduct]).trim();
    const productCount = cellNumber(row[iCount]) ?? (productName ? 1 : 0);
    const wall = istanbulWall(row[iDate]);

    if (!pickerName && !description && !productName && !wall) {
      skipped.empty++;
      return;
    }
    if (!pickerName) {
      skipped.missingPicker++;
      return;
    }
    if (!wall) {
      skipped.badDate++;
      return;
    }
    if (!description && !productName && productCount === 0) {
      skipped.empty++;
      return;
    }

    const id = rowId([
      wall.ymd,
      pickerKey(pickerName),
      pickerKey(courierName),
      description,
      productName,
      String(idx),
    ]);
    out.push({
      id,
      orderId: id,
      atDisplay: wall.display,
      orderDate: wall.ymd,
      pickerName,
      pickerKey: pickerKey(pickerName),
      courierName,
      courierKey: pickerKey(courierName || pickerName),
      description,
      productCount,
      productName,
      kind: "feedback",
    });
  });

  return {
    rows: out.filter(isMeaningfulProblematicRow),
    skipped,
    noRecords: false,
    format: "simple",
  };
}

function parseRaw(header: string[], rows: unknown[][]): ProblematicOrdersParseResult {
  const iOrder = findCol(header, "sipariş id", "siparis id");
  const iDate = findCol(header, "sipariş tarihi", "siparis tarihi");
  const iPicker = findCol(header, "toplayıcı adı", "toplayici adi");
  const iCourier = findCol(header, "kurye adı", "kurye adi");
  const iFbId = findCol(header, "feedback id");
  const iDesc = findCol(header, "feedback açıklama", "feedback aciklama");
  const iProductId = findCol(header, "feedback product");
  const iCount = findCol(header, "feedback ürün sayısı", "feedback urun sayisi");
  const iProduct = findCol(header, "şikayet item name", "sikayet item name");
  const iLow = findCol(header, "düşük yıldız siparişi", "dusuk yildiz siparisi");
  const iLowTag = findCol(header, "düşük yıldız tag title", "dusuk yildiz tag title");
  const iCancel = findCol(header, "iptal sipariş", "iptal siparis");
  const iCancelTag = findCol(header, "iptal sipariş tag title", "iptal siparis tag title");

  if (iOrder < 0 || iDate < 0 || iPicker < 0) {
    throw new DpsReportParseError(
      `"${PROBLEMATIC_ORDERS_SHEET}" sayfasında beklenen kolonlar yok (sipariş id / tarihi / toplayıcı).`
    );
  }

  const skipped = { empty: 0, badDate: 0, missingPicker: 0 };
  const seen = new Set<string>();
  const out: ProblematicOrderRow[] = [];
  const ordersWithFeedback = new Set<string>();
  type PendingExtra = {
    orderId: string;
    atDisplay: string;
    orderDate: string;
    pickerName: string;
    pickerKey: string;
    courierName: string;
    courierKey: string;
    kind: "low_star" | "cancel";
    description: string;
  };
  const extras: PendingExtra[] = [];

  const push = (row: ProblematicOrderRow) => {
    if (seen.has(row.id)) return;
    seen.add(row.id);
    out.push(row);
  };

  for (const row of rows) {
    const orderIdRaw = cellText(row[iOrder]).trim();
    const orderId = ORDER_ID_RE.test(orderIdRaw) ? orderIdRaw : "";
    const pickerName = normalizePickerName(cellText(row[iPicker]));
    const courierName = normalizePickerName(iCourier >= 0 ? cellText(row[iCourier]) : "");
    const wall = istanbulWall(row[iDate]);
    const description = iDesc >= 0 ? cellText(row[iDesc]).trim() : "";
    const productName = iProduct >= 0 ? cellText(row[iProduct]).trim() : "";
    const productId = iProductId >= 0 ? cellText(row[iProductId]).trim() : "";
    const feedbackId = iFbId >= 0 ? cellText(row[iFbId]).trim() : "";
    const productCount = iCount >= 0 ? cellNumber(row[iCount]) ?? 0 : productName ? 1 : 0;
    const lowStar = iLow >= 0 && truthyFlag(row[iLow]);
    const cancel = iCancel >= 0 && truthyFlag(row[iCancel]);
    const lowTag = iLowTag >= 0 ? cellText(row[iLowTag]).trim() : "";
    const cancelTag = iCancelTag >= 0 ? cellText(row[iCancelTag]).trim() : "";

    if (!orderId && !pickerName && !description && !productName) {
      skipped.empty++;
      continue;
    }
    if (!pickerName) {
      skipped.missingPicker++;
      continue;
    }
    if (!wall) {
      skipped.badDate++;
      continue;
    }

    const resolvedOrderId = orderId || rowId([wall.ymd, pickerKey(pickerName), String(out.length)]);
    const base = {
      orderId: resolvedOrderId,
      atDisplay: wall.display,
      orderDate: wall.ymd,
      pickerName,
      pickerKey: pickerKey(pickerName),
      courierName,
      courierKey: pickerKey(courierName || pickerName),
    };

    if (description || productName) {
      ordersWithFeedback.add(resolvedOrderId);
      push({
        ...base,
        id: rowId([base.orderId, "fb", feedbackId || "x", productId || productName || "x"]),
        description: description || lowTag || cancelTag,
        productCount: productCount || (productName ? 1 : 0),
        productName,
        kind: "feedback",
      });
      continue;
    }

    if (lowStar) {
      extras.push({
        ...base,
        kind: "low_star",
        description: lowTag || "Düşük yıldız",
      });
      continue;
    }

    if (cancel) {
      extras.push({
        ...base,
        kind: "cancel",
        description: cancelTag || "İptal",
      });
      continue;
    }

    skipped.empty++;
  }

  // Düşük yıldız / iptal: sadece feedback'i olmayan siparişler; İngilizce boş etiketleri atla
  for (const extra of extras) {
    if (ordersWithFeedback.has(extra.orderId)) continue;
    if (isEnglishEmptyTag(extra.description)) {
      skipped.empty++;
      continue;
    }
    push({
      id: rowId([extra.orderId, extra.kind, extra.description || "1"]),
      orderId: extra.orderId,
      atDisplay: extra.atDisplay,
      orderDate: extra.orderDate,
      pickerName: extra.pickerName,
      pickerKey: extra.pickerKey,
      courierName: extra.courierName,
      courierKey: extra.courierKey,
      description: extra.description,
      productCount: 0,
      productName: "",
      kind: extra.kind,
    });
  }

  return { rows: out.filter(isMeaningfulProblematicRow), skipped, noRecords: false, format: "raw" };
}

export function problematicOrdersFromRows(
  header: unknown[],
  rows: unknown[][]
): ProblematicOrdersParseResult {
  const emptySkipped = { empty: 0, badDate: 0, missingPicker: 0 };
  if ([header, ...rows.slice(0, 2)].some((r) => r.some((c) => NO_RECORD_RE.test(cellText(c))))) {
    return { rows: [], skipped: emptySkipped, noRecords: true, format: "empty" };
  }

  const normalized = header.map(normHeader);
  const format = detectFormat(normalized);
  if (format === "simple") return parseSimple(normalized, rows);
  if (format === "raw") return parseRaw(normalized, rows);

  throw new DpsReportParseError(
    `"${PROBLEMATIC_ORDERS_SHEET}" sayfası tanınmayan biçimde. Başlıklar: ${normalized.filter(Boolean).join(", ")}`
  );
}

export async function parseProblematicOrdersSheet(
  content: ArrayBuffer | Uint8Array
): Promise<ProblematicOrdersParseResult> {
  const workbook = new ExcelJS.Workbook();
  try {
    const bytes = content instanceof Uint8Array ? content : new Uint8Array(content);
    await workbook.xlsx.load(bytes as unknown as ExcelJS.Buffer);
  } catch {
    throw new DpsReportParseError("Rapor dosyası okunamadı (geçerli bir Excel dosyası değil).");
  }

  const sheet = workbook.worksheets.find(
    (ws) =>
      ws.name.trim().toLocaleLowerCase("tr-TR") ===
      PROBLEMATIC_ORDERS_SHEET.toLocaleLowerCase("tr-TR")
  );
  if (!sheet) {
    throw new DpsReportParseError(
      `Raporda "${PROBLEMATIC_ORDERS_SHEET}" sayfası yok. Sayfalar: ${workbook.worksheets
        .map((ws) => ws.name)
        .join(", ")}`
    );
  }

  const rowValues = (r: number): unknown[] => {
    const values = sheet.getRow(r).values;
    return Array.isArray(values) ? values.slice(1) : [];
  };

  const header = rowValues(1);
  const rows: unknown[][] = [];
  for (let r = 2; r <= sheet.rowCount; r++) rows.push(rowValues(r));
  return problematicOrdersFromRows(header, rows);
}

/** Getir'in İngilizce düşük yıldız / boş etiketleri (ürün yok) */
const ENGLISH_EMPTY_TAG_RE =
  /^(missing item|spoiled item|wrong item|damaged(?:\s*\/\s*non[-\s]?working)? item|cancelled? order|canceled order)$/i;

export function isEnglishEmptyTag(description: string): boolean {
  return ENGLISH_EMPTY_TAG_RE.test(description.trim());
}

/** Ürünsüz İngilizce etiket satırlarını gösterme / kaydetme */
export function isMeaningfulProblematicRow(row: ProblematicOrderRow): boolean {
  if (isEnglishEmptyTag(row.description)) return false;
  if (row.productName.trim()) return true;
  if (row.kind === "feedback" && row.description.trim()) return true;
  return false;
}

/**
 * Aynı kuryenin tabloda birden fazla satırı varsa (test / yardımcı).
 */
export function multiProblemCourierKeys(rows: readonly { courierKey: string }[]): Set<string> {
  const counts = new Map<string, number>();
  for (const r of rows) {
    counts.set(r.courierKey, (counts.get(r.courierKey) ?? 0) + 1);
  }
  const multi = new Set<string>();
  for (const [key, n] of counts) {
    if (n > 1) multi.add(key);
  }
  return multi;
}

/** Önce gün (tarih), sonra kurye adı, sonra saat */
export function sortProblematicRows<T extends ProblematicOrderRow>(rows: T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      a.orderDate.localeCompare(b.orderDate) ||
      a.courierName.localeCompare(b.courierName, "tr") ||
      a.atDisplay.localeCompare(b.atDisplay) ||
      a.pickerName.localeCompare(b.pickerName, "tr") ||
      a.productName.localeCompare(b.productName, "tr") ||
      a.id.localeCompare(b.id)
  );
}

/** Aynı güne ait TARİH hücreleri — mor / yeşil / turuncu döngüsü */
const DATE_PALETTE = ["#E2D5F1", "#C6EFCE", "#FCE4D6", "#BDD7EE", "#FFF2CC", "#F8CBAD"];

/** Ardışık kurye blokları: kırmızı / beyaz / kırmızı / … */
const COURIER_BLOCK_RED = "#FF6666";

export function problematicDateColorMap(
  rows: readonly { orderDate: string }[]
): Map<string, string> {
  const days = [...new Set(rows.map((r) => r.orderDate).filter(Boolean))].sort();
  const map = new Map<string, string>();
  days.forEach((d, i) => map.set(d, DATE_PALETTE[i % DATE_PALETTE.length]!));
  return map;
}

/**
 * Sıralı satırlarda AD SOYAD değişince yeni blok.
 * 1., 3., 5. … blok kırmızı; çift bloklar beyaz (map’te yok).
 * Anahtar: satır id (aynı kurye farklı bloklarda farklı renk alabilir).
 */
export function problematicCourierColorMap(
  rows: readonly { id: string; courierKey: string }[]
): Map<string, string> {
  const map = new Map<string, string>();
  let groupIndex = -1;
  let prevKey = "";
  for (const r of rows) {
    if (r.courierKey !== prevKey) {
      groupIndex += 1;
      prevKey = r.courierKey;
    }
    if (groupIndex % 2 === 0) {
      map.set(r.id, COURIER_BLOCK_RED);
    }
  }
  return map;
}
