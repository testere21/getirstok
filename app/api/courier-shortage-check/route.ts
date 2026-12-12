import { NextRequest, NextResponse } from "next/server";
import {
  checkAndAlertCourierShortage,
  sendCourierAlertTelegram,
} from "@/app/lib/courierShortageMonitor";

function isAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return true;
  const header = req.headers.get("authorization");
  if (header === `Bearer ${secret}`) return true;
  const querySecret = req.nextUrl.searchParams.get("secret");
  return querySecret === secret;
}

async function handle(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ success: false, error: "Yetkisiz" }, { status: 401 });
  }

  const dryRun = req.nextUrl.searchParams.get("dryRun") === "1";
  const isTest = req.nextUrl.searchParams.get("test") === "1";

  try {
    const result = await checkAndAlertCourierShortage({ dryRun: dryRun || isTest });

    if (isTest) {
      const summary = result.warehouses
        .map((w) => {
          const types = `Motor ${w.activeByType.moto}/${w.plannedByType.moto} · E-bisiklet ${w.activeByType.eBike}/${w.plannedByType.eBike} · Araç ${w.activeByType.car}/${w.plannedByType.car}`;
          return `• <b>${w.warehouseName}</b>: Plan ${w.planned} / Sistem ${w.active}\n  ${types}\n  (Müsait ${w.breakdown.available}, Siparişte ${w.breakdown.onOrder}, Dönüşte ${w.breakdown.returning}, Meşgul ${w.breakdown.busy})`;
        })
        .join("\n");
      const testMsg = `🧪 <b>Kurye İzleme Deneme Bildirimi</b>\n\n${summary}\n\nEksik depo/tip: ${result.shortages.length} | Dönüşte +15 dk: ${result.longStatusAlerts.length} | Yeni mola: ${result.molaEnterAlerts.length}`;
      const sent = await sendCourierAlertTelegram(testMsg);
      return NextResponse.json({
        success: true,
        test: true,
        ...result,
        alertSent: sent.sent,
        ...(sent.error ? { alertError: sent.error } : {}),
      });
    }

    return NextResponse.json({ success: true, dryRun, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Bilinmeyen hata";
    console.error("[courier-shortage-check] Hata:", error);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  return handle(req);
}

export async function POST(req: NextRequest) {
  return handle(req);
}
