/**
 * Stok takip paneli — Firestore doküman şeması ve tipler
 */

/** Eksik veya fazla ürün tipi */
export type StockItemType = "missing" | "extra";

/** Son iki ay transfer teslimat kontrolü (fazla kaydın üzerinde; kayıt silinince gider). */
export type ExtraInboundCheckKind = "short" | "over" | "ok";

export interface ExtraInboundCheck {
  month: string;
  kind: ExtraInboundCheckKind;
  checkedAt: string;
  shortYmd?: string;
}

/** Firestore'da saklanan stok kalemi (doküman gövdesi) */
export interface StockItem {
  name: string;
  barcode: string;
  quantity: number;
  notes: string;
  type: StockItemType;
  createdAt: string;
  updatedAt?: string; // Son güncellenme tarihi (opsiyonel, sadece güncelleme yapıldığında set edilir)
  imageUrl?: string; // Ürün görseli URL'i (opsiyonel)
  /** Kaydın ait olduğu depo (franchiseWarehouses.ts). Eski kayıtlara göçle Soğukkuyu yazıldı. */
  warehouseId?: string;
  /** Yalnızca fazla kayıtlarda; son iki ay sevkiyat kontrolü. */
  inboundCheck?: ExtraInboundCheck;
}

/** ID ile birlikte stok kalemi (listeleme/okuma için) */
export interface StockItemWithId extends StockItem {
  id: string;
}

/** Koleksiyon adı — projede tutarlı kullanım için */
export const STOCK_ITEMS_COLLECTION = "stock_items";

/** Getir API token tipi */
export type GetirTokenType = "franchise" | "warehouse";

/** Getir API token'ı (Firestore'da saklanan) */
export interface GetirToken {
  token: string; // Bearer token (eyJ...)
  type?: GetirTokenType; // Token tipi: "franchise" (bayi paneli) veya "warehouse" (depo paneli)
  createdAt: string; // ISO string - oluşturulma zamanı
  updatedAt?: string; // ISO string - son güncelleme zamanı
  isValid?: boolean; // Token geçerli mi (opsiyonel, API test sonucu)
  lastUsedAt?: string; // ISO string - son kullanım zamanı (opsiyonel)
}

/** ID ile birlikte Getir token (listeleme/okuma için) */
export interface GetirTokenWithId extends GetirToken {
  id: string;
}

/** Getir token koleksiyon adı — singleton pattern (tek aktif token) */
export const GETIR_TOKEN_COLLECTION = "getir_tokens";

/** Aktif token doküman ID'leri (her tip için ayrı) */
export const ACTIVE_FRANCHISE_TOKEN_DOC_ID = "active_franchise"; // Bayi paneli token'ı
export const ACTIVE_WAREHOUSE_TOKEN_DOC_ID = "active_warehouse"; // Depo paneli token'ı

/** Eski aktif token doküman ID'si (geriye dönük uyumluluk için) */
export const ACTIVE_TOKEN_DOC_ID = "active";

/**
 * Depo paneli token'ı depo başınadır: `active_warehouse_{depoId}`.
 * Eski tek kayıt (`active_warehouse`) yalnızca Soğukkuyu'ya aittir; Soğukkuyu için hâlâ
 * yazılır ve yedek olarak okunur, başka depo asla ona düşmez.
 */
export function warehouseTokenDocId(warehouseId: string): string {
  return `${ACTIVE_WAREHOUSE_TOKEN_DOC_ID}_${warehouseId}`;
}

/** Eski aktif depo ID dokümanı (eklenti Depo Paneli URL'sinden yakalardı); yalnızca eski eklentiler için */
export const ACTIVE_WAREHOUSE_ID_DOC_ID = "active_warehouse_id";

/**
 * Franchise (bayi) stok sorgusu — daima Soğukkuyu.
 * Bostanlı seçimi panel stoğunu henüz değiştirmez (yol haritası Adım 7).
 */
export const FRANCHISE_WAREHOUSE_ID_SOGUKKUYU = "6113e59fbb8549d0f20e65f5";

/** Barkod -> Ürün ID mapping (Firestore'da saklanan) */
export interface BarcodeProductMapping {
  barcode: string; // Ürün barkodu (unique)
  productId: string; // Getir ürün ID'si (MongoDB ObjectId formatında)
  productName?: string; // Ürün adı (opsiyonel, cache için)
  createdAt: string; // ISO string - oluşturulma zamanı
  updatedAt?: string; // ISO string - son güncelleme zamanı
}

