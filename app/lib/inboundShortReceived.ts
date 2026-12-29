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
};

export function parseExtraInboundCheck(value: unknown): ExtraInboundCheck | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const rec = value as Record<string, unknown>;
  const month = typeof rec.month === "string" ? rec.month.trim() : "";
  const kind = rec.kind;
  const checkedAt =
    typeof rec.checkedAt === "string" ? rec.checkedAt : "";
  if (!/^\d{4}-\d{2}$/.test(month)) return null;
  if (kind !== "short" && kind !== "over" && kind !== "ok") return null;
  return { month, kind, checkedAt };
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
