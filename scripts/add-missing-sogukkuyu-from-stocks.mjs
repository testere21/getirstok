/**
 * Soğukkuyu bayi stoğunu tarar; products.json ve Firestore ek kataloğunda
 * olmayanları products.json'a EKLER. Aynı ürün Bostanlı ekstra dosyasında varsa
 * oradan silinir (çift kayıt olmasın).
 *
 *   node --env-file=.env.local scripts/add-missing-sogukkuyu-from-stocks.mjs
 *   DRY_RUN=1  yazmadan rapor
 */
import { readFile, writeFile, rename } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { initializeApp } from "firebase/app";
import { getFirestore, doc, getDoc, collection, getDocs } from "firebase/firestore";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MAIN_PATH = join(ROOT, "data", "products.json");
const BOSTANLI_PATH = join(ROOT, "data", "products-bostanli.json");
const REPORT_PATH = join(ROOT, "scripts", "_sogukkuyu-added-missing.json");

const SOGUKKUYU_WAREHOUSE_ID = "6113e59fbb8549d0f20e65f5";
const FILTER_URL = "https://warehouse-panel-api-gateway.getirapi.com/v3/products/filter";
const STOCKS_URL = "https://franchise-api-gateway.getirapi.com/stocks";

const DRY_RUN = process.env.DRY_RUN === "1" || process.env.DRY_RUN === "true";
const MS_BETWEEN = Math.max(0, parseInt(process.env.MS_BETWEEN || "80", 10));
const OBJECT_ID_RE = /^[a-f0-9]{24}$/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...args) => process.stdout.write(args.map(String).join(" ") + "\n");
const normBarcode = (x) => String(x ?? "").trim().replace(/\s+/g, "");

function pickTr(obj) {
  if (typeof obj === "string") return obj.trim();
  if (!obj || typeof obj !== "object") return "";
  for (const k of ["tr", "en"]) {
    if (typeof obj[k] === "string" && obj[k].trim()) return obj[k].trim();
  }
  return "";
}

function normalizePrice(v) {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > 1_000_000) return undefined;
  return Math.round(v * 100) / 100;
}

function barcodesOfStock(row) {
  const out = [];
  const pk = row?.packagingInfo;
  if (pk && typeof pk === "object") {
    for (const key of Object.keys(pk)) {
      if (key === "pickingType") continue;
      const list = pk[key]?.barcodes;
      if (!Array.isArray(list)) continue;
      for (const b of list) {
        const n = normBarcode(b);
        if (n && !out.includes(n)) out.push(n);
      }
    }
  }
  return out;
}

function barcodesOfAny(row) {
  const out = [];
  const add = (b) => {
    const n = normBarcode(b);
    if (n && !out.includes(n)) out.push(n);
  };
  if (Array.isArray(row?.barcodes)) row.barcodes.forEach(add);
  barcodesOfStock(row).forEach(add);
  add(row?.barcode);
  return out;
}

const db = getFirestore(
  initializeApp({
    apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
    authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
    projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
    appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
  })
);

async function loadToken(docId) {
  const snap = await getDoc(doc(db, "getir_tokens", docId));
  return String(snap.data()?.token || "").trim();
}

const whToken =
  (process.env.GETIR_TOKEN || "").trim().replace(/^bearer\s+/i, "") ||
  (await loadToken(`active_warehouse_${SOGUKKUYU_WAREHOUSE_ID}`)) ||
  (await loadToken("active_warehouse"));
const franchiseToken = (await loadToken("active_franchise")) || "";

const whHeaders = {
  Authorization: `Bearer ${whToken}`,
  "Content-Type": "application/json",
  countrycode: "TR",
  language: "tr",
  "x-requester-client": "warehouse-panel-frontend",
};

async function fetchJson(url, headers, body, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const json = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, json };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFilterByIds(ids) {
  if (!whToken) return [];
  try {
    const { ok, json } = await fetchJson(`${FILTER_URL}?offset=0&limit=${Math.min(200, ids.length)}`, whHeaders, {
      fields: "id _id barcodes fullName picURL",
      includeDefaultFields: false,
      status: [0, 1, 2, 3, 4],
      language: "tr",
      productIds: ids,
    });
    if (!ok) return [];
    const items = json?.data?.products || json?.data?.data?.products || [];
    return Array.isArray(items) ? items : [];
  } catch (err) {
    log(`v3 filter timeout/hata: ${err.message || err}`);
    return [];
  }
}

