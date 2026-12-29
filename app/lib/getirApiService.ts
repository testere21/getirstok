import { getGetirToken } from "./getirTokenService";
import { isPickerStatsWarehouseId } from "./franchiseWarehouses";
import { getProductIdByBarcode } from "./barcodeProductMappingService";
import {
  getProductIdFromMergedCatalog,
  getProductIdsFromMergedCatalog,
} from "./catalogProductIdResolver";
import { extractPriceFromStocksRow } from "./catalogPrice";

export const GETIR_STOCK_BATCH_MAX = 50;

const OBJECT_ID_RE = /^[a-fA-F0-9]{24}$/;

function stockItemProductId(item: unknown): string | null {
  if (!item || typeof item !== "object") return null;
  const o = item as Record<string, unknown>;
  const product = o.product;
  if (typeof product === "string" && OBJECT_ID_RE.test(product)) {
    return product;
  }
  if (product && typeof product === "object") {
    const p = product as Record<string, unknown>;
    for (const key of ["_id", "id", "productId"] as const) {
      const v = p[key];
      if (typeof v === "string" && OBJECT_ID_RE.test(v)) return v;
    }
  }
  for (const key of ["productId", "_id", "id"] as const) {
    const v = o[key];
    if (typeof v === "string" && OBJECT_ID_RE.test(v)) return v;
  }
  return null;
}

/** Barkod → Getir ürün kimliği: önce kayıtlı eşleştirme, sonra katalog */
export async function resolveProductIdsForBarcodes(
  barcodes: string[],
  /** Verilirse o deponun kataloğu kullanılır (Bostanlı'ya özgü ürünler için gerekli) */
  warehouseId?: string
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const missing: string[] = [];
  await Promise.all(
    barcodes.map(async (barcode) => {
      const fromMapping = await getProductIdByBarcode(barcode);
      if (fromMapping) {
        result.set(barcode, fromMapping);
        return;
      }
      missing.push(barcode);
    })
  );
  if (missing.length === 0) return result;
  const fromCatalog = await getProductIdsFromMergedCatalog(missing, warehouseId);
  for (const barcode of missing) {
    const pid = fromCatalog.get(barcode);
    if (pid) result.set(barcode, pid);
  }
  return result;
}

/** Getir API'den stok bilgisi çekme hatası */
export class GetirApiError extends Error {
  constructor(
    message: string,
    public statusCode?: number,
    public code?: string
  ) {
    super(message);
    this.name = "GetirApiError";
  }
}

/** Stok okumaları: Soğukkuyu / Bostanlı / Ulupark (eklenti Stok butonu). Varsayılan depoya düşmez. */
function assertStockWarehouse(warehouseId: string): void {
  if (!warehouseId || !isPickerStatsWarehouseId(warehouseId)) {
    throw new GetirApiError("Depo belirtilmedi veya geçersiz.", 400, "INVALID_WAREHOUSE");
  }
}

function stockItemHasBarcode(item: unknown, barcode: string): boolean {
  if (!item || typeof item !== "object") return false;
  const o = item as Record<string, unknown>;
  const search = String(barcode).trim();
  const packagingInfo = o.packagingInfo;
  if (!packagingInfo || typeof packagingInfo !== "object") return false;
  for (const key of Object.keys(packagingInfo as object)) {
    if (key === "pickingType") continue;
    const packaging = (packagingInfo as Record<string, unknown>)[key];
    if (!packaging || typeof packaging !== "object") continue;
    const barcodes = (packaging as { barcodes?: unknown }).barcodes;
    if (!Array.isArray(barcodes)) continue;
    if (
      barcodes.some((b) => String(b).trim() === search)
    ) {
      return true;
    }
  }
  return false;
}

