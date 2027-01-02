/** Transfer teslimatında sipariş adedi vs alınan sayısı. */

export type InboundGoodCounts = {
  productId: string;
  orderedCount: number | null;
  receivedCount: number | null;
};

export type InboundCountKind = "short" | "over" | "ok" | "unknown";

export function classifyInboundCounts(
  orderedCount: number | null,
  receivedCount: number | null
): InboundCountKind {
  if (orderedCount == null || receivedCount == null) return "unknown";
  if (!Number.isFinite(orderedCount) || !Number.isFinite(receivedCount)) {
    return "unknown";
  }
  if (receivedCount < orderedCount) return "short";
  if (receivedCount > orderedCount) return "over";
  return "ok";
}

export function isShortReceivedCounts(
  orderedCount: number | null,
  receivedCount: number | null
): boolean {
  return classifyInboundCounts(orderedCount, receivedCount) === "short";
}

export function isOverReceivedCounts(
  orderedCount: number | null,
  receivedCount: number | null
): boolean {
  return classifyInboundCounts(orderedCount, receivedCount) === "over";
}

export function classifyWantedGoods(
  goods: readonly InboundGoodCounts[],
  wantedProductIds: ReadonlySet<string>
): { shortIds: string[]; overIds: string[]; seenIds: string[] } {
  const shortIds = new Set<string>();
  const overIds = new Set<string>();
  const seenIds = new Set<string>();
  for (const g of goods) {
    if (!wantedProductIds.has(g.productId)) continue;
    seenIds.add(g.productId);
    const kind = classifyInboundCounts(g.orderedCount, g.receivedCount);
    if (kind === "short") shortIds.add(g.productId);
    else if (kind === "over") overIds.add(g.productId);
  }
  return {
    shortIds: [...shortIds],
    overIds: [...overIds],
    seenIds: [...seenIds],
  };
}

export function shortProductIdsFromGoods(
  goods: readonly InboundGoodCounts[],
  wantedProductIds: ReadonlySet<string>
): string[] {
  return classifyWantedGoods(goods, wantedProductIds).shortIds;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function istanbulYmd(ref: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Istanbul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(ref);
}

export const INBOUND_SHORT_LOOKBACK_MONTHS = 2;

const MONTHS_TR = [
  "Ocak",
  "Şubat",
  "Mart",
  "Nisan",
  "Mayıs",
  "Haziran",
  "Temmuz",
  "Ağustos",
  "Eylül",
  "Ekim",
  "Kasım",
  "Aralık",
] as const;

/** İstanbul takviminde içinde bulunulan ayın createdAt aralığı. */
export function istanbulMonthCreatedAtRange(ref: Date = new Date()): {
  month: string;
  startDate: string;
  endDate: string;
} {
  const ymd = istanbulYmd(ref);
  const year = Number(ymd.slice(0, 4));
  const month = Number(ymd.slice(5, 7));
  const startDate = `${year}-${pad2(month)}-01T00:00:00.000+03:00`;
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextStart = new Date(
    `${nextYear}-${pad2(nextMonth)}-01T00:00:00.000+03:00`
  );
  const end = new Date(nextStart.getTime() - 1);
  const endYmd = istanbulYmd(end);
  const endDate = `${endYmd}T23:59:59.999+03:00`;
  return { month: `${year}-${pad2(month)}`, startDate, endDate };
}

function shiftYearMonth(
  year: number,
  month: number,
  delta: number
): { year: number; month: number } {
  const idx = year * 12 + (month - 1) + delta;
  const nextYear = Math.floor(idx / 12);
  const nextMonth = (idx % 12) + 1;
  return { year: nextYear, month: nextMonth };
}

/** İstanbul’da içinde bulunulan ay + önceki aylar (varsayılan son 2 ay). */
export function istanbulLookbackMonthsCreatedAtRange(
  monthCount: number = INBOUND_SHORT_LOOKBACK_MONTHS,
  ref: Date = new Date()
): {
  month: string;
  rangeKey: string;
  startDate: string;
  endDate: string;
} {
  const count = Math.max(1, Math.floor(monthCount));
  const current = istanbulMonthCreatedAtRange(ref);
  const year = Number(current.month.slice(0, 4));
  const month = Number(current.month.slice(5, 7));
  const start = shiftYearMonth(year, month, -(count - 1));
  const startDate = `${start.year}-${pad2(start.month)}-01T00:00:00.000+03:00`;
  return {
    month: current.month,
    rangeKey: `${start.year}-${pad2(start.month)}/${current.month}`,
    startDate,
    endDate: current.endDate,
  };
}

export function formatIstanbulYmdLong(ymd: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) return null;
  const monthName = MONTHS_TR[Number(match[2]) - 1];
  if (!monthName) return null;
  return `${Number(match[3])} ${monthName} ${match[1]}`;
}

