import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BOSTANLI_WAREHOUSE_ID,
  SOGUKKUYU_WAREHOUSE_ID,
  ULUPARK_WAREHOUSE_ID,
} from "./franchiseWarehouses";
import {
  buildCourierAlertMessage,
  buildDailySummaryMessage,
  buildHourlyStatusMessage,
  buildMorningLoginMessage,
  BUSY_LONG_THRESHOLD_MINUTES,
  classifyBusyReason,
  countActiveCouriersByWarehouse,
  countActiveCouriersDetailed,
  evaluateCourierShortage,
  findLoginLogoutAlerts,
  findMolaEnterAlerts,
  fleetVehicleTypeToKind,
  findLongStatusCouriers,
  listLoggedInCouriers,
  MOLA_LONG_THRESHOLD_MINUTES,
  parseCourierPlanByType,
  parseCourierPlanByWarehouse,
  RETURNING_THRESHOLD_MINUTES,
} from "./courierShortageMonitor";

describe("courierShortageMonitor", () => {
  it("fleetVehicleType eşlemesi: 200 motor, 400 araç, 500 e-bisiklet", () => {
    assert.equal(fleetVehicleTypeToKind(200), "moto");
    assert.equal(fleetVehicleTypeToKind(400), "car");
    assert.equal(fleetVehicleTypeToKind(500), "eBike");
    assert.equal(fleetVehicleTypeToKind(999), null);
  });

  it("haftalık courierPlan startDateL ile o saatin planını bulur", () => {
    const json = {
      courierPlan: [
        {
          warehouseId: BOSTANLI_WAREHOUSE_ID,
          startDateL: "2026-12-12T11:00:00.000Z",
          courierPlanByCourierType: { moto: 7, car: 5, eBike: 2 },
        },
        {
          warehouseId: BOSTANLI_WAREHOUSE_ID,
          startDateL: "2026-12-12T12:00:00.000Z",
          courierPlanByCourierType: { moto: 10, car: 5, eBike: 2 },
        },
      ],
    };
    // 12:30 Istanbul = 09:30 UTC
    const at12 = Date.parse("2026-12-12T09:30:00.000Z");
    const byType = parseCourierPlanByType(json, at12);
    assert.deepEqual(byType.get(BOSTANLI_WAREHOUSE_ID), { moto: 10, car: 5, eBike: 2 });
  });

  it("planlanan kurye sayılarını araç tiplerinden toplar", () => {
    const byType = parseCourierPlanByType({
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
    assert.deepEqual(byType.get(BOSTANLI_WAREHOUSE_ID), { moto: 7, car: 5, eBike: 2 });
    assert.deepEqual(byType.get(SOGUKKUYU_WAREHOUSE_ID), { moto: 4, car: 0, eBike: 0 });

    const totals = parseCourierPlanByWarehouse({
      warehouse: [
        {
          warehouseId: BOSTANLI_WAREHOUSE_ID,
          courierPlanByCourierType: { moto: 7, car: 5, eBike: 2 },
        },
      ],
    });
    assert.equal(totals.get(BOSTANLI_WAREHOUSE_ID), 14);
  });

  it("aktif kuryeleri depo, durum ve araç tipine göre sayar", () => {
    const detailed = countActiveCouriersDetailed({
      couriers: [
        { _id: "1", warehouse: BOSTANLI_WAREHOUSE_ID, status: 100, fleetVehicleType: 200 },
        { _id: "2", warehouse: BOSTANLI_WAREHOUSE_ID, status: 200, fleetVehicleType: 400 },
        { _id: "3", warehouse: BOSTANLI_WAREHOUSE_ID, status: 700, fleetVehicleType: 500 },
        { _id: "4", warehouse: BOSTANLI_WAREHOUSE_ID, status: 900, fleetVehicleType: 200 },
        { _id: "5", warehouse: SOGUKKUYU_WAREHOUSE_ID, status: 100, fleetVehicleType: 200 },
        { _id: "6", warehouse: SOGUKKUYU_WAREHOUSE_ID, status: 800, fleetVehicleType: 200 },
      ],
    });
    assert.deepEqual(detailed.get(BOSTANLI_WAREHOUSE_ID)?.breakdown, {
      total: 4,
      available: 1,
      onOrder: 1,
      returning: 1,
      busy: 1,
    });
    assert.deepEqual(detailed.get(BOSTANLI_WAREHOUSE_ID)?.byType, {
      moto: 2,
      car: 1,
      eBike: 1,
      unknown: 0,
    });

    const map = countActiveCouriersByWarehouse({
      couriers: [
        { _id: "1", warehouse: BOSTANLI_WAREHOUSE_ID, status: 100 },
        { _id: "5", warehouse: SOGUKKUYU_WAREHOUSE_ID, status: 100 },
      ],
    });
    assert.equal(map.get(BOSTANLI_WAREHOUSE_ID)?.total, 1);
  });

  it("toplam yeterli olsa bile tip eksikliğini yakalar", () => {
    const planned = parseCourierPlanByType({
      warehouse: [
        {
          warehouseId: BOSTANLI_WAREHOUSE_ID,
          courierPlanByCourierType: { moto: 7, car: 5, eBike: 2 },
        },
      ],
    });
    const couriers = [
      ...Array.from({ length: 6 }, (_, i) => ({
        _id: `m${i}`,
        warehouse: BOSTANLI_WAREHOUSE_ID,
        status: 700,
        fleetVehicleType: 200,
      })),
      ...Array.from({ length: 3 }, (_, i) => ({
        _id: `e${i}`,
        warehouse: BOSTANLI_WAREHOUSE_ID,
        status: 700,
        fleetVehicleType: 500,
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        _id: `c${i}`,
        warehouse: BOSTANLI_WAREHOUSE_ID,
        status: 700,
        fleetVehicleType: 400,
      })),
    ];
    const active = countActiveCouriersDetailed({ couriers });
    const { shortages } = evaluateCourierShortage(planned, active);
    assert.equal(shortages.length, 1);
    assert.equal(shortages[0].shortage, 0);
    assert.equal(shortages[0].typeShortages.length, 1);
    assert.equal(shortages[0].typeShortages[0].kind, "moto");
    assert.equal(shortages[0].typeShortages[0].shortage, 1);

    const msg = buildCourierAlertMessage(shortages, [], "2026-12-12T11:00:00.000Z");
    assert.match(msg, /EKSİK KURYE UYARISI/);
    assert.match(msg, /Motor/);
    assert.match(msg, /eksik/);
  });

  it("sistemdeki kurye planlanandan azsa eksik olarak işaretler", () => {
    const planned = parseCourierPlanByType({
      warehouse: [
        { warehouseId: BOSTANLI_WAREHOUSE_ID, courierPlanByCourierType: { moto: 14 } },
        { warehouseId: SOGUKKUYU_WAREHOUSE_ID, courierPlanByCourierType: { moto: 4 } },
      ],
    });
    const active = countActiveCouriersDetailed({
      couriers: [
        { _id: "1", warehouse: SOGUKKUYU_WAREHOUSE_ID, status: 100, fleetVehicleType: 200 },
        { _id: "2", warehouse: SOGUKKUYU_WAREHOUSE_ID, status: 700, fleetVehicleType: 200 },
        ...Array.from({ length: 15 }, (_, i) => ({
          _id: `b${i}`,
          warehouse: BOSTANLI_WAREHOUSE_ID,
          status: 700,
          fleetVehicleType: 200,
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

  it("mola / meşgul sebep ayrımı", () => {
    assert.equal(classifyBusyReason("Yemek Molası"), "mola");
    assert.equal(classifyBusyReason("Araç Arızası"), "busy");
    assert.equal(classifyBusyReason(null), "busy");
  });

  it(`dönüş >${RETURNING_THRESHOLD_MINUTES}, mola ≥${MOLA_LONG_THRESHOLD_MINUTES}, meşgul >${BUSY_LONG_THRESHOLD_MINUTES} dk`, () => {
    const nowMs = Date.parse("2026-12-09T14:00:00.000Z");
    const alerts = findLongStatusCouriers(
      {
        couriers: [
          {
            _id: "c1",
            name: "Serdar Çetin",
            warehouse: SOGUKKUYU_WAREHOUSE_ID,
            status: 900,
            statusLastChangedAt: "2026-12-09T13:35:00.000Z", // 25 dk dönüş
          },
          {
            _id: "c2",
            name: "Ali Yılmaz",
            warehouse: BOSTANLI_WAREHOUSE_ID,
            status: 200,
            lastBusyOption: { tr: "Yemek Molası" },
            statusLastChangedAt: "2026-12-09T13:40:00.000Z", // 20 dk mola
          },
          {
            _id: "c2b",
            name: "Kısa Mola",
            warehouse: BOSTANLI_WAREHOUSE_ID,
            status: 200,
            lastBusyOption: { tr: "Yemek Molası" },
            statusLastChangedAt: "2026-12-09T13:41:00.000Z", // 19 dk — henüz yok
          },
          {
            _id: "c6",
            name: "Araç Bozuk",
            warehouse: ULUPARK_WAREHOUSE_ID,
            status: 200,
            lastBusyOption: { tr: "Araç Arızası" },
            statusLastChangedAt: "2026-12-09T13:57:00.000Z", // 3 dk meşgul
          },
          {
            _id: "c6b",
            name: "Kısa Meşgul",
            warehouse: ULUPARK_WAREHOUSE_ID,
            status: 200,
            lastBusyOption: { tr: "Araç Arızası" },
            statusLastChangedAt: "2026-12-09T13:58:30.000Z", // 1.5 dk — yok
          },
          {
            _id: "c3",
            name: "Kısa Dönüş",
            warehouse: SOGUKKUYU_WAREHOUSE_ID,
            status: 900,
            statusLastChangedAt: "2026-12-09T13:45:00.000Z", // 15 dk — yok
          },
          {
            _id: "c4",
            name: "Ulupark Kuryesi",
            warehouse: ULUPARK_WAREHOUSE_ID,
            status: 900,
            statusLastChangedAt: "2026-12-09T13:00:00.000Z", // 60 dk
          },
        ],
      },
      nowMs
    );

    assert.equal(alerts.length, 4);
    assert.equal(alerts.find((a) => a.courierName === "Ali Yılmaz")?.kind, "mola");
    assert.equal(alerts.find((a) => a.courierName === "Araç Bozuk")?.kind, "busy");
    assert.ok(alerts.some((a) => a.kind === "returning" && a.courierName === "Ulupark Kuryesi"));

    const msg = buildCourierAlertMessage([], alerts, "2026-12-09T14:00:00.000Z");
    assert.match(msg, /DÖNÜŞTE UZUN SÜRE/);
    assert.match(msg, /MOLADA UZUN SÜRE/);
    assert.match(msg, /MEŞGULDE UZUN SÜRE/);
    assert.doesNotMatch(msg, /Kısa Mola/);
    assert.doesNotMatch(msg, /Kısa Meşgul/);
  });

  it("sisteme yeni giriş ve çıkışı yakalar", () => {
    const prev = {
      old1: {
        status: 100,
        statusLastChangedAt: "2026-12-09T10:00:00.000Z",
        warehouseId: BOSTANLI_WAREHOUSE_ID,
        name: "Çıkan Kurye",
      },
      stay1: {
        status: 700,
        statusLastChangedAt: "2026-12-09T10:00:00.000Z",
        warehouseId: SOGUKKUYU_WAREHOUSE_ID,
        name: "Kalan Kurye",
      },
    };
    const alerts = findLoginLogoutAlerts(
      {
        couriers: [
          {
            _id: "stay1",
            name: "Kalan Kurye",
            warehouse: SOGUKKUYU_WAREHOUSE_ID,
            status: 700,
            statusLastChangedAt: "2026-12-09T10:00:00.000Z",
          },
          {
            _id: "new1",
            name: "Yeni Kurye",
            warehouse: ULUPARK_WAREHOUSE_ID,
            status: 100,
            statusLastChangedAt: "2026-12-09T11:00:00.000Z",
          },
        ],
      },
      prev
    );
    assert.equal(alerts.length, 2);
    assert.equal(alerts.find((a) => a.kind === "login")?.courierName, "Yeni Kurye");
    assert.equal(alerts.find((a) => a.kind === "logout")?.courierName, "Çıkan Kurye");

    assert.deepEqual(findLoginLogoutAlerts({ couriers: [{ _id: "x" }] }, {}), []);

    const msg = buildCourierAlertMessage([], [], "2026-12-09T14:00:00.000Z", [], alerts);
    assert.match(msg, /sisteme girdi/);
    assert.match(msg, /Yeni Kurye/);
    assert.match(msg, /sistemden çıktı/);
    assert.match(msg, /Çıkan Kurye/);
  });

  it("molaya yeni geçen kuryeyi anında yakalar", () => {
    const json = {
      couriers: [
        {
          _id: "m1",
          name: "Ali Yılmaz",
          warehouse: BOSTANLI_WAREHOUSE_ID,
          status: 200,
          lastBusyOption: { tr: "Yemek Molası" },
          statusLastChangedAt: "2026-12-09T13:59:50.000Z",
        },
        {
          _id: "m2",
          name: "Muharrem Özmen",
          warehouse: BOSTANLI_WAREHOUSE_ID,
          status: 200,
          lastBusyOption: { tr: "Mola" },
          statusLastChangedAt: "2026-12-09T13:00:00.000Z",
        },
        {
          _id: "m3",
          name: "Zaten Molada",
          warehouse: SOGUKKUYU_WAREHOUSE_ID,
          status: 200,
          statusLastChangedAt: "2026-12-09T12:00:00.000Z",
        },
      ],
    };

    const prev = {
      m3: {
        status: 200,
        statusLastChangedAt: "2026-12-09T12:00:00.000Z",
        warehouseId: SOGUKKUYU_WAREHOUSE_ID,
        name: "Zaten Molada",
      },
      m1: {
        status: 100,
        statusLastChangedAt: "2026-12-09T13:00:00.000Z",
        warehouseId: BOSTANLI_WAREHOUSE_ID,
        name: "Ali Yılmaz",
      },
    };

    const alerts = findMolaEnterAlerts(json, prev);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].courierName, "Ali Yılmaz");
    assert.equal(alerts[0].reason, "Yemek Molası");

    const msg = buildCourierAlertMessage([], [], "2026-12-09T14:00:00.000Z", alerts);
    assert.match(msg, /Molaya geçti/);
    assert.match(msg, /Yemek Molası/);
    assert.doesNotMatch(msg, /Muharrem/);
  });

  it("08:00 giriş listesi mesajını üretir", () => {
    const list = listLoggedInCouriers({
      couriers: [
        {
          _id: "1",
          name: "Ayşe",
          warehouse: BOSTANLI_WAREHOUSE_ID,
          status: 100,
        },
        {
          _id: "2",
          name: "Ali",
          warehouse: SOGUKKUYU_WAREHOUSE_ID,
          status: 200,
          lastBusyOption: { tr: "Yemek Molası" },
        },
      ],
    });
    assert.equal(list.length, 2);
    const msg = buildMorningLoginMessage(list, "2026-12-09T05:00:00.000Z");
    assert.match(msg, /GÜN BAŞI GİRİŞ LİSTESİ/);
    assert.match(msg, /Ayşe/);
    assert.match(msg, /Müsait/);
    assert.match(msg, /Mola/);
  });

  it("saatlik ve günlük özet mesajlarını üretir", () => {
    const planned = parseCourierPlanByType({
      warehouse: [
        { warehouseId: BOSTANLI_WAREHOUSE_ID, courierPlanByCourierType: { moto: 10 } },
        { warehouseId: SOGUKKUYU_WAREHOUSE_ID, courierPlanByCourierType: { moto: 4 } },
        { warehouseId: ULUPARK_WAREHOUSE_ID, courierPlanByCourierType: { moto: 5 } },
      ],
    });
    const active = countActiveCouriersDetailed({
      couriers: [
        ...Array.from({ length: 10 }, (_, i) => ({
          _id: `b${i}`,
          warehouse: BOSTANLI_WAREHOUSE_ID,
          status: 100,
          fleetVehicleType: 200,
        })),
        ...Array.from({ length: 3 }, (_, i) => ({
          _id: `s${i}`,
          warehouse: SOGUKKUYU_WAREHOUSE_ID,
          status: 100,
          fleetVehicleType: 200,
        })),
        ...Array.from({ length: 5 }, (_, i) => ({
          _id: `u${i}`,
          warehouse: ULUPARK_WAREHOUSE_ID,
          status: 100,
          fleetVehicleType: 200,
        })),
      ],
    });
    const { warehouses } = evaluateCourierShortage(planned, active);
    const hourly = buildHourlyStatusMessage(warehouses, "2026-12-09T14:00:00.000Z");
    assert.match(hourly, /SAATLİK KURYE DURUMU/);
    assert.match(hourly, /Bostanlı|Soğukkuyu|Ulupark/);

    const daily = buildDailySummaryMessage("2026-12-09", {
      [BOSTANLI_WAREHOUSE_ID]: 0,
      [SOGUKKUYU_WAREHOUSE_ID]: 45 * 60_000,
      [ULUPARK_WAREHOUSE_ID]: 90 * 60_000,
    });
    assert.match(daily, /GÜNLÜK KURYE ÖZETİ/);
    assert.match(daily, /eksiksiz kapandı/);
    assert.match(daily, /45 dk/);
    assert.match(daily, /1 sa 30 dk/);
  });
});