async function fetchFranchiseStockRows(
  productIds: string[],
  warehouseId: string
): Promise<unknown[]> {
  assertStockWarehouse(warehouseId);
  const unique = [
    ...new Set(
      productIds.map((id) => id.trim()).filter((id) => OBJECT_ID_RE.test(id))
    ),
  ];
  if (unique.length === 0) return [];

  const token = await getGetirToken();
  if (!token) {
    throw new GetirApiError(
      "Token bulunamadı. Lütfen Chrome eklentisini kullanarak token ekleyin.",
      undefined,
      "NO_TOKEN"
    );
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);

  try {
    const requestBody = {
      warehouseIds: [warehouseId],
      productIds: unique,
      sort: { available: 1 },
    };

    const response = await fetch(
      `https://franchise-api-gateway.getirapi.com/stocks?limit=${Math.max(100, unique.length)}&offset=0`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      }
    );

    clearTimeout(timeoutId);

    if (response.status === 401) {
      throw new GetirApiError(
        "Token geçersiz. Lütfen Chrome eklentisini kullanarak yeni token ekleyin.",
        401,
        "UNAUTHORIZED"
      );
    }

    if (response.status === 403) {
      throw new GetirApiError(
        "Bu işlem için yetkiniz yok. Lütfen token'ı kontrol edin.",
        403,
        "FORBIDDEN"
      );
    }

    if (response.status === 404) {
      throw new GetirApiError("API endpoint bulunamadı.", 404, "NOT_FOUND");
    }

    if (!response.ok) {
      throw new GetirApiError(
        `API hatası: ${response.status} ${response.statusText}`,
        response.status,
        "API_ERROR"
      );
    }

    const responseData = await response.json();
    return Array.isArray(responseData?.data) ? responseData.data : [];
  } catch (error) {
    clearTimeout(timeoutId);

    if (error instanceof Error && error.name === "AbortError") {
      throw new GetirApiError(
        "İstek zaman aşımına uğradı. Lütfen tekrar deneyin.",
        undefined,
        "TIMEOUT"
      );
    }

    if (error instanceof GetirApiError) {
      throw error;
    }

    throw new GetirApiError(
      "Bağlantı hatası. Lütfen internet bağlantınızı kontrol edin ve tekrar deneyin.",
      undefined,
      "NETWORK_ERROR"
    );
  }
}

/**
 * Getir'e birden fazla ürün ID'si için tek stok isteği atar.
 */
export async function getGetirStocksByProductIds(
  productIds: string[],
  warehouseId: string
): Promise<Map<string, number | null>> {
  assertStockWarehouse(warehouseId);
  const unique = [
    ...new Set(
      productIds.map((id) => id.trim()).filter((id) => OBJECT_ID_RE.test(id))
    ),
  ];
  const result = new Map<string, number | null>();
  for (const id of unique) result.set(id, null);
  if (unique.length === 0) return result;

  const rows = await fetchFranchiseStockRows(unique, warehouseId);
  for (const item of rows) {
    const pid = stockItemProductId(item);
    if (!pid || !result.has(pid)) continue;
    const available = (item as { available?: unknown }).available;
    if (typeof available === "number") {
      result.set(pid, available);
    }
  }
  if (
    unique.length === 1 &&
    result.get(unique[0]) == null &&
    rows.length > 0
  ) {
    const available = (rows[0] as { available?: unknown }).available;
    if (typeof available === "number") {
      result.set(unique[0], available);
    }
  }
  return result;
}

export type GetirStockProductInfo = {
  name: string | null;
  barcodes: string[];
  imageUrl: string | null;
};

function localizedText(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    for (const key of ["tr", "en"]) {
      const v = o[key];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
  }
  return null;
}

