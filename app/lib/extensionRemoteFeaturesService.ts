/**
 * Eklenti özellikleri — panelden (hebele) uzaktan Açık/Kapalı.
 * Tek doküman: `extension_remote_features/all` → `{ warehouses: { [depoId]: { [özellik]: boolean } } }`
 *
 * Anahtar varsa eklenti onu zorunlu kullanır; yoksa yerel ayar / depo varsayılanı geçerli.
 */
import { doc, getDoc, setDoc } from "firebase/firestore";
import { db } from "./firebase";
import {
  PICKER_STATS_WAREHOUSE_IDS,
  isPickerStatsWarehouseId,
} from "./franchiseWarehouses";

const COLLECTION = "extension_remote_features";
const DOC_ID = "all";

/** Panel + eklenti uzaktan kontrol edebileceği özellikler (eklenti popup sırasına yakın) */
export const REMOTE_FEATURE_KEYS = [
  "barcodeSearch",
  "panelSearch",
  "showProductStock",
  "findInProductList",
  "findInShelfLabel",
  "picking",
  "boardSearch",
  "bakery",
] as const;

export type RemoteFeatureKey = (typeof REMOTE_FEATURE_KEYS)[number];

export const REMOTE_FEATURE_LABELS: Record<RemoteFeatureKey, string> = {
  barcodeSearch: "Barkodları göster",
  panelSearch: "Panelde ara (adet yanı ok)",
  showProductStock: "Stok butonu",
  findInProductList: "Bul (liste → raf → Barkodist)",
  findInShelfLabel: "Raf etiketinde bul",
  picking: "Toplama (TM + hazırlandı otomatik)",
  boardSearch: "Ana ekranda paket arama kutusu",
  bakery: "Pişirme önerileri (rozet ve ses)",
};

export type WarehouseRemoteFeatures = Partial<Record<RemoteFeatureKey, boolean>>;

/** depoId → özellik → açık/kapalı */
export type ExtensionRemoteFeaturesMap = Record<string, WarehouseRemoteFeatures>;

function ref() {
  return doc(db, COLLECTION, DOC_ID);
}

export function isRemoteFeatureKey(value: string): value is RemoteFeatureKey {
  return (REMOTE_FEATURE_KEYS as readonly string[]).includes(value);
}

function sanitizeWarehouseFeatures(raw: unknown): WarehouseRemoteFeatures {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: WarehouseRemoteFeatures = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (isRemoteFeatureKey(key) && typeof value === "boolean") {
      out[key] = value;
    }
  }
  return out;
}

function sanitizeMap(raw: unknown): ExtensionRemoteFeaturesMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: ExtensionRemoteFeaturesMap = {};
  for (const [warehouseId, features] of Object.entries(raw as Record<string, unknown>)) {
    if (!isPickerStatsWarehouseId(warehouseId)) continue;
    const cleaned = sanitizeWarehouseFeatures(features);
    if (Object.keys(cleaned).length > 0) out[warehouseId] = cleaned;
  }
  return out;
}

/** Boş depolar için varsayılan: tüm uzaktan özellikler açık (yerel davranışı bozmaz; anahtar yazılmaz) */
export function emptyRemoteFeaturesMap(): ExtensionRemoteFeaturesMap {
  const out: ExtensionRemoteFeaturesMap = {};
  for (const id of PICKER_STATS_WAREHOUSE_IDS) out[id] = {};
  return out;
}

export async function readExtensionRemoteFeatures(): Promise<ExtensionRemoteFeaturesMap> {
  const snap = await getDoc(ref());
  if (!snap.exists()) return emptyRemoteFeaturesMap();
  const data = snap.data();
  const map = sanitizeMap(data?.warehouses);
  // Panel üç depoyu da göstersin (Soğukkuyu, Bostanlı, Ulupark)
  for (const id of PICKER_STATS_WAREHOUSE_IDS) {
    if (!map[id]) map[id] = {};
  }
  return map;
}

/**
 * Tüm haritayı yazar (panel kaydet).
 * Bilinmeyen depo / özellik yok sayılır.
 */
export async function writeExtensionRemoteFeatures(
  warehouses: ExtensionRemoteFeaturesMap
): Promise<ExtensionRemoteFeaturesMap> {
  const cleaned = sanitizeMap(warehouses);
  for (const id of PICKER_STATS_WAREHOUSE_IDS) {
    if (!cleaned[id]) cleaned[id] = {};
  }
  await setDoc(
    ref(),
    {
      warehouses: cleaned,
      updatedAt: new Date().toISOString(),
    },
    { merge: false }
  );
  return cleaned;
}
