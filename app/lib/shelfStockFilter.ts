/** `/api/getir-stock` POST sınırı ile aynı */
export const SHELF_STOCK_BATCH_MAX = 50;

export type ShelfStockFilter =
  | { kind: "all" }
  | { kind: "eq"; value: number }
  | { kind: "lte"; value: number };

export function isShelfStockFilterActive(
  filter: ShelfStockFilter
): filter is Exclude<ShelfStockFilter, { kind: "all" }> {
  return filter.kind !== "all";
}

/** Raf stoğu bilinmiyorsa aktif filtrede gizlenir. */
export function matchesShelfStockFilter(
  stock: number | null | undefined,
  filter: ShelfStockFilter
): boolean {
  if (filter.kind === "all") return true;
  if (typeof stock !== "number" || !Number.isFinite(stock)) return false;
  if (filter.kind === "eq") return stock === filter.value;
  return stock <= filter.value;
}

export function uniqueBarcodes(barcodes: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of barcodes) {
    const barcode = raw.trim();
    if (!barcode || seen.has(barcode)) continue;
    seen.add(barcode);
    out.push(barcode);
  }
  return out;
}

export function chunkBarcodes(
  barcodes: readonly string[],
  size: number = SHELF_STOCK_BATCH_MAX
): string[][] {
  const unique = uniqueBarcodes(barcodes);
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += size) {
    chunks.push(unique.slice(i, i + size));
  }
  return chunks;
}