function stockItemInfo(item: unknown): GetirStockProductInfo {
  const o = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
  const barcodes: string[] = [];
  const packagingInfo = o.packagingInfo;
  if (packagingInfo && typeof packagingInfo === "object") {
    for (const key of Object.keys(packagingInfo as object)) {
      if (key === "pickingType") continue;
      const packaging = (packagingInfo as Record<string, unknown>)[key];
      if (!packaging || typeof packaging !== "object") continue;
      const list = (packaging as { barcodes?: unknown }).barcodes;
      if (!Array.isArray(list)) continue;
      for (const b of list) {
        const s = String(b).trim();
        if (s && !barcodes.includes(s)) barcodes.push(s);
      }
    }
  }
  const picURLs = o.picURLs as Record<string, unknown> | undefined;
  const firstPic = (list: unknown): string | null =>
    Array.isArray(list) && typeof list[0] === "string" ? list[0] : null;
  return {
    name: localizedText(o.fullName) ?? localizedText(o.name),
    barcodes,
    imageUrl:
      localizedText(o.picURL) ?? firstPic(picURLs?.tr) ?? firstPic(picURLs?.en),
  };
}

/**
 * Ürün ID'lerinin ad / barkodlar / görsel bilgisi (deponun stok kaydından).
 * Katalogda olmayan (ör. elle eklenen) ürünlerin barkoduyla eşleşebilmek için.
 * Hata olursa boş döner; çağıran taraf bunsuz da çalışmalı.
 */
export async function getGetirStockProductInfoByProductIds(
  productIds: readonly string[],
  warehouseId: string
): Promise<Map<string, GetirStockProductInfo>> {
  const result = new Map<string, GetirStockProductInfo>();
  const unique = [
    ...new Set(
      productIds.map((id) => id.trim()).filter((id) => OBJECT_ID_RE.test(id))
    ),
  ];
  const CHUNK = 100;
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += CHUNK) {
    chunks.push(unique.slice(i, i + CHUNK));
  }
  const PARALLEL = 4;
  for (let i = 0; i < chunks.length; i += PARALLEL) {
    await Promise.all(
      chunks.slice(i, i + PARALLEL).map(async (chunk) => {
        try {
          const rows = await fetchFranchiseStockRows(chunk, warehouseId);
          for (const item of rows) {
            const pid = stockItemProductId(item);
            if (pid) result.set(pid, stockItemInfo(item));
          }
        } catch (error) {
          console.warn("[Getir API] Ürün bilgisi alınamadı:", error);
        }
      })
    );
  }
  return result;
}

/**
 * Getir API'den belirli bir ürün ID'si için stok miktarını çeker (HIZLI YÖNTEM)
 */
export async function getGetirStockByProductId(
  productId: string,
  warehouseId: string
): Promise<number | null> {
  const map = await getGetirStocksByProductIds([productId], warehouseId);
  return map.get(productId.trim()) ?? null;
}

/**
 * Barkod listesi → raf adedi. Kimliği olmayan barkodlar Getir taramasına düşmez (null).
 */
export async function getGetirStocksByBarcodes(
  barcodes: string[],
  warehouseId: string
): Promise<Record<string, number | null>> {
  assertStockWarehouse(warehouseId);
  const unique = [
    ...new Set(barcodes.map((b) => b.trim()).filter((b) => b.length > 0)),
  ];
  const stocks: Record<string, number | null> = {};
  for (const barcode of unique) stocks[barcode] = null;
  if (unique.length === 0) return stocks;

  const idByBarcode = await resolveProductIdsForBarcodes(unique, warehouseId);
  const productIds = [...new Set(idByBarcode.values())];
  if (productIds.length === 0) return stocks;

  const rows = await fetchFranchiseStockRows(productIds, warehouseId);
  for (const [barcode, productId] of idByBarcode) {
    const byId = rows.find((item) => stockItemProductId(item) === productId);
    const availableById = (byId as { available?: unknown } | undefined)
      ?.available;
    if (typeof availableById === "number") {
      stocks[barcode] = availableById;
      continue;
    }
    const byBarcode = rows.find((item) => stockItemHasBarcode(item, barcode));
    const availableByBarcode = (
      byBarcode as { available?: unknown } | undefined
    )?.available;
    stocks[barcode] =
      typeof availableByBarcode === "number" ? availableByBarcode : null;
  }
  return stocks;
}

