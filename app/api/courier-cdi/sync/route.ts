import { NextResponse } from "next/server";
import { DpsReportParseError } from "@/app/lib/dpsReportParse";
import { DpsReportApiError } from "@/app/lib/getirDpsReportService";
import { syncNextCdiReport } from "@/app/lib/courierCdiSync";

export const runtime = "nodejs";

/**
 * Okunmamış bir Kurye Disiplin İndeksi raporunu işler.
 * Panel `remaining` 0 olana kadar tekrar çağırır.
 */
export async function POST() {
  try {
    const result = await syncNextCdiReport();
    if (result.report) {
      console.log(
        "[Kurye CDI] Rapor işlendi:",
        result.report.id,
        `satır ${result.report.kept}/${result.report.rows}`,
        `yazılan kurye ${result.report.couriersWritten}`,
        `gün ${result.report.daysWritten}`,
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
