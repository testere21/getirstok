import assert from "node:assert/strict";
import test from "node:test";
import {
  CATALOG_PRICE_REFRESH_AFTER_MS,
  extractPriceFromStocksRow,
  shouldRefreshCatalogPrice,
} from "./catalogPrice";

test("stok satırından TL fiyatı okur", () => {
  assert.equal(extractPriceFromStocksRow({ salePrice: 120.5 }), 120.5);
  assert.equal(extractPriceFromStocksRow({ price: 4500 }), 45);
  assert.equal(extractPriceFromStocksRow({}), null);
});

test("fiyat yoksa veya hiç çekilmediyse yenilenir", () => {
  assert.equal(shouldRefreshCatalogPrice({}), true);
  assert.equal(shouldRefreshCatalogPrice({ price: 100 }), true);
});

test("taze fiyat bir hafta içinde tekrar çekilmez", () => {
  const now = Date.parse("2026-12-29T01:00:00.000Z");
  assert.equal(
    shouldRefreshCatalogPrice({
      price: 100,
      priceUpdatedAt: "2026-12-28T01:00:00.000Z",
      now,
    }),
    false
  );
  assert.equal(
    shouldRefreshCatalogPrice({
      price: 100,
      priceUpdatedAt: new Date(now - CATALOG_PRICE_REFRESH_AFTER_MS - 1).toISOString(),
      now,
    }),
    true
  );
});

test("fiyattan sonra eklenen eksik/fazla kaydı yenilemeyi açar", () => {
  assert.equal(
    shouldRefreshCatalogPrice({
      price: 100,
      priceUpdatedAt: "2026-12-20T00:00:00.000Z",
      newestStockCreatedAt: "2026-12-28T00:00:00.000Z",
      now: Date.parse("2026-12-29T00:00:00.000Z"),
    }),
    true
  );
});
