/**
 * Eklenti özellik kullanım sayaçları (bugün + son kullanım).
 * Tek doküman: `extension_feature_usage/all`
 *
 * Anahtarlar `REMOTE_FEATURE_KEYS` ile aynı; gün değişince countToday sıfırlanır.
 */
import { doc, getDoc, runTransaction } from "firebase/firestore";
import { db } from "./firebase";
import {
  PICKER_STATS_WAREHOUSE_IDS,
  isPickerStatsWarehouseId,
} from "./franchiseWarehouses";
import {
  REMOTE_FEATURE_KEYS,
  isRemoteFeatureKey,
  type RemoteFeatureKey,
} from "./extensionRemoteFeaturesService";

const COLLECTION = "extension_feature_usage";
const DOC_ID = "all";

export type FeatureUsageStat = {
  countToday: number;
  lastAt: string | null;
  day: string;
};

export type WarehouseFeatureUsage = Partial<Record<RemoteFeatureKey, FeatureUsageStat>>;

export type ExtensionFeatureUsageMap = Record<string, {
  features: WarehouseFeatureUsage;
  updatedAt?: string;
}>;

function ref() {
  return doc(db, COLLECTION, DOC_ID);
}

/** Avrupa/İstanbul takvim günü YYYY-MM-DD */
export function usageDayKey(date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Istanbul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function emptyStat(day: string): FeatureUsageStat {
  return { countToday: 0, lastAt: null, day };
}

function sanitizeStat(raw: unknown, today: string): FeatureUsageStat | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const day = typeof o.day === "string" ? o.day : today;
  const countRaw = typeof o.countToday === "number" ? o.countToday : 0;
  const countToday = day === today ? Math.max(0, Math.floor(countRaw)) : 0;
  const lastAt = typeof o.lastAt === "string" ? o.lastAt : null;
  return { countToday, lastAt, day: day === today ? day : today };
}

function sanitizeWarehouse(raw: unknown, today: string): WarehouseFeatureUsage {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const featuresRaw =
    obj.features && typeof obj.features === "object" && !Array.isArray(obj.features)
      ? (obj.features as Record<string, unknown>)
      : obj;
  const out: WarehouseFeatureUsage = {};
  for (const key of REMOTE_FEATURE_KEYS) {
    const stat = sanitizeStat(featuresRaw[key], today);
    if (stat && (stat.countToday > 0 || stat.lastAt)) out[key] = stat;
  }
  return out;
}

export function emptyFeatureUsageMap(): ExtensionFeatureUsageMap {
  const out: ExtensionFeatureUsageMap = {};
  for (const id of PICKER_STATS_WAREHOUSE_IDS) {
    out[id] = { features: {} };
  }
  return out;
}

export async function readExtensionFeatureUsage(): Promise<ExtensionFeatureUsageMap> {
  const today = usageDayKey();
  const snap = await getDoc(ref());
  const out = emptyFeatureUsageMap();
  if (!snap.exists()) return out;
  const warehouses = snap.data()?.warehouses;
  if (!warehouses || typeof warehouses !== "object") return out;
  for (const id of PICKER_STATS_WAREHOUSE_IDS) {
    const wh = (warehouses as Record<string, unknown>)[id];
    out[id] = {
      features: sanitizeWarehouse(wh, today),
      updatedAt: typeof (wh as { updatedAt?: unknown })?.updatedAt === "string"
        ? (wh as { updatedAt: string }).updatedAt
        : undefined,
    };
  }
  return out;
}

export type FeatureUsageIncrements = Partial<Record<RemoteFeatureKey, number>>;

/**
 * Depo için sayaçları artırır. Gün değişmişse countToday yeni günden başlar.
 */
export async function incrementExtensionFeatureUsage(
  warehouseId: string,
  increments: FeatureUsageIncrements
): Promise<ExtensionFeatureUsageMap> {
  if (!isPickerStatsWarehouseId(warehouseId)) {
    throw new Error("Geçersiz depo.");
  }

  const cleaned: FeatureUsageIncrements = {};
  for (const [key, value] of Object.entries(increments || {})) {
    if (!isRemoteFeatureKey(key)) continue;
    const n = typeof value === "number" ? Math.floor(value) : 0;
    if (n > 0) cleaned[key] = n;
  }
  if (Object.keys(cleaned).length === 0) {
    return readExtensionFeatureUsage();
  }

  const today = usageDayKey();
  const nowIso = new Date().toISOString();

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref());
    const prevAll =
      snap.exists() && snap.data()?.warehouses && typeof snap.data()?.warehouses === "object"
        ? (snap.data()!.warehouses as Record<string, unknown>)
        : {};

    const prevWh = prevAll[warehouseId];
    const prevFeatures = sanitizeWarehouse(prevWh, today);
    const nextFeatures: WarehouseFeatureUsage = { ...prevFeatures };

    for (const [key, add] of Object.entries(cleaned) as [RemoteFeatureKey, number][]) {
      const prev = nextFeatures[key] || emptyStat(today);
      const base = prev.day === today ? prev.countToday : 0;
      nextFeatures[key] = {
        countToday: base + add,
        lastAt: nowIso,
        day: today,
      };
    }

    tx.set(
      ref(),
      {
        warehouses: {
          ...prevAll,
          [warehouseId]: {
            features: nextFeatures,
            updatedAt: nowIso,
          },
        },
        updatedAt: nowIso,
      },
      { merge: true }
    );
  });

  return readExtensionFeatureUsage();
}