/** ID ile birlikte mapping (listeleme/okuma için) */
export interface BarcodeProductMappingWithId extends BarcodeProductMapping {
  id: string;
}

/** Barkod -> Ürün ID mapping koleksiyon adı */
export const BARCODE_PRODUCT_MAPPING_COLLECTION = "barcode_product_mappings";

/** Tedarikçi iade tarihi cache (Firestore'da saklanan) */
export interface SupplierReturnCache {
  barcode: string; // Ürün barkodu (unique)
  days: number; // Kaç gün önceden çıkılacak
  updatedAt: string; // ISO string - son güncelleme zamanı
}

/** ID ile birlikte tedarikçi iade cache kaydı */
export interface SupplierReturnCacheWithId extends SupplierReturnCache {
  id: string;
}

/** Tedarikçi iade cache koleksiyon adı */
export const SUPPLIER_RETURN_CACHE_COLLECTION = "supplier_return_cache";

/** Yaklaşan SKT (Son Kullanma Tarihi) kaydı (Firestore'da saklanan) */
export interface ExpiringProduct {
  barcode: string; // Ürün barkodu
  productName: string; // Ürün adı (cache için)
  expiryDate: string; // SKT tarihi (ISO format: YYYY-MM-DD)
  removalDate: string; // Çıkılması gereken tarih (ISO format: YYYY-MM-DD)
  createdAt: string; // ISO string - oluşturulma zamanı
  updatedAt?: string; // ISO string - son güncelleme zamanı
  isNotified?: boolean; // Opsiyonel: bildirim gösterildi mi?
}

/** ID ile birlikte yaklaşan SKT kaydı */
export interface ExpiringProductWithId extends ExpiringProduct {
  id: string;
}

/** Yaklaşan SKT koleksiyon adı */
export const EXPIRING_PRODUCTS_COLLECTION = "expiring_products";

/**
 * Ürün / stok problemi bildirimi (ÜRÜN YOK / STOK YOK)
 */
export type ProductIssueType = "product_missing" | "stock_missing";

export interface ProductIssueReport {
  barcode: string;
  productName?: string;
  type: ProductIssueType;
  note?: string;
  source?: string;
  createdAt: string;
  telegramSent: boolean;
  telegramError?: string;
}

export interface ProductIssueReportWithId extends ProductIssueReport {
  id: string;
}

export const PRODUCT_ISSUE_REPORTS_COLLECTION = "product_issue_reports";

/** GET /api/products birleşik katalog satırı (`products.json` + Firestore ekleri) */
export interface CatalogProduct {
  name: string;
  barcode: string;
  /** Aynı ürün için alternatif barkodlar (opsiyonel) */
  barcodes?: string[];
  imageUrl?: string;
  productId?: string;
  /** Getir bayi satış fiyatı (ör. stocks API); kuruş değil, TL ondalıklı */
  price?: number;
  /** Canlı fiyatın kataloga yazıldığı an (ISO). Yoksa sayımda bir kez çekilir. */
  priceUpdatedAt?: string;
  /** Depo panelinden tedarikçi iade: kaç gün önceden çıkılacak (expDays.dead) */
  supplierReturnDays?: number;
  /** Bayi panelindeki ana kategori (ör. "Süt Ürünleri") */
  category?: string;
  /** Bayi panelindeki alt kategori (ör. "Yoğurt") */
  subCategory?: string;
  /** Saklama koşulu: "+4" | "-18" | "ambient" */
  storageType?: string;
}

/**
 * Depo / raf etiketinden eklenen katalog satırları (`products.json` ile birleştirilir).
 * Doküman ID: barkodın normalize anahtarı.
 */
export interface SupplementalCatalogProduct {
  name: string;
  barcode: string;
  imageUrl?: string;
  productId?: string;
  price?: number;
  priceUpdatedAt?: string;
  category?: string;
  subCategory?: string;
  storageType?: string;
  source: "warehouse_shelf_label" | "manual_add";
  createdAt: string;
  updatedAt: string;
}

export const SUPPLEMENTAL_CATALOG_PRODUCTS_COLLECTION =
  "supplemental_catalog_products";

