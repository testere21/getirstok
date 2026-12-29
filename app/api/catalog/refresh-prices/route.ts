import { NextResponse } from "next/server";
import { GetirApiError, getGetirPricesByProductIds, resolveProductIdsForBarcodes } from "@/app/lib/getirApiService";
import { searchProductByBarcode } from "@/app/lib/getirWarehouseApiService";
import { saveBarcodeMapping } from "@/app/lib/barcodeProductMappingService";
import { resolvePanelWarehouseId } from "@/app/lib/franchiseWarehouses";
import {
  fetchAllSupplementalCatalogAsCatalogProducts,
  mergeProductsJsonWithSupplemental,
  normalizeCatalogBarcodeKey,
  upsertSupplementalCatalogProduct,
} from "@/app/lib/supplementalCatalogProductService";
import { loadCatalogJson } from "@/app/lib/catalogLoader";
import type { CatalogProduct } from "@/app/lib/types";

const MAX_BARCODES = 200;

function uniqueBarcodes(values: unknown): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  if (!Array.isArray(values)) return out;
  for (const value of values) {
    if (typeof value !== "string") continue;
    const barcode = normalizeCatalogBarcodeKey(value);
    if (barcode.length < 6 || seen.has(barcode)) continue;
    seen.add(barcode);
    out.push(barcode);
  }
  return out;
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      warehouseId?: unknown;
      barcodes?: unknown;
      names?: unknown;
    };
    const warehouseId = resolvePanelWarehouseId(body.warehouseId);
    if (!warehouseId) {
      return NextResponse.json(
        { success: false, error: "Geçersiz depo." },
        { status: 400 }
      );
    }
    const barcodes = uniqueBarcodes(body.barcodes).slice(0, MAX_BARCODES);
    if (barcodes.length === 0) {
      return NextResponse.json({ success: true, prices: {}, updated: 0 });
    }

    const names =
      body.names && typeof body.names === "object" && !Array.isArray(body.names)
        ? (body.names as Record<string, unknown>)
        : {};

    const idByBarcode = await resolveProductIdsForBarcodes(
      barcodes,
      warehouseId
    );
    for (const barcode of barcodes) {
      if (idByBarcode.has(barcode)) continue;
      try {
        const productId = await searchProductByBarcode(barcode);
        if (!productId) continue;
        idByBarcode.set(barcode, productId);
        await saveBarcodeMapping(barcode, productId).catch(() => undefined);
      } catch {
        /* kimlik yoksa fiyat da çekilmez */
      }
    }

    const productIds = [...new Set(idByBarcode.values())];
    const priceByProductId = await getGetirPricesByProductIds(
      productIds,
      warehouseId
    );

    const jsonProducts = await loadCatalogJson(warehouseId);
    const supplemental = await fetchAllSupplementalCatalogAsCatalogProducts();
    const merged = mergeProductsJsonWithSupplemental(jsonProducts, supplemental);
    const catalogByBarcode = new Map<string, CatalogProduct>();
    for (const product of merged) {
      const key = normalizeCatalogBarcodeKey(product.barcode);
      if (key) catalogByBarcode.set(key, product);
    }

    const prices: Record<string, number> = {};
    const now = new Date().toISOString();
    const writes: Promise<void>[] = [];

    for (const barcode of barcodes) {
      const productId = idByBarcode.get(barcode);
      if (!productId) continue;
      const price = priceByProductId.get(productId);
      if (price == null) continue;
      prices[barcode] = price;
      const existing = catalogByBarcode.get(barcode);
      const rawName = names[barcode];
      const fallbackName = typeof rawName === "string" ? rawName.trim() : "";
      const name = existing?.name?.trim() || fallbackName;
      if (!name) continue;
      writes.push(
        upsertSupplementalCatalogProduct({
          name,
          barcode,
          imageUrl: existing?.imageUrl,
          productId: existing?.productId || productId,
          price,
          priceUpdatedAt: now,
          category: existing?.category,
          subCategory: existing?.subCategory,
          storageType: existing?.storageType,
        })
      );
    }

    await Promise.all(writes);
    return NextResponse.json({
      success: true,
      prices,
      updated: Object.keys(prices).length,
    });
  } catch (error) {
    if (error instanceof GetirApiError) {
      return NextResponse.json(
        { success: false, error: error.message, code: error.code },
        { status: error.statusCode && error.statusCode >= 400 ? error.statusCode : 500 }
      );
    }
    console.error("[catalog/refresh-prices]", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Fiyatlar güncellenemedi.",
      },
      { status: 500 }
    );
  }
}
