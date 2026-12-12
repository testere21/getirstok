import { NextRequest, NextResponse } from "next/server";
import {
  mergeCourierPlanWeekCache,
  parseWeeklyCourierPlanSlots,
  plannedTypesAtLocalHour,
  refreshCourierPlanWeekFromApi,
} from "@/app/lib/courierPlanCache";
import { BOSTANLI_WAREHOUSE_ID } from "@/app/lib/franchiseWarehouses";
import { getGetirFranchiseToken } from "@/app/lib/getirTokenService";

function isAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return true;
  const header = req.headers.get("authorization");
  if (header === `Bearer ${secret}`) return true;
  return req.nextUrl.searchParams.get("secret") === secret;
}

/**
 * Haftalık kurye planını kaydeder.
 * - Body { courierPlan: [...] } → manuel ingest
 * - ?fetch=1 veya boş body → Getir between-dates API
 */
export async function POST(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ success: false, error: "Yetkisiz" }, { status: 401 });
  }

  try {
    const forceFetch = req.nextUrl.searchParams.get("fetch") === "1";
    let body: unknown = null;
    try {
      body = await req.json();
    } catch {
      body = null;
    }

    const slotsFromBody = body ? parseWeeklyCourierPlanSlots(body) : [];
    let cache;

    if (slotsFromBody.length > 0 && !forceFetch) {
      cache = await mergeCourierPlanWeekCache(slotsFromBody);
    } else {
      const token = await getGetirFranchiseToken();
      if (!token) {
        return NextResponse.json(
          { success: false, error: "Bayi paneli token'ı yok." },
          { status: 500 }
        );
      }
      cache = await refreshCourierPlanWeekFromApi(token);
    }

    const nowPlan = plannedTypesAtLocalHour(cache.slots);
    const bost = nowPlan.get(BOSTANLI_WAREHOUSE_ID) ?? null;

    return NextResponse.json({
      success: true,
      slots: cache.slots.length,
      dayFrom: cache.dayFrom,
      dayTo: cache.dayTo,
      currentHourBostanli: bost,
      updatedAt: cache.updatedAt,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Bilinmeyen hata";
    console.error("[courier-plan-sync]", error);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  const url = req.nextUrl.clone();
  url.searchParams.set("fetch", "1");
  return POST(new NextRequest(url, { method: "POST", headers: req.headers }));
}
