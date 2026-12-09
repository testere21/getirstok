import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BOSTANLI_WAREHOUSE_ID,
  SOGUKKUYU_WAREHOUSE_ID,
  ULUPARK_WAREHOUSE_ID,
} from "./franchiseWarehouses";
import {
  buildCourierAlertMessage,
  countActiveCouriersByWarehouse,
  evaluateCourierShortage,
  findLongStatusCouriers,
  parseCourierPlanByWarehouse,
} from "./courierShortageMonitor";

describe("courierShortageMonitor", () => {
  it("planlanan kurye sayılarını araç tiplerinden toplar", () => {
    const map = parseCourierPlanByWarehouse({
      warehouse: [
        {
          warehouseId: BOSTANLI_WAREHOUSE_ID,
          courierPlanByCourierType: { moto: 7, car: 5, eBike: 2 },
        },
        {
          warehouseId: SOGUKKUYU_WAREHOUSE_ID,
          courierPlanByCourierType: { moto: 4 },
        },
      ],
    });
    assert.equal(map.get(BOSTANLI_WAREHOUSE_ID), 14);
    assert.equal(map.get(SOGUKKUYU_WAREHOUSE_ID), 4);
  });

  it("aktif kuryeleri depo ve durumlara göre sayar", () => {
    const map = countActiveCouriersByWarehouse({
      couriers: [
        { _id: "1", warehouse: BOSTANLI_WAREHOUSE_ID, status: 100 },
        { _id: "2", warehouse: BOSTANLI_WAREHOUSE_ID, status: 200 },
        { _id: "3", warehouse: BOSTANLI_WAREHOUSE_ID, status: 700 },
        { _id: "4", warehouse: BOSTANLI_WAREHOUSE_ID, status: 900 },
        { _id: "5", warehouse: SOGUKKUYU_WAREHOUSE_ID, status: 100 },
        { _id: "6", warehouse: SOGUKKUYU_WAREHOUSE_ID, status: 800 },
      ],
    });
    assert.deepEqual(map.get(BOSTANLI_WAREHOUSE_ID), {
      total: 4,
      available: 1,
      onOrder: 1,
      returning: 1,
      busy: 1,
    });
    assert.deepEqual(map.get(SOGUKKUYU_WAREHOUSE_ID), {
      total: 2,
      available: 1,
      onOrder: 1,
      returning: 0,
      busy: 0,
    });
  });

  it("sistemdeki kurye planlanandan azsa eksik olarak işaretler", () => {
    const planned = new Map<string, number>([
      [BOSTANLI_WAREHOUSE_ID, 14],
      [SOGUKKUYU_WAREHOUSE_ID, 4],
    ]);
    const active = countActiveCouriersByWarehouse({
      couriers: [
        { _id: "1", warehouse: SOGUKKUYU_WAREHOUSE_ID, status: 100 },
        { _id: "2", warehouse: SOGUKKUYU_WAREHOUSE_ID, status: 700 },
        ...Array.from({ length: 15 }, (_, i) => ({
          _id: `b${i}`,
          warehouse: BOSTANLI_WAREHOUSE_ID,
          status: 700,
        })),
      ],
    });

    const { shortages } = evaluateCourierShortage(planned, active);
    assert.equal(shortages.length, 1);
    assert.equal(shortages[0].warehouseId, SOGUKKUYU_WAREHOUSE_ID);
    assert.equal(shortages[0].planned, 4);
    assert.equal(shortages[0].active, 2);
    assert.equal(shortages[0].shortage, 2);

    const msg = buildCourierAlertMessage(shortages, [], "2026-12-09T13:45:00.000Z");
    assert.match(msg, /EKSİK KURYE UYARISI/);
    assert.match(msg, /Soğukkuyu/);
    assert.match(msg, /-2/);
  });

  it("20 dakikadan fazla dönüşte veya molada olan kuryeleri yakalar", () => {
    const nowMs = Date.parse("2026-12-09T14:00:00.000Z");
    const alerts = findLongStatusCouriers(
      {
        couriers: [
          {
            _id: "c1",
            name: "Serdar Çetin",
            warehouse: SOGUKKUYU_WAREHOUSE_ID,
            status: 900,
            statusLastChangedAt: "2026-12-09T13:35:00.000Z", // 25 dk
          },
          {
            _id: "c2",
            name: "Ali Yılmaz",
            warehouse: BOSTANLI_WAREHOUSE_ID,
            status: 200,
            lastBusyOption: { tr: "Mola" },
            statusLastChangedAt: "2026-12-09T13:30:00.000Z", // 30 dk
          },
          {
            _id: "c2-excluded",
            name: "Muharrem Özmen",
            warehouse: BOSTANLI_WAREHOUSE_ID,
            status: 200,
            lastBusyOption: { tr: "Mola" },
            statusLastChangedAt: "2026-12-09T08:00:00.000Z", // hariç tutulan kurye
          },
          {
            _id: "c3",
            name: "Kısa Dönüş",
            warehouse: SOGUKKUYU_WAREHOUSE_ID,
            status: 900,
            statusLastChangedAt: "2026-12-09T13:45:00.000Z", // 15 dk -> eşik altı
          },
          {
            _id: "c4",
            name: "Ulupark Kuryesi",
            warehouse: ULUPARK_WAREHOUSE_ID,
            status: 900,
            statusLastChangedAt: "2026-12-09T13:00:00.000Z", // kapsam dışı depo
          },
        ],
      },
      nowMs
    );

    assert.equal(alerts.length, 2);
    assert.equal(alerts[0].courierName, "Ali Yılmaz");
    assert.equal(alerts[0].kind, "busy");
    assert.equal(alerts[0].reason, "Mola");
    assert.equal(alerts[0].minutes, 30);

    assert.equal(alerts[1].courierName, "Serdar Çetin");
    assert.equal(alerts[1].kind, "returning");
    assert.equal(alerts[1].minutes, 25);

    const msg = buildCourierAlertMessage([], alerts, "2026-12-09T14:00:00.000Z");
    assert.match(msg, /UZUN SÜRELİ DURUM UYARISI/);
    assert.match(msg, /Ali Yılmaz/);
    assert.match(msg, /30 dk/);
    assert.match(msg, /Serdar Çetin/);
    assert.match(msg, /Dönüşte/);
    assert.doesNotMatch(msg, /Muharrem Özmen/);
  });
});
