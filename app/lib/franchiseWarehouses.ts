/**
 * Panelin çalıştığı depolar (DPS raporlarındaki `warehouse_ids` ve "depo adı" ile aynı).
 * Ana ekran / eksik-fazla / depo seçici: yalnızca Soğukkuyu + Bostanlı.
 * İstatistik (toplayıcı / DPS / kurye CDI) ayrıca Ulupark'ı da gösterir (`PICKER_STATS_WAREHOUSES`).
 */

export interface FranchiseWarehouse {
  id: string;
  name: string;
}

export const SOGUKKUYU_WAREHOUSE_ID = "6113e59fbb8549d0f20e65f5";
export const BOSTANLI_WAREHOUSE_ID = "5dc32dc9734a192200caddfb";
export const ULUPARK_WAREHOUSE_ID = "60b4d307df4c67250e096bfb";

export const FRANCHISE_WAREHOUSES: readonly FranchiseWarehouse[] = [
  { id: SOGUKKUYU_WAREHOUSE_ID, name: "Soğukkuyu" },
  { id: BOSTANLI_WAREHOUSE_ID, name: "Bostanlı" },
];

export const FRANCHISE_WAREHOUSE_IDS: readonly string[] = FRANCHISE_WAREHOUSES.map((w) => w.id);

/**
 * İstatistik sekmeleri (toplayıcı / DPS / kurye CDI / sorunlu) + senkron / yönetim.
 * Ana panel seçicisine Ulupark eklenmez; burada raporlar için tutulur.
 */
export const PICKER_STATS_WAREHOUSES: readonly FranchiseWarehouse[] = [
  ...FRANCHISE_WAREHOUSES,
  { id: ULUPARK_WAREHOUSE_ID, name: "Ulupark" },
];

export const PICKER_STATS_WAREHOUSE_IDS: readonly string[] = PICKER_STATS_WAREHOUSES.map((w) => w.id);

/** Seçili deponun tarayıcıda (`localStorage`) tutulduğu anahtar; sunucu bileşenleri de okuyabilsin diye burada */
export const SELECTED_WAREHOUSE_STORAGE_KEY = "getirstok.warehouse";

/** Panelde açılışta seçili gelen depo */
export const DEFAULT_PANEL_WAREHOUSE_ID = SOGUKKUYU_WAREHOUSE_ID;

export function isFranchiseWarehouseId(id: string): boolean {
  return FRANCHISE_WAREHOUSE_IDS.includes(id);
}

export function isPickerStatsWarehouseId(id: string): boolean {
  return PICKER_STATS_WAREHOUSE_IDS.includes(id);
}

/** Soğukkuyu ↔ Bostanlı. Panelde olmayan depo için null. */
export function peerFranchiseWarehouseId(id: string | null | undefined): string | null {
  if (id === SOGUKKUYU_WAREHOUSE_ID) return BOSTANLI_WAREHOUSE_ID;
  if (id === BOSTANLI_WAREHOUSE_ID) return SOGUKKUYU_WAREHOUSE_ID;
  return null;
}

export function warehouseName(id: string | null | undefined): string {
  return (
    PICKER_STATS_WAREHOUSES.find((w) => w.id === id)?.name ??
    FRANCHISE_WAREHOUSES.find((w) => w.id === id)?.name ??
    "Bilinmeyen depo"
  );
}

/**
 * Bildirim metninin başına eklenecek depo etiketi. Varsayılan depo (Soğukkuyu) için boş döner:
 * mevcut mesajlar aynı kalır, yalnızca diğer depodan gelen bildirimler "📍 Depo: …" ile başlar.
 */
export function warehouseLabelPrefix(warehouseId: string | null | undefined): string {
  if (!warehouseId || warehouseId === DEFAULT_PANEL_WAREHOUSE_ID || !isFranchiseWarehouseId(warehouseId)) return "";
  return `📍 Depo: ${warehouseName(warehouseId)}\n`;
}

/**
 * İstekten gelen depo kimliğini doğrular (API uçları için).
 * - verilmemiş/boş → varsayılan depo (depo bilmeyen eski istemciler Soğukkuyu'dur)
 * - panelde olan depo → o depo
 * - başka her şey → `null` (istek reddedilmeli; başka depoya sessizce düşmez)
 */
export function resolvePanelWarehouseId(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return DEFAULT_PANEL_WAREHOUSE_ID;
  return typeof value === "string" && isFranchiseWarehouseId(value) ? value : null;
}

/**
 * İstatistik / DPS uçları için: Soğukkuyu + Bostanlı + Ulupark.
 * Boş değer varsayılan depoya (Soğukkuyu) düşer; tanınmayan id `null`.
 */
export function resolvePickerStatsWarehouseId(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return DEFAULT_PANEL_WAREHOUSE_ID;
  return typeof value === "string" && isPickerStatsWarehouseId(value) ? value : null;
}

/**
 * Yazma/aksiyon uçları için (sayım açma gibi): depo AÇIKÇA verilmek zorunda.
 * `resolvePanelWarehouseId`'den farkı: boş/eksik değer Soğukkuyu'ya düşmez, `null` döner.
 * Böylece depo bilgisi kaybolan bir istek yanlışlıkla Soğukkuyu'da işlem açamaz.
 */
export function requireExplicitWarehouseId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return isFranchiseWarehouseId(value) ? value : null;
}

/** Kayıtlı/bozuk bir değeri geçerli depo kimliğine çevirir; tanınmayan değer varsayılan depoya düşer */
export function normalizeWarehouseId(value: unknown): string {
  return typeof value === "string" && isFranchiseWarehouseId(value) ? value : DEFAULT_PANEL_WAREHOUSE_ID;
}
