/**
 * GET  /api/extension-remote-features — eklenti poll + panel okuma
 * POST /api/extension-remote-features — panel kaydet `{ warehouses: { [depoId]: { [özellik]: boolean } } }`
 */
import { NextResponse } from "next/server";
import {
  readExtensionRemoteFeatures,
  writeExtensionRemoteFeatures,
  type ExtensionRemoteFeaturesMap,
} from "@/app/lib/extensionRemoteFeaturesService";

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
    const warehouses = await readExtensionRemoteFeatures();
    return NextResponse.json(
      { success: true, warehouses },
      { headers: CORS_HEADERS }
    );
  } catch (error) {
    console.error("[extension-remote-features] Okunamadı:", error);
    return NextResponse.json(
      { success: false, error: "Uzaktan özellikler okunamadı." },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}

export async function POST(request: Request) {
  let body: { warehouses?: unknown };
  try {
    body = (await request.json()) as { warehouses?: unknown };
  } catch {
    return NextResponse.json(
      { success: false, error: "Geçersiz istek gövdesi." },
      { status: 400, headers: CORS_HEADERS }
    );
  }

  if (!body.warehouses || typeof body.warehouses !== "object" || Array.isArray(body.warehouses)) {
    return NextResponse.json(
      { success: false, error: "warehouses nesnesi gerekli." },
      { status: 400, headers: CORS_HEADERS }
    );
  }

  try {
    const warehouses = await writeExtensionRemoteFeatures(
      body.warehouses as ExtensionRemoteFeaturesMap
    );
    return NextResponse.json(
      { success: true, warehouses },
      { headers: CORS_HEADERS }
    );
  } catch (error) {
    console.error("[extension-remote-features] Kaydedilemedi:", error);
    return NextResponse.json(
      { success: false, error: "Uzaktan özellikler kaydedilemedi." },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}