function noteKnown(p, knownIds, knownBarcodes) {
  if (p?.productId) knownIds.add(String(p.productId).trim());
  for (const b of [p?.barcode, ...(Array.isArray(p?.barcodes) ? p.barcodes : [])]) {
    const n = normBarcode(b);
    if (n) knownBarcodes.add(n);
  }
}

function toCatalogProduct(row, extra = {}) {
  const productId = String(row?.id || row?._id || extra.productId || "").trim();
  const name = pickTr(row.fullName) || pickTr(row.name) || pickTr(extra.fullName) || pickTr(extra.name);
  const barcodes = barcodesOfAny(extra).length ? barcodesOfAny(extra) : barcodesOfAny(row);
  if (!OBJECT_ID_RE.test(productId) || !name || barcodes.length === 0) return null;
  const product = { name, barcode: barcodes[0] };
  const pic = pickTr(row.picURL || extra.picURL).replace(/\?.*$/, "").replace(/^http:/, "https:");
  if (pic) product.imageUrl = pic;
  product.productId = productId;
  const price = normalizePrice(extra.price ?? row.price);
  if (price !== undefined) product.price = price;
  product.barcodes = barcodes;
  const srd = row?.expDays?.dead ?? extra?.expDays?.dead;
  if (typeof srd === "number" && Number.isFinite(srd) && srd >= 0 && srd <= 3650) {
    product.supplierReturnDays = srd;
  }
  const category = pickTr(extra.category?.name) || pickTr(row.category?.name) || pickTr(extra.category);
  if (category) product.category = category;
  const subCategory = pickTr(extra.subCategory?.name) || pickTr(row.subCategory?.name) || pickTr(extra.subCategory);
  if (subCategory) product.subCategory = subCategory;
  const storageType = String(row.storageType || extra.storageType || "").trim();
  if (storageType) product.storageType = storageType;
  return product;
}

const main = JSON.parse(await readFile(MAIN_PATH, "utf-8"));
let bostanli = [];
try {
  bostanli = JSON.parse(await readFile(BOSTANLI_PATH, "utf-8"));
} catch {
  bostanli = [];
}
if (!Array.isArray(main) || !Array.isArray(bostanli)) throw new Error("katalog array olmalı");

const knownIds = new Set();
const knownBarcodes = new Set();
main.forEach((p) => noteKnown(p, knownIds, knownBarcodes));
const supp = await getDocs(collection(db, "supplemental_catalog_products"));
supp.forEach((d) => noteKnown(d.data(), knownIds, knownBarcodes));
log(`Katalog: products.json ${main.length} + ek ${supp.size} | unique id ${knownIds.size}`);

async function fetchFranchisePage(offset) {
  if (!franchiseToken) throw new Error("Bayi token yok (getir_tokens/active_franchise)");
  const { ok, status, json } = await fetchJson(
    `${STOCKS_URL}?limit=100&offset=${offset}`,
    {
      Authorization: `Bearer ${franchiseToken}`,
      "Content-Type": "application/json",
    },
    { warehouseIds: [SOGUKKUYU_WAREHOUSE_ID], sort: { available: 1 } }
  );
  if (!ok) throw new Error(`stocks HTTP ${status} offset=${offset}`);
  return json;
}

if (!franchiseToken) {
  log("Bayi token yok. Bayi panelini açıp tekrar deneyin.");
  process.exit(1);
}

const stockFirst = await fetchFranchisePage(0);
const stockTotal = typeof stockFirst.total === "number" ? stockFirst.total : 0;
const stockRows = [...(stockFirst.data || [])];
for (let offset = 100; offset < stockTotal; offset += 100) {
  await sleep(MS_BETWEEN);
  stockRows.push(...((await fetchFranchisePage(offset)).data || []));
  if (offset % 500 === 0) log(`Bayi stok taranıyor: ${stockRows.length} / ${stockTotal}`);
}
log(`Soğukkuyu bayi stok satırı: ${stockRows.length} / bildirilen ${stockTotal}`);
if (stockTotal === 0 || stockRows.length < stockTotal * 0.98) {
  log("Bayi stok taraması eksik kaldı; dosya yazılmadı.");
  process.exit(1);
}

