/**
 * GET  /api/extension-feature-usage — panel (hebele Ayarlar) kullanım özeti
 * POST /api/extension-feature-usage — eklenti flush `{ warehouseId, increments: { feature: number } }`
 */
import { NextResponse } from "next/server";
import {
  incrementExtensionFeatureUsage,
  readExtensionFeatureUsage,
  type FeatureUsageIncrements,
} from "@/app/lib/extensionFeatureUsageService";
import { isPickerStatsWarehouseId } from "@/app/lib/franchiseWarehouses";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET() {
  try {
    const warehouses = await readExtensionFeatureUsage();
    return NextResponse.json(
      { success: true, warehouses },
      { headers: CORS_HEADERS }
    );
  } catch (error) {
    console.error("[extension-feature-usage] Okunamadı:", error);
    return NextResponse.json(
      { success: false, error: "Kullanım logları okunamadı." },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}

export async function POST(request: Request) {
  let body: { warehouseId?: unknown; increments?: unknown };
  try {
    body = (await request.json()) as { warehouseId?: unknown; increments?: unknown };
  } catch {
    return NextResponse.json(
      { success: false, error: "Geçersiz istek gövdesi." },
      { status: 400, headers: CORS_HEADERS }
    );
  }

  const warehouseId = typeof body.warehouseId === "string" ? body.warehouseId : "";
  if (!isPickerStatsWarehouseId(warehouseId)) {
    return NextResponse.json(
      { success: false, error: "Geçerli warehouseId gerekli." },
      { status: 400, headers: CORS_HEADERS }
    );
  }

  if (!body.increments || typeof body.increments !== "object" || Array.isArray(body.increments)) {
    return NextResponse.json(
      { success: false, error: "increments nesnesi gerekli." },
      { status: 400, headers: CORS_HEADERS }
    );
  }

  try {
    const warehouses = await incrementExtensionFeatureUsage(
      warehouseId,
      body.increments as FeatureUsageIncrements
    );
    return NextResponse.json(
      { success: true, warehouses },
      { headers: CORS_HEADERS }
    );
  } catch (error) {
    console.error("[extension-feature-usage] Yazılamadı:", error);
    return NextResponse.json(
      { success: false, error: "Kullanım logları kaydedilemedi." },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}
