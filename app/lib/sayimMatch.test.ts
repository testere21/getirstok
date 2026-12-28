import assert from "node:assert/strict";
import { test } from "node:test";
import {
  matchSayimItems,
  summarizeSayimResult,
  type SayimMatchOptions,
  type SayimStockInput,
} from "./sayimMatch";

type Fixture = { category: string; price: number };

/** Barkod -> kategori + fiyat sözlüğünden `categoryOf` / `priceOf` üretir. */
function optionsFrom(
  table: Record<string, Fixture>,
  lossLimitTry?: number
): SayimMatchOptions {
  return {
    categoryOf: (barcode) => table[barcode]?.category ?? null,
    priceOf: (barcode) => table[barcode]?.price ?? null,
    lossLimitTry,
  };
}

function item(
  id: string,
  name: string,
  barcode: string,
  quantity: number
): SayimStockInput {
  return { id, name, barcode, quantity };
}

test("tutar bazlı tam kapanma: 3×100 fazla vs 2×150 eksik → net 0", () => {
  const table = {
    x: { category: "Peynir", price: 100 },
    y: { category: "Peynir", price: 150 },
  };
  const result = matchSayimItems(
    [item("m1", "Y peyniri", "y", 2)],
    [item("e1", "X peyniri", "x", 3)],
    optionsFrom(table)
  );

  assert.equal(result.groups.length, 1);
  const group = result.groups[0];
  assert.equal(group.missingTotal, 300);
  assert.equal(group.extraTotal, 300);
  assert.equal(group.net, 0);
  assert.equal(group.exceedsLimit, false);
  assert.equal(result.unmatchedMissing.length, 0);
  assert.equal(result.unmatchedExtra.length, 0);
});

test("en yakın toplam tutar kazanır, birim fiyat farkı değil", () => {
  const table = {
    a: { category: "Peynir", price: 150 },
    z: { category: "Peynir", price: 100 },
    y: { category: "Peynir", price: 140 },
  };
  const result = matchSayimItems(
    [item("m1", "A", "a", 2)],
    [item("e1", "Z", "z", 3), item("e2", "Y", "y", 2)],
    optionsFrom(table)
  );

  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].extras[0].id, "e1");
  assert.equal(result.groups[0].net, 0);
  assert.deepEqual(
    result.unmatchedExtra.map((e) => e.id),
    ["e2"]
  );
});

test("tek aday varsa fark büyük olsa da eşleşir", () => {
  const table = {
    a: { category: "Peynir", price: 150 },
    z: { category: "Peynir", price: 400 },
  };
  const result = matchSayimItems(
    [item("m1", "A", "a", 1)],
    [item("e1", "Z", "z", 1)],
    optionsFrom(table)
  );

  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].extras[0].id, "e1");
  assert.equal(result.groups[0].net, 250);
});

test("çakışma: aynı fazlayı iki eksik isterse zararı az olan alır; yutma |net| büyütmez", () => {
  const table = {
    a: { category: "Peynir", price: 110 },
    b: { category: "Peynir", price: 160 },
    z: { category: "Peynir", price: 100 },
  };
  const result = matchSayimItems(
    [item("m1", "A", "a", 1), item("m2", "B", "b", 1)],
    [item("e1", "Z", "z", 1)],
    optionsFrom(table, 1000)
  );

  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].missings[0].id, "m1");
  assert.equal(result.groups[0].net, -10);
  assert.deepEqual(
    result.unmatchedMissing.map((m) => m.id),
    ["m2"]
  );
});

test("farklı kategoriler asla eşleşmez", () => {
  const table = {
    a: { category: "Peynir", price: 100 },
    z: { category: "İçecek", price: 100 },
  };
  const result = matchSayimItems(
    [item("m1", "A", "a", 1)],
    [item("e1", "Z", "z", 1)],
    optionsFrom(table)
  );

  assert.equal(result.groups.length, 0);
  assert.equal(result.unmatchedMissing.length, 1);
  assert.equal(result.unmatchedExtra.length, 1);
});

test("zarar sınırı: fazla adet farkı büyütüyorsa grupta tutulmaz", () => {
  const table = {
    kucuk: { category: "Peynir", price: 200 },
    buyuk: { category: "Peynir", price: 209 },
  };
  const result = matchSayimItems(
    [item("m1", "Sütaş 110 g", "buyuk", 5)],
    [item("e1", "Sütaş 100 g", "kucuk", 1)],
    optionsFrom(table, 50)
  );

  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].extras[0].quantity, 1);
  assert.equal(result.groups[0].missings[0].quantity, 1);
  assert.equal(result.groups[0].net, -9);
  assert.equal(result.groups[0].exceedsLimit, false);
  assert.equal(result.unmatchedMissing[0].quantity, 4);
});

