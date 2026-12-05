/**
 * POST /api/picker-stats/requeue
 * Body (opsiyonel): `{ warehouseId?: string }` — varsayılan Ulupark
 * O depoyu içeren işlenmiş DPS raporlarını yeniden kuyruğa alır; ardından
 * `/api/picker-stats/sync` tekrarlanarak okunur.
 */
import { NextResponse } from "next/server";
import { ULUPARK_WAREHOUSE_ID, isPickerStatsWarehouseId } from "@/app/lib/franchiseWarehouses";
import { DpsReportApiError } from "@/app/lib/getirDpsReportService";
import { requeueReportsIncludingWarehouse } from "@/app/lib/pickerStatsSync";

export const runtime = "nodejs";

export async function POST(request: Request) {
  let warehouseId = ULUPARK_WAREHOUSE_ID;
  try {
    const body = (await request.json().catch(() => null)) as { warehouseId?: unknown } | null;
    if (typeof body?.warehouseId === "string" && body.warehouseId.trim()) {
      warehouseId = body.warehouseId.trim();
    }
  } catch {
    /* boş gövde → Ulupark */
  }

  if (!isPickerStatsWarehouseId(warehouseId)) {
    return NextResponse.json(
      { success: false, error: "Geçersiz depo." },
      { status: 400 }
    );
  }

  try {
    const result = await requeueReportsIncludingWarehouse(warehouseId);
    console.log(
      "[Toplayıcı Performansı] Yeniden kuyruk:",
      warehouseId,
      `${result.cleared} rapor temizlendi, pending=${result.pending}`
    );
    return NextResponse.json({ success: true, warehouseId, ...result });
  } catch (error) {
    if (error instanceof DpsReportApiError) {
      return NextResponse.json(
        { success: false, error: error.message, code: error.code },
        { status: error.statusCode || 500 }
      );
    }
    console.error("[Toplayıcı Performansı] Yeniden kuyruk hatası:", error);
    return NextResponse.json(
      { success: false, error: "Raporlar yeniden kuyruğa alınamadı." },
      { status: 500 }
    );
  }
}