/** Ürün kimliği → bayi satış fiyatı (TL). */
export async function getGetirPricesByProductIds(
  productIds: string[],
  warehouseId: string
): Promise<Map<string, number>> {
  assertStockWarehouse(warehouseId);
  const unique = [
    ...new Set(
      productIds.map((id) => id.trim()).filter((id) => OBJECT_ID_RE.test(id))
    ),
  ];
  const result = new Map<string, number>();
  if (unique.length === 0) return result;

  const CHUNK = 100;
  for (let i = 0; i < unique.length; i += CHUNK) {
    const rows = await fetchFranchiseStockRows(
      unique.slice(i, i + CHUNK),
      warehouseId
    );
    for (const item of rows) {
      const pid = stockItemProductId(item);
      if (!pid) continue;
      const price = extractPriceFromStocksRow(item);
      if (price != null) result.set(pid, price);
    }
  }
  return result;
}

/**
 * Getir API'den belirli bir barkod için stok miktarını çeker
 * Önce Firestore `barcode_product_mappings`, yoksa birleşik katalog (products.json + Firestore
 * supplemental) içindeki productId kullanılır; bulunursa hızlı stok sorgusu yapılır.
 * İkisi de yoksa eski yöntemle (pagination) arama yapar.
 * @param barcode Ürün barkodu
 * @returns Promise<number | null> Stok miktarı (ürün bulunamazsa veya hata varsa null)
 * @throws GetirApiError Token yoksa veya network hatası varsa
 */
