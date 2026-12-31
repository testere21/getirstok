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
  buildMorningLoginMessage,
  classifyBusyReason,
  countActiveCouriersByWarehouse,
  countActiveCouriersDetailed,
  evaluateCourierShortage,
  findLoginLogoutAlerts,
  findMolaEnterAlerts,
  fleetVehicleTypeToKind,
  findLongStatusCouriers,
  isCourierMonitorQuietHours,
  listLoggedInCouriers,
  MOLA_LONG_THRESHOLD_MINUTES,
  parseCourierPlanByType,
  parseCourierPlanByWarehouse,
} from "./courierShortageMonitor";

describe("courierShortageMonitor", () => {
  it("sessiz saat: 01:00–07:30 İstanbul", () => {
    // 2026-12-12 01:15 Istanbul = 2026-12-11 22:15 UTC
    assert.equal(isCourierMonitorQuietHours(new Date("2026-12-11T22:15:00.000Z")), true);
    // 07:29 Istanbul
    assert.equal(isCourierMonitorQuietHours(new Date("2026-12-12T04:29:00.000Z")), true);
    // 07:30 Istanbul — çalışır
    assert.equal(isCourierMonitorQuietHours(new Date("2026-12-12T04:30:00.000Z")), false);
    // 00:59 Istanbul — çalışır
    assert.equal(isCourierMonitorQuietHours(new Date("2026-12-11T21:59:00.000Z")), false);
    // 12:00 Istanbul
    assert.equal(isCourierMonitorQuietHours(new Date("2026-12-12T09:00:00.000Z")), false);
  });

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
    assert.match(msg, /@muhammedozmen35/);
    assert.match(msg, /@muharrem_GBBOSTANLI/);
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
    assert.match(msg, /@muhammedozmen35/);
    assert.match(msg, /@muharrem_GBBOSTANLI/);
    assert.match(msg, /EKSİK KURYE UYARISI/);
    assert.match(msg, /Soğukkuyu/);
    assert.match(msg, /-2/);
  });

  it("mola / meşgul sebep ayrımı", () => {
    assert.equal(classifyBusyReason("Yemek Molası"), "mola");
    assert.equal(classifyBusyReason("Araç Arızası"), "busy");
    assert.equal(classifyBusyReason(null), "busy");
  });

  it(`yalnız mola >${MOLA_LONG_THRESHOLD_MINUTES} dk`, () => {
    const nowMs = Date.parse("2026-12-09T14:00:00.000Z");
    const alerts = findLongStatusCouriers(
      {
        couriers: [
          {
            _id: "c1",
            name: "Serdar Çetin",
            warehouse: SOGUKKUYU_WAREHOUSE_ID,
            status: 900,
            statusLastChangedAt: "2026-12-09T13:30:00.000Z", // 30 dk dönüş — yok
          },
          {
            _id: "c2",
            name: "Ali Yılmaz",
            warehouse: BOSTANLI_WAREHOUSE_ID,
            status: 200,
            lastBusyOption: { tr: "Yemek Molası" },
            statusLastChangedAt: "2026-12-09T13:34:00.000Z", // 26 dk mola
          },
          {
            _id: "c2b",
            name: "Kısa Mola",
            warehouse: BOSTANLI_WAREHOUSE_ID,
            status: 200,
            lastBusyOption: { tr: "Yemek Molası" },
            statusLastChangedAt: "2026-12-09T13:35:00.000Z", // 25 dk — henüz yok
          },
          {
            _id: "c6",
            name: "Araç Bozuk",
            warehouse: ULUPARK_WAREHOUSE_ID,
            status: 200,
            lastBusyOption: { tr: "Araç Arızası" },
            statusLastChangedAt: "2026-12-09T13:30:00.000Z", // 30 dk meşgul — yok
          },
        ],
      },
      nowMs
    );

    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].courierName, "Ali Yılmaz");
    assert.equal(alerts[0].kind, "mola");

    const msg = buildCourierAlertMessage([], alerts, "2026-12-09T14:00:00.000Z");
    assert.doesNotMatch(msg, /MOLADA UZUN SÜRE/);
    assert.doesNotMatch(msg, /@muhammedozmen35/);
    assert.doesNotMatch(msg, /@muharrem_GBBOSTANLI/);
    assert.doesNotMatch(msg, /DÖNÜŞTE UZUN SÜRE/);
    assert.doesNotMatch(msg, /MEŞGULDE UZUN SÜRE/);
    assert.doesNotMatch(msg, /Kısa Mola/);
    assert.doesNotMatch(msg, /Serdar/);
    assert.doesNotMatch(msg, /Araç Bozuk/);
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

    // Anlık giriş/çıkış Telegram'da kapalı; tespit fonksiyonu hâlâ çalışır
    const msg = buildCourierAlertMessage([], [], "2026-12-09T14:00:00.000Z", [], alerts);
    assert.doesNotMatch(msg, /sisteme girdi/);
    assert.doesNotMatch(msg, /sistemden çıktı/);
  });

  it("molaya yeni geçen kuryeyi tespit eder ama Telegram mesajına yazmaz", () => {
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

    const msg = buildCourierAlertMessage([], [], "2026-12-09T14:00:00.000Z", alerts);
    assert.doesNotMatch(msg, /Molaya geçti/);
    assert.doesNotMatch(msg, /Meşgule geçti/);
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

  it("gün sonu özet mesajını üretir (gün ortası Telegram'da kapalı, şablon durur)", () => {
    const accum = {
      [BOSTANLI_WAREHOUSE_ID]: 0,
      [SOGUKKUYU_WAREHOUSE_ID]: 45 * 60_000,
      [ULUPARK_WAREHOUSE_ID]: 90 * 60_000,
    };
    const midday = buildDailySummaryMessage(
      "2026-12-09",
      accum,
      undefined,
      "midday",
      "2026-12-09T09:00:00.000Z"
    );
    assert.match(midday, /GÜNLÜK KURYE ÖZETİ — GÜN ORTASI/);
    assert.match(midday, /Bu saate kadar/);
    assert.match(midday, /eksik yok/);
    assert.match(midday, /45 dk/);
    assert.match(midday, /1 sa 30 dk/);
    assert.doesNotMatch(midday, /SAATLİK KURYE DURUMU/);
    assert.doesNotMatch(midday, /GÜN BAŞI GİRİŞ LİSTESİ/);

    const daily = buildDailySummaryMessage("2026-12-09", accum);
    assert.match(daily, /GÜNLÜK KURYE ÖZETİ — GÜN SONU/);
    assert.match(daily, /Gün boyunca/);
    assert.match(daily, /eksik yok/);
    assert.match(daily, /45 dk/);
    assert.match(daily, /1 sa 30 dk/);
  });
});
