/** Sayımda kaydedilen fiyat bu süre dolunca yeniden çekilir. */
export const CATALOG_PRICE_REFRESH_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

export function extractPriceFromStocksRow(row: unknown): number | null {
  if (!row || typeof row !== "object") return null;
  const rec = row as Record<string, unknown>;

  const tryNum = (value: unknown): number | null => {
    if (typeof value !== "number" || Number.isNaN(value) || value < 0) {
      return null;
    }
    if (value > 1_000_000) return null;
    if (value > 2_000 && value % 1 === 0) {
      const asLira = value / 100;
      return asLira < 0.01 ? null : asLira;
    }
    return value;
  };

  const directKeys = [
    "price",
    "sellingPrice",
    "salePrice",
    "finalPrice",
    "gross",
    "grossPrice",
    "franchisePrice",
    "retailPrice",
    "getirPrice",
    "unitPrice",
    "storePrice",
    "listPrice",
  ];
  for (const key of directKeys) {
    const n = tryNum(rec[key]);
    if (n != null) return n;
  }

  const pi = rec.packagingInfo;
  if (pi && typeof pi === "object") {
    for (const pack of Object.values(pi as Record<string, unknown>)) {
      if (!pack || typeof pack !== "object") continue;
      const packRec = pack as Record<string, unknown>;
      for (const key of directKeys) {
        const n = tryNum(packRec[key]);
        if (n != null) return n;
      }
    }
  }

  return null;
}

export function shouldRefreshCatalogPrice(options: {
  price?: number | null;
  priceUpdatedAt?: string | null;
  newestStockCreatedAt?: string | null;
  now?: number;
}): boolean {
  const now = options.now ?? Date.now();
  if (typeof options.price !== "number" || !Number.isFinite(options.price)) {
    return true;
  }
  const updated = options.priceUpdatedAt
    ? Date.parse(options.priceUpdatedAt)
    : NaN;
  if (!Number.isFinite(updated)) return true;
  if (now - updated >= CATALOG_PRICE_REFRESH_AFTER_MS) return true;
  const added = options.newestStockCreatedAt
    ? Date.parse(options.newestStockCreatedAt)
    : NaN;
  if (Number.isFinite(added) && added > updated) return true;
  return false;
}
