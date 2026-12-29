import { NextResponse } from "next/server";
import { GetirWarehouseApiError } from "@/app/lib/getirWarehouseApiService";
import {
  findShortReceivedBarcodesThisMonth,
  lookupInboundBarcodesThisMonth,
} from "@/app/lib/getirWarehouseTransferService";
import { resolvePanelWarehouseId } from "@/app/lib/franchiseWarehouses";
import { parseInboundLookupBarcodes } from "@/app/lib/inboundShortReceived";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function POST(request: Request) {
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { success: false, error: "JSON gövde gerekli." },
        { status: 400, headers: CORS_HEADERS }
      );
    }
    const rec =
      body && typeof body === "object" && !Array.isArray(body)
        ? (body as {
            warehouseId?: unknown;
            barcodes?: unknown;
            query?: unknown;
            mode?: unknown;
          })
        : {};
    const warehouseId = resolvePanelWarehouseId(rec.warehouseId);
    if (!warehouseId) {
      return NextResponse.json(
        { success: false, error: "Geçersiz depo." },
        { status: 400, headers: CORS_HEADERS }
      );
    }
    const barcodes = [
      ...parseInboundLookupBarcodes(
        typeof rec.query === "string" ? rec.query : ""
      ),
      ...(Array.isArray(rec.barcodes)
        ? rec.barcodes.filter((b): b is string => typeof b === "string")
        : []),
    ];
    const lookupMode = rec.mode === "lookup";

    const result = lookupMode
      ? await lookupInboundBarcodesThisMonth(warehouseId, barcodes)
      : await findShortReceivedBarcodesThisMonth(warehouseId, barcodes);
    return NextResponse.json(
      { success: true, ...result },
      { status: 200, headers: CORS_HEADERS }
    );
  } catch (error) {
    if (error instanceof GetirWarehouseApiError) {
      const status =
        error.code === "NO_TOKEN" ||
        error.code === "NEED_LIST_CAPTURE" ||
        error.code === "BAD_DATE"
          ? 400
          : error.code === "UNAUTHORIZED"
            ? 401
            : error.code === "FORBIDDEN"
              ? 403
              : error.statusCode && error.statusCode >= 400 && error.statusCode < 600
                ? error.statusCode
                : 500;
      return NextResponse.json(
        {
          success: false,
          error: error.message,
          code: error.code ?? "API_ERROR",
          shortBarcodes: [],
          shortProductIds: [],
          overBarcodes: [],
          overProductIds: [],
          uncheckedBarcodes: [],
          unresolvedBarcodes: [],
        },
        { status, headers: CORS_HEADERS }
      );
    }
    console.error("[Warehouse transfer short-received]", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Bilinmeyen hata",
        code: "UNKNOWN",
        shortBarcodes: [],
        shortProductIds: [],
        overBarcodes: [],
        overProductIds: [],
        uncheckedBarcodes: [],
        unresolvedBarcodes: [],
      },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}