export function formatInboundRangeLabel(rangeKey: string): string {
  const parts = rangeKey.split("/");
  const formatMonth = (value: string) => {
    const match = /^(\d{4})-(\d{2})$/.exec(value);
    if (!match) return value;
    const name = MONTHS_TR[Number(match[2]) - 1];
    return name ? `${name} ${match[1]}` : value;
  };
  if (parts.length === 2 && parts[0] !== parts[1]) {
    return `${formatMonth(parts[0])} – ${formatMonth(parts[1])}`;
  }
  return formatMonth(parts[0] || rangeKey);
}

export function istanbulCalendarDaysAgo(ymd: string, ref: Date = new Date()): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const today = istanbulYmd(ref);
  const a = Date.parse(`${ymd}T12:00:00.000+03:00`);
  const b = Date.parse(`${today}T12:00:00.000+03:00`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/** Örn. "12 gün önce (21 Aralık 2026) eksik alındı" */
export function formatShortReceivedAgoLabel(
  ymd: string,
  ref: Date = new Date()
): string | null {
  const long = formatIstanbulYmdLong(ymd);
  const days = istanbulCalendarDaysAgo(ymd, ref);
  if (!long || days == null) return null;
  const when = days === 0 ? "bugün" : `${days} gün önce`;
  return `${when} (${long}) eksik alındı`;
}

export function createdAtToIstanbulYmd(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) {
    const raw = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return istanbulYmd(new Date(parsed));
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const rec = value as Record<string, unknown>;
    for (const key of ["date", "iso", "startDate", "$date"]) {
      const nested = createdAtToIstanbulYmd(rec[key]);
      if (nested) return nested;
    }
  }
  return null;
}

export function latestShortHitYmd(
  hits: readonly { kind?: string; ymd?: string | null }[]
): string | null {
  const dates = hits
    .filter((h) => h.kind === "short" && typeof h.ymd === "string")
    .map((h) => h.ymd as string)
    .filter((ymd) => /^\d{4}-\d{2}-\d{2}$/.test(ymd))
    .sort();
  return dates.at(-1) ?? null;
}

export function barcodesForProductIds(
  barcodeToProductId: ReadonlyMap<string, string>,
  productIds: ReadonlySet<string>
): string[] {
  const out: string[] = [];
  for (const [barcode, productId] of barcodeToProductId) {
    if (productIds.has(productId)) out.push(barcode);
  }
  return out;
}

export function barcodesForShortProductIds(
  barcodeToProductId: ReadonlyMap<string, string>,
  shortProductIds: ReadonlySet<string>
): string[] {
  return barcodesForProductIds(barcodeToProductId, shortProductIds);
}

export type ExtraInboundCheckKind = "short" | "over" | "ok";

export type ExtraInboundCheck = {
  month: string;
  kind: ExtraInboundCheckKind;
  checkedAt: string;
  /** En son eksik alımın İstanbul günü (YYYY-MM-DD) */
  shortYmd?: string;
};

export function parseExtraInboundCheck(value: unknown): ExtraInboundCheck | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const rec = value as Record<string, unknown>;
  const month = typeof rec.month === "string" ? rec.month.trim() : "";
  const kind = rec.kind;
  const checkedAt =
    typeof rec.checkedAt === "string" ? rec.checkedAt : "";
  if (!/^\d{4}-\d{2}(?:\/\d{4}-\d{2})?$/.test(month)) return null;
  if (kind !== "short" && kind !== "over" && kind !== "ok") return null;
  const shortYmd =
    typeof rec.shortYmd === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rec.shortYmd)
      ? rec.shortYmd
      : undefined;
  return { month, kind, checkedAt, ...(shortYmd ? { shortYmd } : {}) };
}

export function extraInboundCheckForMonth(
  value: unknown,
  month: string
): ExtraInboundCheck | null {
  const parsed = parseExtraInboundCheck(value);
  if (!parsed || parsed.month !== month) return null;
  return parsed;
}

export const INBOUND_LOOKUP_MIN_BARCODE_LENGTH = 6;
export const INBOUND_LOOKUP_MAX_BARCODES = 30;

export type InboundLookupStatus =
  | "short"
  | "over"
  | "ok"
  | "none"
  | "unresolved"
  | "unchecked";

/** Yapıştırılan metinden benzersiz barkodlar. */
export function parseInboundLookupBarcodes(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\s,;]+/)) {
    const barcode = part.trim();
    if (barcode.length < INBOUND_LOOKUP_MIN_BARCODE_LENGTH) continue;
    if (seen.has(barcode)) continue;
    seen.add(barcode);
    out.push(barcode);
  }
  return out;
}

/** Teslimat satırlarından barkod sorgu sonucu. Eksik alım öncelikli. */
export function inboundLookupStatusFromHits(
  hits: readonly { kind: InboundCountKind }[],
  options?: { unresolved?: boolean; unchecked?: boolean }
): InboundLookupStatus {
  if (options?.unresolved) return "unresolved";
  if (hits.some((h) => h.kind === "short")) return "short";
  if (hits.some((h) => h.kind === "over")) return "over";
  if (hits.some((h) => h.kind === "ok")) return "ok";
  if (hits.length > 0 || options?.unchecked) return "unchecked";
  return "none";
}