const missingRows = [];
const seenMissing = new Set();
for (const row of stockRows) {
  const id = String(row?.product || row?.productId || row?.id || row?._id || "").trim();
  const alreadyBarcode = barcodesOfAny(row).some((b) => knownBarcodes.has(b));
  if (!OBJECT_ID_RE.test(id) || knownIds.has(id) || alreadyBarcode || seenMissing.has(id)) continue;
  seenMissing.add(id);
  missingRows.push({ ...row, id });
}
log(`Panelde olmayan (productId): ${missingRows.length}`);

if (missingRows.length === 0) {
  log("Eklenecek yeni ürün yok.");
  process.exit(0);
}

const needBarcode = missingRows.filter((r) => barcodesOfAny(r).length === 0).map((r) => r.id);
const filterById = new Map();
if (whToken && needBarcode.length) {
  log(`Barkodsuz, v3 filter: ${needBarcode.length}`);
  for (let i = 0; i < needBarcode.length; i += 50) {
    const part = needBarcode.slice(i, i + 50);
    await sleep(MS_BETWEEN);
    for (const row of await fetchFilterByIds(part)) {
      const id = String(row?.id || row?._id || "").trim();
      if (OBJECT_ID_RE.test(id)) filterById.set(id, row);
    }
  }
  log(`v3 filter detayı: ${filterById.size}`);
}

const added = [];
const skipped = [];
const seenIds = new Set(knownIds);
const seenBarcodes = new Set(knownBarcodes);

for (const row of missingRows) {
  const id = String(row.id || row._id).trim();
  const filter = filterById.get(id) || {};
  const p = toCatalogProduct(row, { ...filter, ...row });
  if (!p) {
    skipped.push({
      productId: id,
      name: pickTr(row.fullName) || pickTr(row.name),
      reason: "barkod/ad yok",
    });
    continue;
  }
  if (seenIds.has(p.productId) || p.barcodes.some((b) => seenBarcodes.has(b))) {
    skipped.push({ productId: p.productId, name: p.name, reason: "katalogda barkod/id var" });
    continue;
  }
  seenIds.add(p.productId);
  p.barcodes.forEach((b) => seenBarcodes.add(b));
  added.push(p);
}

added.sort((a, b) => a.name.localeCompare(b.name, "tr"));
log(`Eklenecek: ${added.length} | atlanan: ${skipped.length}`);
if (added.length) {
  log("Örnek:", added.slice(0, 8).map((p) => `${p.name} (${p.barcode})`).join(" | "));
}

const addedIds = new Set(added.map((p) => p.productId));
const addedBarcodes = new Set(added.flatMap((p) => p.barcodes || [p.barcode]));
const bostanliKept = bostanli.filter((p) => {
  if (p?.productId && addedIds.has(String(p.productId).trim())) return false;
  const barcodes = [p?.barcode, ...(Array.isArray(p?.barcodes) ? p.barcodes : [])].map(normBarcode);
  return !barcodes.some((b) => b && addedBarcodes.has(b));
});
const removedFromBostanli = bostanli.length - bostanliKept.length;

await writeFile(
  REPORT_PATH,
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      stockTotal,
      missingById: missingRows.length,
      added: added.length,
      removedFromBostanli,
      skipped,
      products: added.map((p) => ({ productId: p.productId, name: p.name, barcode: p.barcode })),
    },
    null,
    2
  ) + "\n",
  "utf-8"
);

if (DRY_RUN) {
  log("DRY_RUN: dosya yazılmadı.");
  process.exit(0);
}

if (added.length === 0) {
  log("Barkodlu yeni ürün yok; products.json değişmedi.");
  process.exit(0);
}

const merged = [...main, ...added];
merged.sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "tr"));
const tmp = `${MAIN_PATH}.tmp`;
await writeFile(tmp, JSON.stringify(merged, null, 2) + "\n", "utf-8");
await rename(tmp, MAIN_PATH);
log(`Yazıldı: data/products.json (${main.length} + ${added.length} = ${merged.length})`);

if (removedFromBostanli > 0) {
  const tmpB = `${BOSTANLI_PATH}.tmp`;
  await writeFile(tmpB, JSON.stringify(bostanliKept, null, 2) + "\n", "utf-8");
  await rename(tmpB, BOSTANLI_PATH);
  log(`Bostanlı ekstra güncellendi: ${bostanli.length} → ${bostanliKept.length} (−${removedFromBostanli} çift)`);
}

process.exit(0);
