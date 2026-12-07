import assert from "node:assert/strict";
import { test } from "node:test";
import ExcelJS from "exceljs";
import { courierGradeFromDiscipline } from "./courierCdiMerge";
import { CDI_SHEET, cdiOrdersFromRows, parseCdiSheet } from "./courierCdiParse";

const HEADER = [
  "sipariş id",
  "date_l",
  "kurye adı",
  "kurye süresi",
  "sipariş süresi",
  "hedef vs gerçekleşen süre farkı",
  "siparişi görme puanı",
  "el değiştirme puanı",
  "yolda puanı",
  "müşteriye ulaşma ve teslim puanı",
  "depoya dönüş puanı",
  "hedef süre",
  "kurye disiplin puanı",
  "dps puanı",
  "kurye harf notu",
  "is_new_courier_excluded",
];

const ID_A = "6afdae106fb64d4f0a91441b";
const ID_B = "6afd40c96fb64d4f0a90517a";

test("courierGradeFromDiscipline eşikleri", () => {
  assert.equal(courierGradeFromDiscipline(0.95), "A++");
  assert.equal(courierGradeFromDiscipline(0.91), "A+");
  assert.equal(courierGradeFromDiscipline(0.85), "A");
  assert.equal(courierGradeFromDiscipline(0.82), "C");
  assert.equal(courierGradeFromDiscipline(0.79), "E");
  assert.equal(courierGradeFromDiscipline(0.789), "F");
});

test("cdiOrdersFromRows: skor ve gün okur", () => {
  const result = cdiOrdersFromRows(HEADER, [
    [
      ID_A,
      new Date(Date.UTC(2026, 11, 5)),
      "Tunahan Ateş",
      1.27,
      1.27,
      3.9,
      1,
      1,
      null,
      1,
      0.5,
      5.16,
      0.9886,
      100,
      "A++",
      false,
    ],
    [
      ID_B,
      "2026-12-04",
      "Halil İbrahim Karakuş",
      8,
      8,
      -2,
      0.5,
      0.24,
      0,
      1,
      null,
      5,
      0.7441,
      0,
      "F",
      true,
    ],
  ]);
  assert.equal(result.orders.length, 2);
  assert.equal(result.orders[0].orderDate, "2026-12-05");
  assert.equal(result.orders[0].courierName, "Tunahan Ateş");
  assert.equal(result.orders[0].returnScore, 0.5);
  assert.equal(result.orders[0].disciplineScore, 0.9886);
  assert.equal(result.orders[1].orderDate, "2026-12-04");
  assert.equal(result.orders[1].excluded, true);
  assert.equal(result.orders[1].roadScore, 0);
});

test("parseCdiSheet: workbook CDI sayfası", async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(CDI_SHEET);
  ws.addRow(HEADER);
  ws.addRow([
    ID_A,
    new Date(Date.UTC(2026, 11, 5)),
    "Tolga İlhan",
    10,
    10,
    1,
    0.7,
    1,
    0.6,
    1,
    1,
    8,
    1,
    100,
    "A++",
    0,
  ]);
  const buffer = await wb.xlsx.writeBuffer();
  const parsed = await parseCdiSheet(buffer as ArrayBuffer);
  assert.equal(parsed.orders.length, 1);
  assert.equal(parsed.orders[0].courierName, "Tolga İlhan");
  assert.equal(parsed.orders[0].seeScore, 0.7);
});
