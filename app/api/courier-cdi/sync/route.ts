import { NextResponse } from "next/server";
import { DpsReportParseError } from "@/app/lib/dpsReportParse";
import { DpsReportApiError } from "@/app/lib/getirDpsReportService";
import { syncNextDpsReport } from "@/app/lib/pickerStatsSync";

export const runtime = "nodejs";

/**
 * Kurye CDI, toplayıcı sync'i ile aynı DPS raporundan yazılır.
 * Bu uç `syncNextDpsReport` çağırır (sekme Güncelle / geriye dönük).
 */
export async function POST() {
  try {
    const result = await syncNextDpsReport();
    if (result.report) {
      console.log(
        "[Kurye CDI] Rapor işlendi:",
        result.report.id,
        `picker ${result.report.kept}/${result.report.orders}`,
        `cdi ${result.report.cdiKept ?? 0}/${result.report.cdiOrders ?? 0}`,
        `cdi yazılan ${result.report.cdiOrdersWritten ?? 0}`,
        `kalan ${result.remaining}`
      );
    }
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    if (error instanceof DpsReportApiError) {
      return NextResponse.json(
        { success: false, error: error.message, code: error.code },
        { status: error.statusCode || 500 }
      );
    }
    if (error instanceof DpsReportParseError) {
      return NextResponse.json(
        { success: false, error: error.message, code: "PARSE" },
        { status: 422 }
      );
    }
    console.error("[Kurye CDI] Senkron hatası:", error);
    return NextResponse.json(
      { success: false, error: "Kurye CDI raporları okunurken beklenmeyen bir hata oluştu." },
      { status: 500 }
    );
  }
}