export async function getGetirStock(
  barcode: string,
  warehouseId: string
): Promise<number | null> {
  assertStockWarehouse(warehouseId);
  try {
    console.log("[Getir API] Fetching stock for barcode:", barcode);

    // Önce Firestore mapping, yoksa katalog (products.json + supplemental) productId
    const productIdFromMapping = await getProductIdByBarcode(barcode);
    const productIdFromCatalog = productIdFromMapping
      ? null
      : await getProductIdFromMergedCatalog(barcode, warehouseId);
    const productId = productIdFromMapping ?? productIdFromCatalog;

    if (productId) {
      console.log(
        productIdFromMapping
          ? "[Getir API] Product ID found in mapping, using fast method:"
          : "[Getir API] Product ID found in catalog (json/supplemental), using fast method:",
        productId
      );
      return await getGetirStockByProductId(productId, warehouseId);
    }

    // Ürün ID'si bulunamadı - eski yöntemle (pagination ile) arama yap
    console.log(
      "[Getir API] Product ID not found in mapping, using slow method (pagination)..."
    );

    // Firebase'den token al
    const token = await getGetirToken();

    if (!token) {
      throw new GetirApiError(
        "Token bulunamadı. Lütfen Chrome eklentisini kullanarak token ekleyin.",
        undefined,
        "NO_TOKEN"
      );
    }

    // Getir API'sine istek at
    const controller = new AbortController();
    // Pagination için daha uzun timeout (her sayfa için ~2-3 saniye, 10 sayfa için ~60 saniye)
    const timeoutId = setTimeout(() => controller.abort(), 60000); // 60 saniye timeout

    try {
      // Getir API'si POST method kullanıyor ve body formatı:
      // { warehouseIds: ["..."], sort: { available: 1 } }
      // Not: Toplam 4.7 milyon ürün var, bu yüzden pagination yapmamız gerekiyor
      // Ama önce ilk sayfayı çekip, eğer bulamazsak pagination yapacağız
      console.log("[Getir API] Fetching stocks from Getir API...");
      
      const requestBody = {
        warehouseIds: [warehouseId],
        sort: {
          available: 1,
        },
      };
      
      // İlk sayfayı çek (limit 1000)
      let offset = 0;
      const limit = 1000;
      let foundProduct: any = null;
      const maxPages = 10; // Maksimum 10 sayfa kontrol et (10,000 ürün) - performans için
      
      for (let page = 0; page < maxPages; page++) {
        console.log(`[Getir API] Fetching page ${page + 1}, offset: ${offset}`);
        
        const response = await fetch(
          `https://franchise-api-gateway.getirapi.com/stocks?limit=${limit}&offset=${offset}`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(requestBody),
            signal: controller.signal,
          }
        );
        
        console.log(`[Getir API] Page ${page + 1} - Response status:`, response.status);

        // 401 Unauthorized - Token geçersiz
        if (response.status === 401) {
          throw new GetirApiError(
            "Token geçersiz. Lütfen Chrome eklentisini kullanarak yeni token ekleyin.",
            401,
            "UNAUTHORIZED"
          );
        }

        // 403 Forbidden - Yetki yok
        if (response.status === 403) {
          throw new GetirApiError(
            "Bu işlem için yetkiniz yok. Lütfen token'ı kontrol edin.",
            403,
            "FORBIDDEN"
          );
        }

        // 404 Not Found - Endpoint bulunamadı (nadir)
        if (response.status === 404) {
          throw new GetirApiError(
            "API endpoint bulunamadı.",
            404,
            "NOT_FOUND"
          );
        }

        // Diğer hata durumları
        if (!response.ok) {
          throw new GetirApiError(
            `API hatası: ${response.status} ${response.statusText}`,
            response.status,
            "API_ERROR"
          );
        }

        // Response'u parse et
        const responseData = await response.json();
        
        if (page === 0) {
          // İlk sayfada total bilgisini logla
          console.log("[Getir API] Response data keys:", Object.keys(responseData || {}));
          console.log("[Getir API] Data array length:", responseData?.data?.length || 0);
          console.log("[Getir API] Total products:", responseData?.total || 0);
        }

        // Getir API response formatı: { data: [...], total: number }
        // Her item'da: { available: number, packagingInfo: { "1": { barcodes: [...] }, ... } }
        if (responseData && typeof responseData === "object" && Array.isArray(responseData.data)) {
          // İlk sayfada debug logları
          if (page === 0 && responseData.data.length > 0) {
            const firstItem = responseData.data[0];
            console.log("[Getir API] First item sample:", {
              hasPackagingInfo: !!firstItem.packagingInfo,
              packagingInfoKeys: firstItem.packagingInfo ? Object.keys(firstItem.packagingInfo) : [],
              available: firstItem.available,
            });
          }
          
          // data array'inde barkod'a göre ürün ara
          const product = responseData.data.find((item: any) => {
            // packagingInfo içindeki tüm barcodes array'lerinde barkod ara
            if (item.packagingInfo && typeof item.packagingInfo === "object") {
              for (const key in item.packagingInfo) {
                // "pickingType" gibi özel key'leri atla
                if (key === "pickingType") continue;
                
                const packaging = item.packagingInfo[key];
                if (packaging && Array.isArray(packaging.barcodes)) {
                  const found = packaging.barcodes.some(
                    (b: string) => {
                      const bStr = String(b);
                      const searchStr = String(barcode);
                      // Tam eşleşme veya başta/sonda boşluk olmadan karşılaştır
                      return bStr === searchStr || bStr.trim() === searchStr.trim();
                    }
                  );
                  if (found) {
                    return true;
                  }
                }
              }
            }
            return false;
          });

          if (product && typeof product.available === "number") {
            console.log(`[Getir API] Product found on page ${page + 1}! Available:`, product.available);
            clearTimeout(timeoutId);
            return product.available;
          }
          
          // Bu sayfada bulunamadı - bir sonraki sayfaya geç
          console.log(`[Getir API] Product not found on page ${page + 1} (checked ${responseData.data.length} products)`);
          
          // Eğer bu sayfada hiç ürün yoksa veya total'a ulaştıysak, döngüden çık
          if (responseData.data.length === 0 || offset + limit >= (responseData.total || 0)) {
            console.log("[Getir API] No more pages to check");
            break;
          }
          
          // Bir sonraki sayfaya geç
          offset += limit;
        } else {
          // Response formatı beklenmedik
          console.warn("[Getir API] Unexpected response format");
          break;
        }
      }
      
      // Tüm sayfalar kontrol edildi ama ürün bulunamadı
      clearTimeout(timeoutId);
      console.log("[Getir API] Product not found after checking", maxPages, "pages");
      console.log("[Getir API] Searched barcode:", barcode);

      // Ürün bulunamadı
      return null;
    } catch (error) {
      clearTimeout(timeoutId);

      // AbortError (timeout)
      if (error instanceof Error && error.name === "AbortError") {
        throw new GetirApiError(
          "İstek zaman aşımına uğradı. Lütfen tekrar deneyin.",
          undefined,
          "TIMEOUT"
        );
      }

      // GetirApiError ise direkt throw et
      if (error instanceof GetirApiError) {
        throw error;
      }

      // Network hatası
      throw new GetirApiError(
        "Bağlantı hatası. Lütfen internet bağlantınızı kontrol edin ve tekrar deneyin.",
        undefined,
        "NETWORK_ERROR"
      );
    }
  } catch (error) {
    // GetirApiError ise direkt throw et
    if (error instanceof GetirApiError) {
      throw error;
    }

    // Beklenmeyen hatalar
    console.error("[Getir API] Beklenmeyen hata:", error);
    throw new GetirApiError(
      error instanceof Error ? error.message : "Bilinmeyen hata oluştu.",
      undefined,
      "UNKNOWN_ERROR"
    );
  }
}

