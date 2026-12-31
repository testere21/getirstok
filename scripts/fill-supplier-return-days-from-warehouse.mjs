/**
 * products.json (Soğukkuyu) ve products-bostanli.json için depo panelinden
 * expDays.dead çekip supplierReturnDays yazar.
 *
 *   node --env-file=.env.local scripts/fill-supplier-return-days-from-warehouse.mjs
 *
 *   $env:FORCE="1"          # mevcut değerleri de üzerine yaz (varsayılan: 1)
 *   $env:FORCE="0"          # yalnızca boşları doldur
 *   $env:ONLY="sogukkuyu"   # veya bostanli
 *   $env:DRY_RUN="1"
 *   $env:LIMIT="50"
 *   $env:GETIR_TOKEN="..."  # verilmezse Firestore depo token'ı
 */

import { readFile, writeFile, copyFile } from "fs/promises";
import { join } from "path";
import { initializeApp } from "firebase/app";
import { getFirestore, doc, getDoc } from "firebase/firestore";

const SOGUKKUYU_WAREHOUSE_ID = "6113e59fbb8549d0f20e65f5";
const BOSTANLI_WAREHOUSE_ID = "5dc32dc9734a192200caddfb";
const API_BASE = "https://warehouse-panel-api-gateway.getirapi.com";

const FORCE = process.env.FORCE !== "0" && process.env.FORCE !== "false";
const DRY_RUN = process.env.DRY_RUN === "1" || process.env.DRY_RUN === "true";
const LIMIT = process.env.LIMIT ? parseInt(process.env.LIMIT, 10) : null;
const MS_BETWEEN = Math.max(0, parseInt(process.env.MS_BETWEEN || "120", 10));
const BATCH = Math.max(1, Math.min(20, Number(process.env.BATCH || "20")));
const ONLY = (process.env.ONLY || "both").toLowerCase();

const JOBS = [
  {
    name: "Soğukkuyu",
    warehouseId: SOGUKKUYU_WAREHOUSE_ID,
    file: join(process.cwd(), "data", "products.json"),
    backup: join(process.cwd(), "data", "products.json.bak-before-supplier-return-days"),
  },
  {
    name: "Bostanlı",
    warehouseId: BOSTANLI_WAREHOUSE_ID,
    file: join(process.cwd(), "data", "products-bostanli.json"),
    backup: join(
      process.cwd(),
      "data",
      "products-bostanli.json.bak-before-supplier-return-days"
    ),
  },
].filter((job) => {
  if (ONLY === "sogukkuyu" || ONLY === "soğukkuyu") return job.name === "Soğukkuyu";
  if (ONLY === "bostanli" || ONLY === "bostanlı") return job.name === "Bostanlı";
  return true;
});

function firebaseDb() {
  const config = {
    apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
    authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
    projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
    appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
  };
  if (!config.projectId) return null;
  return getFirestore(initializeApp(config));
}

async function loadWarehouseToken(warehouseId) {
  const fromEnv = (process.env.GETIR_TOKEN || "").trim().replace(/^Bearer\s+/i, "");
  if (fromEnv) return { token: fromEnv, source: "GETIR_TOKEN" };

  const db = firebaseDb();
  if (!db) {
    throw new Error(
      "GETIR_TOKEN yok ve Firebase ayarı yok. `node --env-file=.env.local ...` kullanın."
    );
  }
  const docs = [`active_warehouse_${warehouseId}`];
  if (warehouseId === SOGUKKUYU_WAREHOUSE_ID) docs.push("active_warehouse");
  for (const id of docs) {
    const snap = await getDoc(doc(db, "getir_tokens", id));
    const token = snap.exists() ? String(snap.data()?.token || "").trim() : "";
    if (token) return { token, source: id };
  }
  throw new Error(`${warehouseId} için depo paneli token'ı yok.`);
}

const normalize = (x) => String(x ?? "").trim();

const chunk = (arr, n) => {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const looksLikeProduct = (row) => {
  if (!row || typeof row !== "object") return false;
  const id = itemProductId(row);
  if (/^[a-fA-F0-9]{24}$/.test(id)) return true;
  return Boolean(row.expDays || row.fullName || row.barcodes);
};

const findItemsArray = (root) => {
  const seen = new Set();
  const queue = [root];
  let best = [];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur || typeof cur !== "object") continue;
    if (seen.has(cur)) continue;
    seen.add(cur);
    if (Array.isArray(cur)) {
      const objs = cur.filter((x) => x && typeof x === "object" && !Array.isArray(x));
      const scored = objs.filter(looksLikeProduct);
      if (scored.length > best.length) best = scored.length ? scored : objs;
      continue;
    }
    for (const v of Object.values(cur)) {
      if (v && typeof v === "object") queue.push(v);
    }
  }
  return best;
};

const pickDays = (item) => {
  const v =
    item?.expDays?.dead ??
    item?.expDays?.supplierReturn ??
    item?.supplierReturnDays ??
    item?.supplierReturnDate;
  if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 3650) return v;
  const n = parseInt(String(v ?? ""), 10);
  if (Number.isFinite(n) && n >= 0 && n <= 3650) return n;
  return null;
};

