import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BOSTANLI_WAREHOUSE_ID,
  SOGUKKUYU_WAREHOUSE_ID,
  ULUPARK_WAREHOUSE_ID,
} from "./franchiseWarehouses";
import {
  cdiDailyDayYmd,
  cdiDailyRowsFromSheet,
  resolveCdiDepoName,
} from "./courierCdiDailyParse";

const HEADER = [
  "kurye adı",
  "kurye id",
  "depo adı",
  "date_l",
  "sipariş sayısı",
  "ortalama kurye süresi",
  "ortalama sipariş süresi",
  "hedef vs gerçekleşen süre farkı",
  "siparişi görme puanı",
  "el değiştirme puanı",
  "yolda puanı",
  "müşteriye ulaşma ve teslim puanı",
  "depoya dönüş puanı",
  "kurye disiplin puanı",
  "kurye harf notu",
  "is_new_courier_excluded",
  "kurye sıralaması (depo içi)",
];

test("resolveCdiDepoName: Getir depo adları", () => {
  assert.equal(resolveCdiDepoName("Soğukkuyu"), SOGUKKUYU_WAREHOUSE_ID);
  assert.equal(resolveCdiDepoName("BostanlıBüyük"), BOSTANLI_WAREHOUSE_ID);
  assert.equal(resolveCdiDepoName("Ulupark"), ULUPARK_WAREHOUSE_ID);
  assert.equal(resolveCdiDepoName("Bilinmeyen"), null);
});

test("cdiDailyDayYmd: İstanbul takvim günü", () => {
  // 18 Kasım 00:00 +03 → UTC 17 Kasım 21:00; İstanbul günü 18 olmalı
  assert.equal(cdiDailyDayYmd(new Date("2026-11-17T21:00:00.000Z")), "2026-11-18");
  assert.equal(cdiDailyDayYmd("2026-11-18 00:00:00"), "2026-11-18");
});

test("cdiDailyRowsFromSheet: 18 Kasım örnekleri depo sahibi tablosuyla uyumlu", () => {
  const result = cdiDailyRowsFromSheet(HEADER, [
    [
      "Tolga İlhan",
      "id1",
      "BostanlıBüyük",
      new Date("2026-11-17T21:00:00.000Z"),
      2,
      1,
      1,
      1,
      "%69.30",
      "%100.00",
      "%62.25",
      "%100.00",
      "%100.00",
      "%100.00",
      "A++",
      false,
      1,
    ],
    [
      "Noyan Hakki Berkman",
      "id2",
      "BostanlıBüyük",
      new Date("2026-11-17T21:00:00.000Z"),
      38,
      1,
      1,
      1,
      "%99.08",
      "%100.00",
      "%9.43",
      "%100.00",
      "%94.21",
      "%99.96",
      "A++",
      false,
      2,
    ],
    [
      "Emirkan Taşkiran",
      "id3",
      "Soğukkuyu",
      new Date("2026-11-17T21:00:00.000Z"),
      3,
      1,
      1,
      1,
      "%99.86",
      "%100.00",
      "%0.00",
      "%100.00",
      "%81.06",
      "%84.60",
      "C",
      false,
      35,
    ],
    [
      "Ali Can Gürbulak",
      "id4",
      "BostanlıBüyük",
      new Date("2026-11-17T21:00:00.000Z"),
      19,
      1,
      1,
      1,
      "%67.44",
      "%3.08",
      "%65.24",
      "%100.00",
      "%57.63",
      "%58.31",
      "F",
      false,
      41,
    ],
  ]);

  assert.equal(result.noRecords, false);
  assert.equal(result.rows.length, 4);

  const tolga = result.rows.find((r) => r.courierName === "Tolga İlhan")!;
  assert.equal(tolga.day, "2026-11-18");
  assert.equal(tolga.warehouseId, BOSTANLI_WAREHOUSE_ID);
  assert.equal(tolga.orderCount, 2);
  assert.equal(tolga.disciplineScore, 1);
  assert.equal(tolga.grade, "A++");

  const noyan = result.rows.find((r) => r.courierName.startsWith("Noyan"))!;
  assert.ok(Math.abs(noyan.disciplineScore - 0.9996) < 1e-6);
  assert.equal(noyan.orderCount, 38);

  const emirkan = result.rows.find((r) => r.courierName.startsWith("Emirkan"))!;
  assert.equal(emirkan.warehouseId, SOGUKKUYU_WAREHOUSE_ID);
  assert.equal(emirkan.roadScore, 0);
  assert.ok(Math.abs(emirkan.disciplineScore - 0.846) < 1e-6);
  assert.equal(emirkan.grade, "C");

  const ali = result.rows.find((r) => r.courierName.startsWith("Ali Can"))!;
  assert.ok(Math.abs((ali.handScore ?? 0) - 0.0308) < 1e-6);
  assert.ok(Math.abs(ali.disciplineScore - 0.5831) < 1e-6);
  assert.equal(ali.grade, "F");
});