/**
 * Getir API'den tüm stokları çeker (opsiyonel - tüm ürünlerin stok bilgisini almak için)
 * @returns Promise<Array<{ barcode: string; quantity: number }> | null>
 */
export async function getAllGetirStocks(): Promise<
  Array<{ barcode: string; quantity: number }> | null
> {
  try {
    const token = await getGetirToken();

    if (!token) {
      throw new GetirApiError(
        "Token bulunamadı. Lütfen Chrome eklentisini kullanarak token ekleyin.",
        undefined,
        "NO_TOKEN"
      );
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);

    try {
      const response = await fetch(
        "https://franchise-api-gateway.getirapi.com/stocks",
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          signal: controller.signal,
        }
      );

      clearTimeout(timeoutId);

      if (response.status === 401) {
        throw new GetirApiError(
          "Token geçersiz. Lütfen Chrome eklentisini kullanarak yeni token ekleyin.",
          401,
          "UNAUTHORIZED"
        );
      }

      if (response.status === 403) {
        throw new GetirApiError(
          "Bu işlem için yetkiniz yok.",
          403,
          "FORBIDDEN"
        );
      }

      if (!response.ok) {
        throw new GetirApiError(
          `API hatası: ${response.status}`,
          response.status,
          "API_ERROR"
        );
      }

      const data = await response.json();

      // Response formatını parse et
      if (Array.isArray(data)) {
        return data
          .filter((item: any) => item.barcode && typeof item.quantity === "number")
          .map((item: any) => ({
            barcode: String(item.barcode),
            quantity: item.quantity,
          }));
      } else if (data && Array.isArray(data.stocks)) {
        return data.stocks
          .filter((item: any) => item.barcode && typeof item.quantity === "number")
          .map((item: any) => ({
            barcode: String(item.barcode),
            quantity: item.quantity,
          }));
      }

      return null;
    } catch (error) {
      clearTimeout(timeoutId);

      if (error instanceof Error && error.name === "AbortError") {
        throw new GetirApiError("İstek zaman aşımına uğradı.", undefined, "TIMEOUT");
      }

      if (error instanceof GetirApiError) {
        throw error;
      }

      throw new GetirApiError(
        "Bağlantı hatası. Lütfen internet bağlantınızı kontrol edin.",
        undefined,
        "NETWORK_ERROR"
      );
    }
  } catch (error) {
    if (error instanceof GetirApiError) {
      throw error;
    }

    console.error("[Getir API] Beklenmeyen hata:", error);
    throw new GetirApiError(
      error instanceof Error ? error.message : "Bilinmeyen hata oluştu.",
      undefined,
      "UNKNOWN_ERROR"
    );
  }
}

