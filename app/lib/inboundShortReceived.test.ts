import assert from "node:assert/strict";
import test from "node:test";
import {
  barcodesForShortProductIds,
  classifyInboundCounts,
  classifyWantedGoods,
  extraInboundCheckForMonth,
  inboundLookupStatusFromHits,
  istanbulMonthCreatedAtRange,
  isOverReceivedCounts,
  isShortReceivedCounts,
  parseExtraInboundCheck,
  parseInboundLookupBarcodes,
  shortProductIdsFromGoods,
} from "./inboundShortReceived";

test("alınan < sipariş eksik sayılır", () => {
  assert.equal(isShortReceivedCounts(80, 79), true);
  assert.equal(isShortReceivedCounts(80, 80), false);
  assert.equal(isShortReceivedCounts(80, 81), false);
  assert.equal(isShortReceivedCounts(0, 1), false);
  assert.equal(isShortReceivedCounts(null, 10), false);
  assert.equal(isShortReceivedCounts(10, null), false);
});

test("alınan > sipariş fazla alınmış sayılır", () => {
  assert.equal(isOverReceivedCounts(80, 81), true);
  assert.equal(isOverReceivedCounts(0, 1), true);
  assert.equal(isOverReceivedCounts(80, 80), false);
  assert.equal(isOverReceivedCounts(80, 79), false);
  assert.equal(classifyInboundCounts(10, null), "unknown");
});

test("yalnızca istenen ürün id'leri kısa teslimden çıkar", () => {
  const wanted = new Set(["aaa", "bbb"]);
  const ids = shortProductIdsFromGoods(
    [
      { productId: "aaa", orderedCount: 10, receivedCount: 8 },
      { productId: "bbb", orderedCount: 5, receivedCount: 5 },
      { productId: "ccc", orderedCount: 3, receivedCount: 1 },
    ],
    wanted
  );
  assert.deepEqual(ids, ["aaa"]);
});

test("istenen ürünlerde eksik ve fazla ayrılır", () => {
  const classified = classifyWantedGoods(
    [
      { productId: "aaa", orderedCount: 10, receivedCount: 8 },
      { productId: "bbb", orderedCount: 5, receivedCount: 7 },
      { productId: "ccc", orderedCount: 3, receivedCount: 3 },
    ],
    new Set(["aaa", "bbb", "ccc"])
  );
  assert.deepEqual(classified.shortIds, ["aaa"]);
  assert.deepEqual(classified.overIds, ["bbb"]);
  assert.deepEqual(classified.seenIds.sort(), ["aaa", "bbb", "ccc"]);
});

test("Aralık 2026 ay aralığı İstanbul gün sınırları", () => {
  const range = istanbulMonthCreatedAtRange(
    new Date("2026-12-29T00:31:00.000Z")
  );
  assert.equal(range.month, "2026-12");
  assert.equal(range.startDate, "2026-12-01T00:00:00.000+03:00");
  assert.equal(range.endDate, "2026-12-31T23:59:59.999+03:00");
});

test("kısa ürün id'si ilgili barkodlara döner", () => {
  const map = new Map([
    ["111", "pid-a"],
    ["222", "pid-b"],
    ["111-alt", "pid-a"],
  ]);
  const barcodes = barcodesForShortProductIds(map, new Set(["pid-a"]));
  assert.deepEqual(barcodes.sort(), ["111", "111-alt"]);
});

test("kayıtlı sevkiyat kontrolü yalnızca aynı ay için geçerli", () => {
  const check = parseExtraInboundCheck({
    month: "2026-12",
    kind: "short",
    checkedAt: "2026-12-29T00:00:00.000Z",
  });
  assert.equal(check?.kind, "short");
  assert.equal(extraInboundCheckForMonth(check, "2026-12")?.kind, "short");
  assert.equal(extraInboundCheckForMonth(check, "2026-11"), null);
  assert.equal(parseExtraInboundCheck({ month: "2026-12", kind: "bad" }), null);
});

test("barkod yapıştırması boşluk ve virgülle ayrılır", () => {
  assert.deepEqual(
    parseInboundLookupBarcodes("8691316520119, 8690767160189\n8691316520119"),
    ["8691316520119", "8690767160189"]
  );
  assert.deepEqual(parseInboundLookupBarcodes("12345 54023550"), ["54023550"]);
});

test("sorgu sonucu eksik alımı önce gösterir", () => {
  assert.equal(inboundLookupStatusFromHits([], { unresolved: true }), "unresolved");
  assert.equal(inboundLookupStatusFromHits([], { unchecked: true }), "unchecked");
  assert.equal(inboundLookupStatusFromHits([]), "none");
  assert.equal(
    inboundLookupStatusFromHits([
      { kind: "ok" },
      { kind: "short" },
      { kind: "over" },
    ]),
    "short"
  );
  assert.equal(
    inboundLookupStatusFromHits([{ kind: "ok" }, { kind: "over" }]),
    "over"
  );
  assert.equal(inboundLookupStatusFromHits([{ kind: "ok" }]), "ok");
});
