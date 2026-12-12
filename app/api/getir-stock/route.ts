import { NextResponse } from "next/server";
import {
  GETIR_STOCK_BATCH_MAX,
  GetirApiError,
  getGetirStock,
  getGetirStocksByBarcodes,
} from "@/app/lib/getirApiService";
import { resolvePickerStatsWarehouseId } from "@/app/lib/franchiseWarehouses";

/** CORS header'ları */
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

/** Preflight request handler */
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

/** Getir stok bilgisi endpoint'i - Barkod'a göre stok miktarını döndürür */
export async function GET(request: Request) {
  console.log("[Getir Stock API] GET request received");
  try {
    // Query parameter'dan barcode al
    const { searchParams } = new URL(request.url);
    const barcode = searchParams.get("barcode");

    // Barcode validasyonu
    if (!barcode || barcode.trim().length === 0) {
      return NextResponse.json(
        {
          stock: null,
          error: "Barkod parametresi gerekli",
        },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    console.log("[Getir Stock API] Fetching stock for barcode:", barcode.trim());
    
    // Getir API'den stok bilgisini çek
    // Depo verilmezse Soğukkuyu; Ulupark dahil tanınan depolar (Stok butonu)
    const warehouseId = resolvePickerStatsWarehouseId(searchParams.get("warehouseId"));
    if (!warehouseId) {
      return NextResponse.json(
        { stock: null, error: "Geçersiz depo." },
        { status: 400, headers: CORS_HEADERS }
      );
    }
    const stock = await getGetirStock(barcode.trim(), warehouseId);
    
    console.log("[Getir Stock API] Stock result:", stock);

    // Başarılı response
    return NextResponse.json(
      {
        stock,
        success: true,
      },
      { status: 200, headers: CORS_HEADERS }
    );
  } catch (error) {
    // GetirApiError ise detaylı hata mesajı döndür
    if (error instanceof GetirApiError) {
      const statusCode = error.statusCode || 500;
      console.error("[Getir Stock API] GetirApiError:", error.message, "Code:", error.code, "Status:", statusCode);
      
      return NextResponse.json(
        {
          stock: null,
          error: error.message,
          code: error.code,
        },
        { status: statusCode, headers: CORS_HEADERS }
      );
    }

    // Beklenmeyen hatalar
    console.error("[Getir Stock API] Beklenmeyen hata:", error);

    return NextResponse.json(
      {
        stock: null,
        error: error instanceof Error ? error.message : "Bilinmeyen hata oluştu",
      },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}

/** Fırın toplu raf stoğu — tek Getir isteği */
export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { barcodes?: unknown; warehouseId?: unknown };
    // Depo verilmezse Soğukkuyu; Ulupark dahil tanınan depolar
    const warehouseId = resolvePickerStatsWarehouseId(body?.warehouseId);
    if (!warehouseId) {
      return NextResponse.json(
        { stocks: {}, error: "Geçersiz depo.", success: false },
        { status: 400, headers: CORS_HEADERS }
      );
    }
    const barcodes = Array.isArray(body?.barcodes)
      ? body.barcodes.filter((b): b is string => typeof b === "string")
      : [];

    if (barcodes.length === 0) {
      return NextResponse.json(
        { stocks: {}, success: true },
        { status: 200, headers: CORS_HEADERS }
      );
    }

    if (barcodes.length > GETIR_STOCK_BATCH_MAX) {
      return NextResponse.json(
        {
          stocks: {},
          error: `En fazla ${GETIR_STOCK_BATCH_MAX} barkod gönderilebilir.`,
          success: false,
        },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    const stocks = await getGetirStocksByBarcodes(barcodes, warehouseId);
    return NextResponse.json(
      { stocks, success: true },
      { status: 200, headers: CORS_HEADERS }
    );
  } catch (error) {
    if (error instanceof GetirApiError) {
      const statusCode = error.statusCode || 500;
      return NextResponse.json(
        {
          stocks: {},
          error: error.message,
          code: error.code,
          success: false,
        },
        { status: statusCode, headers: CORS_HEADERS }
      );
    }

    console.error("[Getir Stock API] Batch unexpected error:", error);
    return NextResponse.json(
      {
        stocks: {},
        error: error instanceof Error ? error.message : "Bilinmeyen hata oluştu",
        success: false,
      },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}

