import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isMeaningfulProblematicRow,
  multiProblemCourierKeys,
  problematicCourierColorMap,
  problematicOrdersFromRows,
  sortProblematicRows,
} from "./problematicOrdersParse";

function wall(iso: string): Date {
  // Excel gibi: UTC alanları İstanbul duvar saati
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/);
  assert.ok(m);
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
}

const RAW_HEADER = [
  "sipariş id",
  "sipariş tarihi",
  "feedback tarihi",
  "toplayıcı adı",
  "kurye adı",
  "feedback id",
  "feedback type",
  "feedback açıklama",
  "feedback product",
  "feedback Ürün sayısı",
  "Şikayet item name",
  "düşük yıldız siparişi",
  "düşük yıldız tag title",
  "düşük yıldız star rating",
  "İptal sipariş",
  "İptal sipariş tag title",
];

describe("problematicOrdersFromRows raw", () => {
  it("feedback satırlarını okur; Missing/Spoiled item boş satırlarını atlar", () => {
    const oid = "6b11b1bdf3e5303f328f3111";
    const rows = [
      [
        oid,
        wall("2026-12-04T17:44:40"),
        wall("2026-12-04T19:22:12"),
        "Emre Yılmaz",
        "Cemil Oğurlu",
        "6b12e8b3cf08c581ce74059a",
        5,
        "Eksik ürün",
        "6304b87e6c7c1a0eea79e01e",
        2,
        "Erikli Doğal Kaynak Suyu",
        0,
        "Missing item",
        1,
        0,
        null,
      ],
      [
        oid,
        wall("2026-12-04T17:44:40"),
        null,
        "Emre Yılmaz",
        "Cemil Oğurlu",
        null,
        null,
        null,
        null,
        0,
        null,
        1,
        "Missing item",
        1,
        0,
        null,
      ],
      [
        "6b141f3bbc92cb02ab171154",
        wall("2026-12-05T17:27:13"),
        null,
        "Göktuğ Güven",
        "Murat Çerkezoglu",
        null,
        null,
        null,
        null,
        0,
        null,
        1,
        "Spoiled item",
        1,
        0,
        null,
      ],
      [
        "aaaaaaaaaaaaaaaaaaaaaaaa",
        wall("2026-12-05T19:00:20"),
        wall("2026-12-05T19:10:00"),
        "Hüseyin Sarikaya",
        "Tunahan Ateş",
        "bbbbbbbbbbbbbbbbbbbbbbbb",
        5,
        "Depo tarafından gönderilen yanlış ürün",
        "cccccccccccccccccccccccc",
        1,
        "Erikli Su",
        0,
        null,
        null,
        0,
        null,
      ],
      [
        "dddddddddddddddddddddddd",
        wall("2026-12-05T20:00:00"),
        wall("2026-12-05T20:10:00"),
        "Hüseyin Sarikaya",
        "Tunahan Ateş",
        "eeeeeeeeeeeeeeeeeeeeeeee",
        5,
        "Eksik ürün",
        "ffffffffffffffffffffffff",
        1,
        "Felix Mama",
        0,
        null,
        null,
        0,
        null,
      ],
    ];

    const parsed = problematicOrdersFromRows(RAW_HEADER, rows);
    assert.equal(parsed.format, "raw");
    assert.equal(parsed.rows.length, 3);
    assert.ok(parsed.rows.every((r) => !/missing item|spoiled item/i.test(r.description)));

    const sorted = sortProblematicRows(parsed.rows);
    assert.equal(sorted[0].courierName, "Cemil Oğurlu");
    assert.equal(sorted[1].courierName, "Tunahan Ateş");
    assert.equal(sorted[2].courierName, "Tunahan Ateş");

    const multi = multiProblemCourierKeys(parsed.rows);
    assert.equal(multi.has(sorted[1].courierKey), true);
    assert.equal(multi.has(sorted[0].courierKey), false);

    // Cemil (blok 0) kırmızı, Tunahan (blok 1) beyaz
    const colors = problematicCourierColorMap(sorted);
    assert.equal(colors.has(sorted[0].id), true);
    assert.equal(colors.has(sorted[1].id), false);
    assert.equal(colors.has(sorted[2].id), false);
  });
});

describe("problematicOrdersFromRows simple", () => {
  it("TARİH/TOPLAYICI biçimini okur", () => {
    const header = ["TARİH", "TOPLAYICI", "AD SOYAD", "AÇIKLAMA", "ÜRÜN SAYISI", "ÜRÜN ADI"];
    const rows = [
      [null, "Baran Özgün", "Tunahan Ateş", null, 0, null],
      [wall("2026-11-18T19:53:33"), "Göktuğ Güven", "Ahmet Akbulut", "Eksik ürün", 1, "Su"],
      [wall("2026-11-18T20:00:00"), "Emre", "Ali", "Missing item", 0, ""],
    ];
    const parsed = problematicOrdersFromRows(header, rows);
    assert.equal(parsed.format, "simple");
    assert.equal(parsed.rows.length, 1);
    assert.equal(parsed.rows[0].pickerName, "Göktuğ Güven");
    assert.equal(parsed.rows[0].courierName, "Ahmet Akbulut");
    assert.equal(parsed.rows[0].atDisplay, "2026-11-18 19:53:33");
    assert.equal(isMeaningfulProblematicRow(parsed.rows[0]), true);
  });
});