test("kâr tarafında sınır yok", () => {
  const table = {
    a: { category: "Peynir", price: 100 },
    z: { category: "Peynir", price: 900 },
  };
  const result = matchSayimItems(
    [item("m1", "A", "a", 1)],
    [item("e1", "Z", "z", 1)],
    optionsFrom(table, 50)
  );

  assert.equal(result.groups[0].net, 800);
  assert.equal(result.groups[0].exceedsLimit, false);
});

test("kategorisi veya fiyatı olmayan kayıt eşleşmeye girmez, sebebiyle raporlanır", () => {
  const table = {
    a: { category: "Peynir", price: 100 },
    kategorisiz: { category: "", price: 100 },
  };
  const result = matchSayimItems(
    [
      item("m1", "Kategorisiz ürün", "kategorisiz", 1),
      item("m2", "Katalogda yok", "bilinmeyen", 1),
      item("m3", "Sıfır adet", "a", 0),
    ],
    [item("e1", "A", "a", 1)],
    optionsFrom(table)
  );

  assert.equal(result.groups.length, 0);
  assert.deepEqual(
    result.skipped.map((s) => [s.id, s.reason]),
    [
      ["m1", "no_category"],
      ["m2", "no_category"],
      ["m3", "no_quantity"],
    ]
  );
});

test("fiyatı olmayan ürün no_price ile atlanır", () => {
  const options: SayimMatchOptions = {
    categoryOf: () => "Peynir",
    priceOf: () => null,
  };
  const result = matchSayimItems(
    [item("m1", "Fiyatsız", "x", 1)],
    [],
    options
  );

  assert.equal(result.groups.length, 0);
  assert.deepEqual(
    result.skipped.map((s) => s.reason),
    ["no_price"]
  );
});

test("boş girdi sorun çıkarmaz", () => {
  const result = matchSayimItems([], [], optionsFrom({}));
  assert.deepEqual(result.groups, []);
  assert.deepEqual(result.skipped, []);
  assert.equal(summarizeSayimResult(result).netTotal, 0);
});

test("aynı kategoride çok kayıt: en küçük farklardan başlayarak eşleşir", () => {
  const table = {
    m100: { category: "Peynir", price: 100 },
    m200: { category: "Peynir", price: 200 },
    e105: { category: "Peynir", price: 105 },
    e195: { category: "Peynir", price: 195 },
  };
  const result = matchSayimItems(
    [item("m1", "Eksik 100", "m100", 1), item("m2", "Eksik 200", "m200", 1)],
    [item("e1", "Fazla 105", "e105", 1), item("e2", "Fazla 195", "e195", 1)],
    optionsFrom(table)
  );

  // +5 ve -5 zıt işaretli → tek N-N grup, net 0
  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].extras.length, 2);
  assert.equal(result.groups[0].missings.length, 2);
  assert.equal(result.groups[0].net, 0);

  const summary = summarizeSayimResult(result);
  assert.equal(summary.pairCount, 1);
  assert.equal(summary.netTotal, 0);
});

test("ondalıklı fiyatlarda kuruş kayması olmaz", () => {
  const table = {
    a: { category: "Yoğurt", price: 101.99 },
    z: { category: "Yoğurt", price: 111.5 },
  };
  const result = matchSayimItems(
    [item("m1", "Activia", "a", 3)],
    [item("e1", "Sütaş", "z", 3)],
    optionsFrom(table, 1000)
  );

  assert.equal(result.groups[0].missingTotal, 305.97);
  assert.equal(result.groups[0].extraTotal, 334.5);
  assert.equal(result.groups[0].net, 28.53);
});

test("1 fazla 300 + 2 eksik 200+100 → tek grup, net 0", () => {
  const table = {
    e: { category: "Peynir", price: 300 },
    m200: { category: "Peynir", price: 200 },
    m100: { category: "Peynir", price: 100 },
  };
  const result = matchSayimItems(
    [item("m1", "Eksik 200", "m200", 1), item("m2", "Eksik 100", "m100", 1)],
    [item("e1", "Fazla 300", "e", 1)],
    optionsFrom(table)
  );

  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].extras.length, 1);
  assert.equal(result.groups[0].missings.length, 2);
  assert.equal(result.groups[0].net, 0);
  assert.equal(result.unmatchedMissing.length, 0);
  assert.equal(result.unmatchedExtra.length, 0);
});

test("2 fazla + 1 eksik (ters yön) → tek grup, net 0", () => {
  const table = {
    e200: { category: "Peynir", price: 200 },
    e100: { category: "Peynir", price: 100 },
    m: { category: "Peynir", price: 300 },
  };
  const result = matchSayimItems(
    [item("m1", "Eksik 300", "m", 1)],
    [item("e1", "Fazla 200", "e200", 1), item("e2", "Fazla 100", "e100", 1)],
    optionsFrom(table)
  );

  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].extras.length, 2);
  assert.equal(result.groups[0].missings.length, 1);
  assert.equal(result.groups[0].net, 0);
});