function itemProductId(item) {
  for (const v of [item?.id, item?._id, item?.productId, item?.product?._id, item?.product?.id]) {
    if (typeof v === "string" && /^[a-fA-F0-9]{24}$/.test(v)) return v;
  }
  return "";
}

async function runJob(job) {
  const { token, source } = await loadWarehouseToken(job.warehouseId);
  const authHeader = `Bearer ${token}`;
  console.log(`\n=== ${job.name} token=${source} force=${FORCE} ===`);

  let products;
  try {
    products = JSON.parse(await readFile(job.file, "utf-8"));
  } catch {
    console.log(`Dosya yok, atlandı: ${job.file}`);
    return { name: job.name, skipped: true };
  }
  if (!Array.isArray(products)) throw new Error(`${job.file} array olmalı`);

  const targets = products
    .map((p, idx) => ({ p, idx }))
    .filter(({ p }) => !!p?.productId)
    .filter(({ p }) =>
      FORCE
        ? true
        : p?.supplierReturnDays === undefined || p?.supplierReturnDays === null
    )
    .map(({ p, idx }) => ({ idx, productId: normalize(p.productId) }))
    .filter((x) => x.productId.length > 0);

  const idToIndexes = new Map();
  for (const t of targets) {
    const arr = idToIndexes.get(t.productId) ?? [];
    arr.push(t.idx);
    idToIndexes.set(t.productId, arr);
  }

  let uniqueIds = Array.from(idToIndexes.keys());
  if (LIMIT && Number.isFinite(LIMIT) && LIMIT > 0) {
    uniqueIds = uniqueIds.slice(0, LIMIT);
    for (const pid of Array.from(idToIndexes.keys())) {
      if (!uniqueIds.includes(pid)) idToIndexes.delete(pid);
    }
  }

  console.log(
    `Hedef productId: ${idToIndexes.size} (katalog ${products.length}) batch=${BATCH} dryRun=${DRY_RUN}`
  );

  if (!DRY_RUN) {
    await copyFile(job.file, job.backup).catch(() => null);
    console.log(`Yedek: ${job.backup}`);
  }

  let updated = 0;
  let unchanged = 0;
  let fetched = 0;
  let httpFails = 0;

  for (const part of chunk(uniqueIds, BATCH)) {
    const url = `${API_BASE}/warehouse/${job.warehouseId}/products?offset=0&limit=${BATCH}`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: authHeader,
        countrycode: "TR",
        language: "tr",
        "x-requester-client": "warehouse-panel-frontend",
      },
      body: JSON.stringify({ productIds: part }),
    });

    const text = await res.text().catch(() => "");
    if (!res.ok) {
      httpFails += 1;
      console.error(`API ${res.status} ${job.name}: ${text.slice(0, 200)}`);
      if (res.status === 401 || res.status === 403) {
        return {
          name: job.name,
          error: `token geçersiz (${res.status}). ${job.name} depo panelini açıp eklentiyi yenileyin.`,
          updated: 0,
          remaining: idToIndexes.size,
        };
      }
      if (MS_BETWEEN) await sleep(MS_BETWEEN);
      continue;
    }

    const data = text ? JSON.parse(text) : null;
    const items = findItemsArray(data);
    fetched += part.length;
    const seen = new Set();

    for (const item of items) {
      const pid = itemProductId(item);
      if (!pid || !idToIndexes.has(pid)) continue;
      seen.add(pid);
      const days = pickDays(item);
      if (days === null) continue;
      for (const idx of idToIndexes.get(pid)) {
        const p = products[idx];
        if (!p) continue;
        if (p.supplierReturnDays === days) {
          unchanged += 1;
        } else {
          p.supplierReturnDays = days;
          updated += 1;
        }
      }
      idToIndexes.delete(pid);
    }

    if (fetched % 400 < BATCH || idToIndexes.size === 0) {
      console.log(
        `${job.name} fetched=${fetched} updated=${updated} same=${unchanged} remaining=${idToIndexes.size}`
      );
    }

    if (MS_BETWEEN) await sleep(MS_BETWEEN);
  }

  if (!DRY_RUN) {
    await writeFile(job.file, JSON.stringify(products, null, 2), "utf-8");
    console.log(`Kaydedildi: ${job.file}`);
  }

  const remaining = Array.from(idToIndexes.keys());
  if (remaining.length > 0 && !DRY_RUN) {
    const unresolvedPath = join(
      process.cwd(),
      "scripts",
      `unresolved-supplier-return-days-${job.name.toLowerCase()}.json`
    );
    await writeFile(
      unresolvedPath,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          warehouseId: job.warehouseId,
          remainingCount: remaining.length,
          remainingProductIds: remaining,
        },
        null,
        2
      ),
      "utf-8"
    );
    console.log(`Çözümlenemeyen: ${unresolvedPath} (${remaining.length})`);
  }

  return {
    name: job.name,
    updated,
    unchanged,
    remaining: remaining.length,
    httpFails,
    fetched,
  };
}

console.log(`FORCE=${FORCE} ONLY=${ONLY} DRY_RUN=${DRY_RUN}`);
const summaries = [];
for (const job of JOBS) {
  summaries.push(await runJob(job));
}
console.log("\nÖzet", summaries);
