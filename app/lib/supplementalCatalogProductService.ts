/**
 * Firestore `supplemental_catalog_products` ↔ panel `CatalogProduct` birleştirmesi.
 */

import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
} from "firebase/firestore";
import { db } from "./firebase";
import {
  SUPPLEMENTAL_CATALOG_PRODUCTS_COLLECTION,
  type CatalogProduct,
  type SupplementalCatalogProduct,
} from "./types";

export function normalizeCatalogBarcodeKey(barcode: string): string {
  return barcode.trim().replace(/\s/g, "");
}

function supplementalDocToCatalogProduct(
  data: SupplementalCatalogProduct
): CatalogProduct {
  // Boş alanlar objede hiç bulunmamalı: `mergeProductsJsonWithSupplemental`
  // spread ile birleştiriyor, `undefined` bir alan `products.json`'daki dolu
  // değerin üzerine yazıp siler.
  const out: CatalogProduct = {
    name: data.name,
    barcode: data.barcode,
  };
  if (data.imageUrl) out.imageUrl = data.imageUrl;
  if (data.productId) out.productId = data.productId;
  if (typeof data.price === "number" && Number.isFinite(data.price)) {
    out.price = data.price;
  }
  if (typeof data.priceUpdatedAt === "string" && data.priceUpdatedAt.trim()) {
    out.priceUpdatedAt = data.priceUpdatedAt.trim();
  }
  if (data.category) out.category = data.category;
  if (data.subCategory) out.subCategory = data.subCategory;
  if (data.storageType) out.storageType = data.storageType;
  return out;
}

export async function fetchAllSupplementalCatalogAsCatalogProducts(): Promise<
  CatalogProduct[]
> {
  const ref = collection(db, SUPPLEMENTAL_CATALOG_PRODUCTS_COLLECTION);
  const snap = await getDocs(ref);
  const out: CatalogProduct[] = [];
  snap.forEach((d) => {
    const data = d.data() as SupplementalCatalogProduct;
    if (data?.barcode && data?.name) {
      out.push(supplementalDocToCatalogProduct(data));
    }
  });
  return out;
}

/**
 * Aynı barkotta Firestore ek kaydı `products.json` satırının üzerine yazar.
 */
export function mergeProductsJsonWithSupplemental(
  jsonProducts: CatalogProduct[],
  supplemental: CatalogProduct[]
): CatalogProduct[] {
  const map = new Map<string, CatalogProduct>();

  for (const p of jsonProducts) {
    const k = normalizeCatalogBarcodeKey(p.barcode);
    if (!k) continue;
    map.set(k, { ...p });
  }

  for (const s of supplemental) {
    const k = normalizeCatalogBarcodeKey(s.barcode);
    if (!k) continue;
    const prev = map.get(k);
    map.set(k, prev ? { ...prev, ...s } : { ...s });
  }

  return Array.from(map.values());
}

export async function upsertSupplementalCatalogProduct(
  product: CatalogProduct,
  source: SupplementalCatalogProduct["source"] = "warehouse_shelf_label"
): Promise<void> {
  const key = normalizeCatalogBarcodeKey(product.barcode);
  if (!key || key.length < 6) {
    throw new Error("upsertSupplementalCatalogProduct: geçersiz barkod");
  }

  const ref = doc(db, SUPPLEMENTAL_CATALOG_PRODUCTS_COLLECTION, key);
  const existing = await getDoc(ref);
  const now = new Date().toISOString();
  const prev = existing.exists()
    ? (existing.data() as SupplementalCatalogProduct)
    : null;

  const payload: Record<string, unknown> = {
    name: product.name.trim(),
    barcode: product.barcode.trim(),
    source: prev?.source ?? source,
    createdAt: prev?.createdAt ?? now,
    updatedAt: now,
  };
  const imageUrl = product.imageUrl?.trim();
  if (imageUrl) payload.imageUrl = imageUrl;
  const productId = product.productId?.trim();
  if (productId) payload.productId = productId;
  if (typeof product.price === "number" && Number.isFinite(product.price)) {
    payload.price = product.price;
    if (typeof product.priceUpdatedAt === "string" && product.priceUpdatedAt.trim()) {
      payload.priceUpdatedAt = product.priceUpdatedAt.trim();
    } else if (prev?.price !== product.price) {
      payload.priceUpdatedAt = now;
    }
  }
  const category = product.category?.trim();
  if (category) payload.category = category;
  const subCategory = product.subCategory?.trim();
  if (subCategory) payload.subCategory = subCategory;
  const storageType = product.storageType?.trim();
  if (storageType) payload.storageType = storageType;

  await setDoc(ref, payload, { merge: true });
}