test("zıt işaretli iki 1-1 → birleşik N-N", () => {
  const table = {
    m90: { category: "Peynir", price: 90 },
    m50: { category: "Peynir", price: 50 },
    e100: { category: "Peynir", price: 100 },
    e40: { category: "Peynir", price: 40 },
  };
  const result = matchSayimItems(
    [item("m1", "Eksik 90", "m90", 1), item("m2", "Eksik 50", "m50", 1)],
    [item("e1", "Fazla 100", "e100", 1), item("e2", "Fazla 40", "e40", 1)],
    optionsFrom(table)
  );

  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].extras.length, 2);
  assert.equal(result.groups[0].missings.length, 2);
  assert.equal(result.groups[0].net, 0);
});

test("zarar sınırı içindeki aynı kategori grupları tek N-N kartta toplanır", () => {
  const table = {
    m100: { category: "Peynir", price: 100 },
    m200: { category: "Peynir", price: 200 },
    e110: { category: "Peynir", price: 110 },
    e220: { category: "Peynir", price: 220 },
  };
  const result = matchSayimItems(
    [item("m1", "Eksik 100", "m100", 1), item("m2", "Eksik 200", "m200", 1)],
    [item("e1", "Fazla 110", "e110", 1), item("e2", "Fazla 220", "e220", 1)],
    optionsFrom(table)
  );

  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].extras.length, 2);
  assert.equal(result.groups[0].missings.length, 2);
  assert.equal(result.groups[0].net, 30);
  assert.equal(result.groups[0].exceedsLimit, false);
});

test("net 0 olan iki deodorant çifti tek grup olur", () => {
  const table = {
    e1: { category: "Deodorant", price: 284.99 },
    m1: { category: "Deodorant", price: 284.99 },
    e2: { category: "Deodorant", price: 289.99 },
    m2: { category: "Deodorant", price: 289.99 },
  };
  const result = matchSayimItems(
    [item("m1", "Emotion Love", "m1", 2), item("m2", "Old Spice missing", "m2", 1)],
    [item("e1", "Emotion Joy", "e1", 2), item("e2", "Old Spice extra", "e2", 1)],
    optionsFrom(table)
  );

  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].extras.length, 2);
  assert.equal(result.groups[0].missings.length, 2);
  assert.equal(result.groups[0].net, 0);
});

test("zarar sınırını aşan grup, sınır içindeki çifte katılmaz", () => {
  const table = {
    a: { category: "Peynir", price: 100 },
    b: { category: "Peynir", price: 105 },
    c: { category: "Peynir", price: 200 },
    d: { category: "Peynir", price: 900 },
  };
  const result = matchSayimItems(
    [item("m1", "Küçük eksik", "a", 1), item("m2", "Büyük eksik", "d", 1)],
    [item("e1", "Küçük fazla", "b", 1), item("e2", "Orta fazla", "c", 1)],
    optionsFrom(table, 50)
  );

  const within = result.groups.filter((g) => !g.exceedsLimit);
  const exceeding = result.groups.filter((g) => g.exceedsLimit);
  assert.equal(within.length, 1);
  assert.equal(within[0].net, 5);
  assert.equal(exceeding.length, 1);
  assert.ok(exceeding[0].net < -50);
});

test("Avşar örneği: farkı büyüten 1 fazla adet grupta kalmaz", () => {
  const table = {
    avsar: { category: "Maden Suyu", price: 103.5 },
    beypazari: { category: "Maden Suyu", price: 79.99 },
    avoya: { category: "Maden Suyu", price: 95.5 },
    kizilay: { category: "Maden Suyu", price: 123.99 },
  };
  const result = matchSayimItems(
    [
      item("m1", "Avoya Sade Maden Suyu (6 x 200 ml)", "avoya", 3),
      item("m2", "Kızılay +C", "kizilay", 2),
    ],
    [
      item("e1", "Avşar Mango & Ananas (6 x 200 ml)", "avsar", 4),
      item("e2", "Beypazarı Doğal Maden Suyu (6 x 200 ml)", "beypazari", 3),
    ],
    optionsFrom(table)
  );

  assert.equal(result.groups.length, 1);
  const g = result.groups[0];
  const avsar = g.extras.find((e) => e.id === "e1");
  assert.equal(avsar?.quantity, 3);
  assert.equal(avsar?.sourceQuantity, 4);
  assert.equal(g.extras.find((e) => e.id === "e2")?.quantity, 3);
  assert.equal(g.missings.length, 2);
  assert.equal(g.net, 15.99);
  assert.equal(result.unmatchedExtra.length, 1);
  assert.equal(result.unmatchedExtra[0].id, "e1");
  assert.equal(result.unmatchedExtra[0].quantity, 1);
});
