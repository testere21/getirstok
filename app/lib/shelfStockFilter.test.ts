import assert from "node:assert/strict";
import test from "node:test";
import {
  chunkBarcodes,
  matchesShelfStockFilter,
  uniqueBarcodes,
} from "./shelfStockFilter";

test("tümü her stoğu geçer", () => {
  assert.equal(matchesShelfStockFilter(0, { kind: "all" }), true);
  assert.equal(matchesShelfStockFilter(null, { kind: "all" }), true);
  assert.equal(matchesShelfStockFilter(undefined, { kind: "all" }), true);
});

test("stok 0 yalnızca tam 0'ı alır", () => {
  assert.equal(matchesShelfStockFilter(0, { kind: "eq", value: 0 }), true);
  assert.equal(matchesShelfStockFilter(1, { kind: "eq", value: 0 }), false);
  assert.equal(matchesShelfStockFilter(null, { kind: "eq", value: 0 }), false);
});

test("üst sınır stoğu dahil eder, bilinmeyeni gizler", () => {
  assert.equal(matchesShelfStockFilter(5, { kind: "lte", value: 5 }), true);
  assert.equal(matchesShelfStockFilter(0, { kind: "lte", value: 5 }), true);
  assert.equal(matchesShelfStockFilter(6, { kind: "lte", value: 5 }), false);
  assert.equal(matchesShelfStockFilter(undefined, { kind: "lte", value: 5 }), false);
});

test("barkodlar tekleşir ve 50'lik dilimlere ayrılır", () => {
  assert.deepEqual(uniqueBarcodes([" a ", "a", "b"]), ["a", "b"]);
  const many = Array.from({ length: 51 }, (_, i) => String(i));
  const chunks = chunkBarcodes(many, 50);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].length, 50);
  assert.equal(chunks[1].length, 1);
});
