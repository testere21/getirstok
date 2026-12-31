// warehouse.getir.com MAIN world — depo panelinin API yanıtlarını yakalar (pişirme verisi,
// giriş/yenileme token'ı, sevkiyat). Hangisinin kullanılacağına içerik betiği depoya göre karar verir.
(function () {
  function publish(url, json) {
    publishHeatingEstimations(url, json);
  }

  // Pişirme Önerileri sayfasının verisi (dilim başına öneri + Raf/Donuk stokları).
  // Cevap içerik betiği hazır olmadan gelebildiği için sessionStorage'a da yazılır.
  function publishHeatingEstimations(url, json) {
    if (!/\/heating-estimations(\?|$)/.test(String(url || ""))) return;
    if (!json || !Array.isArray(json.data)) return;
    lastHeatingAt = Date.now();
    try {
      sessionStorage.setItem("getirstok.heatingEstimations", JSON.stringify(json));
    } catch {
      /* depolama dolu / kapalı */
    }
    window.postMessage({ source: "getirstok-heating-estimations", json }, window.location.origin);
  }

  // Keycloak token endpoint'i: hem giriş hem yenileme cevapları buradan geçer
  function isOidcTokenUrl(url) {
    return /\/protocol\/openid-connect\/token(\?|$)/.test(String(url || ""));
  }

  function publishOidcToken(url, json) {
    if (!json || typeof json !== "object") return;
    if (typeof json.access_token !== "string") return;
    if (typeof json.refresh_token !== "string") return;
    window.postMessage(
      {
        source: "getirstok-oidc-hook",
        url: String(url || ""),
        data: {
          access_token: json.access_token,
          refresh_token: json.refresh_token,
          expires_in: json.expires_in,
          refresh_expires_in: json.refresh_expires_in,
        },
      },
      window.location.origin
    );
  }

  function isWarehouseTransferUrl(url) {
    const u = String(url || "");
    if (!u.includes("warehouse-panel-api-gateway.getirapi.com")) return false;
    if (/receiving-windows|transfer-orders/i.test(u)) return false;
    if (/\/inbound\/transfer(\/|\?|$)/i.test(u)) return true;
    return /\/inbound\//i.test(u) && /product|item|sku|pallet|line/i.test(u);
  }

  function stringifyFetchBody(body) {
    if (body == null) return null;
    if (typeof body === "string") return body.slice(0, 100000);
    if (typeof Uint8Array !== "undefined" && body instanceof Uint8Array) {
      try {
        return new TextDecoder().decode(body).slice(0, 100000);
      } catch {
        return null;
      }
    }
    if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
      return body.toString().slice(0, 100000);
    }
    if (typeof Blob !== "undefined" && body instanceof Blob) return null;
    if (typeof FormData !== "undefined" && body instanceof FormData) return null;
    if (typeof body === "object") {
      try {
        return JSON.stringify(body).slice(0, 100000);
      } catch {
        return null;
      }
    }
    return null;
  }

  function resolveUrl(url) {
    try {
      return new URL(String(url || ""), window.location.href).href;
    } catch {
      return String(url || "");
    }
  }

  function getFetchMeta(args) {
    const req = args[0];
    const init = args[1] && typeof args[1] === "object" ? args[1] : {};
    let url = "";
    let method = "GET";
    let requestBody = null;
    if (typeof req === "string") {
      url = resolveUrl(req);
      method = String(init.method || "GET").toUpperCase();
      requestBody = stringifyFetchBody(init.body);
    } else if (req && typeof req === "object") {
      url = resolveUrl(req.url || "");
      method = String(req.method || init.method || "GET").toUpperCase();
      requestBody = stringifyFetchBody(init.body);
    }
    return { url, method, requestBody };
  }

  function summarizeJson(json) {
    try {
      const text = JSON.stringify(json);
      return {
        byteLength: text.length,
        preview: text.slice(0, 12000),
        topKeys:
          json && typeof json === "object" && !Array.isArray(json)
            ? Object.keys(json).slice(0, 40)
            : [],
      };
    } catch {
      return { byteLength: 0, preview: "", topKeys: [] };
    }
  }

  function publishTransfer(meta, json) {
    if (!isWarehouseTransferUrl(meta.url)) return;
    window.postMessage(
      {
        source: "getirstok-transfer-hook",
        url: meta.url,
        method: meta.method,
        requestBody: meta.requestBody,
        summary: summarizeJson(json),
      },
      "*"
    );
  }

  function extractProductBarcodesFromNode(node, out) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) extractProductBarcodesFromNode(item, out);
      return;
    }
    const name =
      typeof node.name === "string"
        ? node.name
        : typeof node.productName === "string"
          ? node.productName
          : typeof node.fullName === "string"
            ? node.fullName
            : null;
    const barcode =
      typeof node.barcode === "string" && node.barcode.trim()
        ? node.barcode.trim()
        : typeof node.clientProductId === "string" && /^\d{6,}$/.test(node.clientProductId.trim())
          ? node.clientProductId.trim()
          : Array.isArray(node.barcodes) && node.barcodes.length > 0 && typeof node.barcodes[0] === "string"
            ? node.barcodes[0].trim()
            : null;

    if (name && barcode) {
      const cleanName = name.replace(/\s+/g, " ").trim();
      out[cleanName] = barcode;
      out[cleanName.toLowerCase()] = barcode;
    }

    for (const v of Object.values(node)) {
      if (v && typeof v === "object") {
        extractProductBarcodesFromNode(v, out);
      }
    }
  }

  function publishOrderBarcodes(json) {
    if (!json || typeof json !== "object") return;
    const barcodes = {};
    extractProductBarcodesFromNode(json, barcodes);
    if (Object.keys(barcodes).length > 0) {
      window.postMessage(
        {
          source: "getirstok-order-barcodes",
          barcodes,
        },
        "*"
      );
    }
  }

  /**
   * Kontrol Paneli sipariş listesi / detay: basketProductCount.unitProductCount
   * Karttaki kısa kod sipariş id'sinin son 4 hanesi.
   */
  function extractOrderCountsFromNode(node, out, seen) {
    if (!node || typeof node !== "object") return;
    if (seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) extractOrderCountsFromNode(item, out, seen);
      return;
    }
    const id =
      typeof node.id === "string"
        ? node.id
        : typeof node._id === "string"
          ? node._id
          : null;
    const basket = node.basketProductCount;
    let count = null;
    if (basket && typeof basket === "object" && typeof basket.unitProductCount === "number") {
      count = basket.unitProductCount;
    } else if (typeof node.productCount === "number") {
      count = node.productCount;
    }
    if (id && /^[a-f0-9]{24}$/i.test(id) && typeof count === "number" && count >= 0 && Number.isFinite(count)) {
      const full = id.toLowerCase();
      out[full] = count;
      out[full.slice(-4)] = count;
    }
    for (const v of Object.values(node)) {
      if (v && typeof v === "object") extractOrderCountsFromNode(v, out, seen);
    }
  }

  function publishOrderCounts(json) {
    if (!json || typeof json !== "object") return;
    const counts = {};
    extractOrderCountsFromNode(json, counts, new Set());
    if (Object.keys(counts).length > 0) {
      window.postMessage({ source: "getirstok-order-counts", counts }, "*");
    }
  }

  function pickLocalizedName(v) {
    if (typeof v === "string") {
      const s = v.replace(/\s+/g, " ").trim();
      if (s.length >= 3 && !/^[a-f0-9]{24}$/i.test(s) && !/^\d+$/.test(s)) return s;
      return "";
    }
    if (v && typeof v === "object") {
      return pickLocalizedName(v.tr) || pickLocalizedName(v.en);
    }
    return "";
  }

  function pickProductName(node) {
    if (!node || typeof node !== "object" || Array.isArray(node)) return "";
    return (
      pickLocalizedName(node.fullName) ||
      pickLocalizedName(node.productName) ||
      pickLocalizedName(node.name) ||
      (node.product && typeof node.product === "object" ? pickProductName(node.product) : "")
    );
  }

  function collectProductNames(node, names, seen, depth, skipOrderId) {
    if (!node || typeof node !== "object" || depth > 10) return;
    if (seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) collectProductNames(item, names, seen, depth + 1, skipOrderId);
      return;
    }
    if (skipOrderId) {
      const nestedId =
        (typeof node.id === "string" && /^[a-f0-9]{24}$/i.test(node.id) && node.id.toLowerCase()) ||
        (typeof node._id === "string" && /^[a-f0-9]{24}$/i.test(node._id) && node._id.toLowerCase()) ||
        "";
      if (nestedId && nestedId !== skipOrderId && (node.basketProductCount || node.products || node.basket)) {
        return;
      }
    }
    const name = pickProductName(node);
    if (name && !names.includes(name)) names.push(name);
    for (const v of Object.values(node)) {
      if (v && typeof v === "object") collectProductNames(v, names, seen, depth + 1, skipOrderId);
    }
  }

  function storeOrderProductNames(out, id, names) {
    if (!id || !names.length) return;
    const full = String(id).toLowerCase();
    const text = names.join(" ");
    out[full] = text;
    out[full.slice(-4)] = text;
  }

  function extractOrderProductsFromNode(node, out, seen) {
    if (!node || typeof node !== "object") return;
    if (seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) extractOrderProductsFromNode(item, out, seen);
      return;
    }
    const id =
      (typeof node.id === "string" && /^[a-f0-9]{24}$/i.test(node.id) && node.id) ||
      (typeof node._id === "string" && /^[a-f0-9]{24}$/i.test(node._id) && node._id) ||
      (typeof node.orderId === "string" && /^[a-f0-9]{24}$/i.test(node.orderId) && node.orderId) ||
      null;
    if (id) {
      const names = [];
      collectProductNames(node, names, new Set(), 0, id.toLowerCase());
      storeOrderProductNames(out, id, names);
    }
    for (const v of Object.values(node)) {
      if (v && typeof v === "object") extractOrderProductsFromNode(v, out, seen);
    }
  }

  function publishOrderProducts(json, requestId) {
    if (!json || typeof json !== "object") return;
    const products = {};
    extractOrderProductsFromNode(json, products, new Set());
    if (Object.keys(products).length === 0) return;
    window.postMessage(
      { source: "getirstok-order-products", products, requestId: requestId || null },
      "*"
    );
  }

  const ORDER_DETAIL_DOMAIN = 3;
  const ORDER_FETCH_CONCURRENCY = 8;
  const PICKING_FETCH_CONCURRENCY = 3;
  const SHELF_LOCATION_RE = /[A-ZÇĞİÖŞÜ]{2,5}\.\d{1,5}/g;
  let lastWarehouseIdFromGateway = null;
  let orderProductFetchSeq = 0;

  async function fetchOneOrderJson(warehouseId, orderId) {
    if (!lastGatewayHeaders || !warehouseId || !orderId) return null;
    const url = `https://${GATEWAY_HOST}/warehouse/${warehouseId}/orders/${orderId}?domainType=${ORDER_DETAIL_DOMAIN}`;
    const res = await origFetch(url, {
      method: "GET",
      headers: { ...lastGatewayHeaders },
      credentials: "include",
    });
    if (!res.ok) return null;
    return res.json().catch(() => null);
  }

  async function fetchOneOrderProducts(warehouseId, orderId) {
    const json = await fetchOneOrderJson(warehouseId, orderId);
    if (!json) return null;
    const products = {};
    extractOrderProductsFromNode(json, products, new Set());
    if (!products[orderId.toLowerCase()]) {
      const names = [];
      collectProductNames(json, names, new Set(), 0, orderId.toLowerCase());
      storeOrderProductNames(products, orderId, names);
    }
    return Object.keys(products).length ? products : null;
  }

  function pickQty(node) {
    if (!node || typeof node !== "object") return "";
    for (const k of ["count", "quantity", "qty", "amount", "pieceCount", "orderedCount", "piece"]) {
      const v = node[k];
      if (typeof v === "number" && Number.isFinite(v) && v > 0) return String(v);
      if (typeof v === "string" && /\d/.test(v)) {
        const s = v.replace(/\s+/g, " ").trim();
        if (s) return s;
      }
    }
    return "";
  }

  function pickImageUrl(node) {
    if (!node || typeof node !== "object") return null;
    const v = node.picURL || node.imageURL || node.imageUrl || node.picUrl;
    const s =
      typeof v === "string"
        ? v
        : v && typeof v === "object"
          ? v.tr || v.en || ""
          : "";
    if (typeof s === "string" && /^https?:\/\//i.test(s)) return s.replace(/^http:/i, "https:");
    return null;
  }

  function pickNumericBarcode(node) {
    if (!node || typeof node !== "object") return null;
    const tryOne = (b) => {
      const s = String(b || "").trim();
      return /^\d{4,20}$/.test(s) ? s : null;
    };
    const direct = tryOne(node.barcode);
    if (direct) return direct;
    if (Array.isArray(node.barcodes)) {
      for (const b of node.barcodes) {
        const n = tryOne(b);
        if (n) return n;
      }
    }
    return null;
  }

  function collectShelfLocations(node, out, seen, depth) {
    if (!node || depth > 12) return;
    if (typeof node === "string") {
      for (const m of node.match(SHELF_LOCATION_RE) || []) out.add(m);
      return;
    }
    if (typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const x of node) collectShelfLocations(x, out, seen, depth + 1);
      return;
    }
    for (const v of Object.values(node)) collectShelfLocations(v, out, seen, depth + 1);
  }

  const PICKING_LIST_KEYS = new Set([
    "products",
    "basketProducts",
    "orderProducts",
    "pickedProducts",
    "productList",
    "items",
  ]);

  function collectPickingLists(node, lists, seen, depth) {
    if (!node || typeof node !== "object" || depth > 12) return;
    if (seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const x of node) collectPickingLists(x, lists, seen, depth + 1);
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      if (Array.isArray(v) && v.length && PICKING_LIST_KEYS.has(k)) lists.push(v);
      else if (v && typeof v === "object") collectPickingLists(v, lists, seen, depth + 1);
    }
  }

  function pickingLineFromNode(node) {
    if (!node || typeof node !== "object") return null;
    const nested = node.product && typeof node.product === "object" ? node.product : null;
    const name = pickProductName(node) || pickProductName(nested);
    if (!name) return null;
    const quantity = pickQty(node) || pickQty(nested);
    if (!quantity && !nested) return null;
    const barcode = pickNumericBarcode(node) || pickNumericBarcode(nested);
    const imageUrl = pickImageUrl(node) || pickImageUrl(nested);
    return { name, quantity: quantity || "1", imageUrl, barcode };
  }

  function pickingPayloadFromJson(json, orderId) {
    const lists = [];
    collectPickingLists(json, lists, new Set(), 0);
    const items = [];
    for (const list of lists) {
      for (const row of list) {
        const line = pickingLineFromNode(row);
        if (!line) continue;
        const dup = items.some(
          (it) => it.name === line.name && it.quantity === line.quantity && it.barcode === line.barcode
        );
        if (!dup) items.push(line);
      }
    }
    const loc = new Set();
    collectShelfLocations(json, loc, new Set(), 0);
    if (items.length === 0) return null;
    return { orderId, items: items.slice(0, 200), locations: [...loc].slice(0, 20) };
  }

  async function fetchOneOrderPicking(warehouseId, orderId) {
    const json = await fetchOneOrderJson(warehouseId, orderId);
    if (!json) return null;
    return pickingPayloadFromJson(json, orderId);
  }

  async function fetchOrderPickingBatch(warehouseId, orderIds, requestId) {
    const wid = warehouseId || lastWarehouseIdFromGateway;
    const ids = [
      ...new Set((orderIds || []).map((id) => String(id || "").toLowerCase()).filter((id) => /^[a-f0-9]{24}$/.test(id))),
    ];
    const orders = {};
    if (!wid || ids.length === 0) {
      window.postMessage({ source: "getirstok-order-picking", orders, requestId }, "*");
      return;
    }
    for (let i = 0; i < ids.length; i += PICKING_FETCH_CONCURRENCY) {
      const part = ids.slice(i, i + PICKING_FETCH_CONCURRENCY);
      const rows = await Promise.all(part.map((id) => fetchOneOrderPicking(wid, id).catch(() => null)));
      part.forEach((id, idx) => {
        if (rows[idx]) orders[id] = rows[idx];
      });
    }
    window.postMessage({ source: "getirstok-order-picking", orders, requestId }, "*");
  }

  async function fetchOrderProductsBatch(warehouseId, orderIds, requestId) {
    const wid = warehouseId || lastWarehouseIdFromGateway;
    const ids = [...new Set((orderIds || []).map((id) => String(id || "").toLowerCase()).filter((id) => /^[a-f0-9]{24}$/.test(id)))];
    const merged = {};
    if (!wid || ids.length === 0) {
      window.postMessage({ source: "getirstok-order-products", products: merged, requestId, done: 0, total: 0 }, "*");
      return;
    }
    for (let i = 0; i < ids.length; i += ORDER_FETCH_CONCURRENCY) {
      const part = ids.slice(i, i + ORDER_FETCH_CONCURRENCY);
      const rows = await Promise.all(part.map((id) => fetchOneOrderProducts(wid, id).catch(() => null)));
      for (const products of rows) {
        if (products) Object.assign(merged, products);
      }
      window.postMessage(
        {
          source: "getirstok-order-products-progress",
          requestId,
          done: Math.min(i + part.length, ids.length),
          total: ids.length,
        },
        "*"
      );
    }
    window.postMessage({ source: "getirstok-order-products", products: merged, requestId, done: ids.length, total: ids.length }, "*");
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data) return;
    if (data.source === "getirstok-fetch-order-products") {
      const seq = ++orderProductFetchSeq;
      fetchOrderProductsBatch(data.warehouseId, data.orderIds, data.requestId).catch(() => {
        if (seq !== orderProductFetchSeq) return;
        window.postMessage(
          { source: "getirstok-order-products", products: {}, requestId: data.requestId || null },
          "*"
        );
      });
      return;
    }
    if (data.source === "getirstok-fetch-order-picking") {
      fetchOrderPickingBatch(data.warehouseId, data.orderIds, data.requestId).catch(() => {
        window.postMessage(
          { source: "getirstok-order-picking", orders: {}, requestId: data.requestId || null },
          "*"
        );
      });
    }
  });

  function tryParseSocketPayload(raw) {
    if (typeof raw !== "string" || !raw) return null;
    // socket.io: 42["event", data] veya 42/namespace,["event", data]
    const m = raw.match(/^\d+(?:\/[^,]+,)?(\[.*\])\s*$/);
    if (m) {
      try {
        const arr = JSON.parse(m[1]);
        if (Array.isArray(arr)) {
          for (const item of arr) {
            if (item && typeof item === "object") return item;
          }
        }
      } catch {
        /* ignore */
      }
    }
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  // ── Pişirme önerilerini sayfa açılmadan da çek ──
  // Getir isteği depoyu başlıklarla seçiyor (adreste depo yok); bu yüzden panelin kendi
  // gateway isteklerinin başlıkları kopyalanır. Token'ı panel yeniledikçe son başlıklar da yenilenir.
  const GATEWAY_HOST = "warehouse-panel-api-gateway.getirapi.com";
  const HEATING_URL = `https://${GATEWAY_HOST}/heating-estimations`;
  const HEATING_HEADERS_KEY = "getirstok.heatingHeaders";
  const HEATING_POLL_MS = 10 * 1000;
  const SKIPPED_HEADERS = new Set(["content-type", "content-length"]);
  let lastGatewayHeaders = null;
  let lastHeatingAt = 0;
  let heatingPollBusy = false;

  function plainHeaders(headers) {
    const out = {};
    if (!headers) return out;
    try {
      if (typeof Headers !== "undefined" && headers instanceof Headers) {
        headers.forEach((v, k) => (out[k.toLowerCase()] = v));
      } else if (Array.isArray(headers)) {
        for (const [k, v] of headers) out[String(k).toLowerCase()] = String(v);
      } else if (typeof headers === "object") {
        for (const [k, v] of Object.entries(headers)) {
          if (v != null) out[k.toLowerCase()] = String(v);
        }
      }
    } catch {
      /* okunamayan başlık */
    }
    return out;
  }

  function rememberGatewayHeaders(url, headers) {
    if (!String(url || "").includes(GATEWAY_HOST)) return;
    if (!headers || !headers.authorization) return;
    const clean = {};
    for (const [k, v] of Object.entries(headers)) {
      if (!SKIPPED_HEADERS.has(k)) clean[k] = v;
    }
    const first = !lastGatewayHeaders;
    lastGatewayHeaders = clean;
    const wh = String(url || "").match(/\/warehouse\/([a-f0-9]{24})/i);
    if (wh) lastWarehouseIdFromGateway = wh[1].toLowerCase();
    if (/\/heating-estimations(\?|$)/.test(String(url))) {
      const template = { ...clean };
      delete template.authorization;
      try {
        localStorage.setItem(HEATING_HEADERS_KEY, JSON.stringify(template));
      } catch {
        /* depolama kapalı */
      }
    }
    if (first) setTimeout(pollHeating, 2000);
  }

  function heatingHeaders() {
    let template = {};
    try {
      template = JSON.parse(localStorage.getItem(HEATING_HEADERS_KEY) || "{}") || {};
    } catch {
      template = {};
    }
    return { ...template, ...lastGatewayHeaders };
  }

  async function pollHeating() {
    if (heatingPollBusy || !lastGatewayHeaders) return;
    // 00:00–08:00 arası pişirme dilimi yok
    if (new Date().getHours() < 8) return;
    // Getir az önce kendisi çektiyse (Pişirme Önerileri sayfası açık) tekrar sorma
    if (Date.now() - lastHeatingAt < HEATING_POLL_MS / 2) return;
    heatingPollBusy = true;
    try {
      const res = await origFetch(HEATING_URL, {
        method: "GET",
        headers: heatingHeaders(),
        credentials: "include",
      });
      if (res.ok) publishHeatingEstimations(HEATING_URL, await res.json());
    } catch {
      /* ağ hatası: bir sonraki turda tekrar */
    } finally {
      heatingPollBusy = false;
    }
  }

  setInterval(pollHeating, HEATING_POLL_MS);

  const origFetch = window.fetch;
  if (typeof origFetch === "function") {
    window.fetch = async function (...args) {
      try {
        const req = args[0];
        const init = args[1] && typeof args[1] === "object" ? args[1] : {};
        const headers = {
          ...(req && typeof req === "object" ? plainHeaders(req.headers) : {}),
          ...plainHeaders(init.headers),
        };
        rememberGatewayHeaders(resolveUrl(typeof req === "string" ? req : req?.url), headers);
      } catch {
        /* ignore */
      }
      let capturedBody = null;
      try {
        const req = args[0];
        const init = args[1] && typeof args[1] === "object" ? args[1] : {};
        capturedBody = stringifyFetchBody(init.body);
        if (!capturedBody && req && typeof req === "object" && typeof req.clone === "function") {
          capturedBody = stringifyFetchBody(req.body);
          if (!capturedBody) {
            capturedBody = (await req.clone().text()).slice(0, 100000);
          }
        }
      } catch {
        capturedBody = null;
      }
      const res = await origFetch.apply(this, args);
      try {
        const meta = getFetchMeta(args);
        if (!meta.requestBody && capturedBody) meta.requestBody = capturedBody;
        const url = meta.url;
        if (isOidcTokenUrl(url)) {
          res
            .clone()
            .json()
            .then((json) => publishOidcToken(url, json))
            .catch(() => {});
        } else if (
          url.includes("warehouse-panel-api-gateway.getirapi.com") ||
          /bak(e|ing)|oven|suggest|recommend/i.test(url)
        ) {
          const clone = res.clone();
          clone
            .json()
            .then((json) => {
              publish(url, json);
              publishTransfer(meta, json);
              publishOrderBarcodes(json);
              publishOrderCounts(json);
              publishOrderProducts(json);
            })
            .catch(() => {});
        }
      } catch {
        /* ignore */
      }
      return res;
    };
  }

  // Canlı pano çoğu zaman socket.io / WebSocket ile güncellenir
  try {
    const OrigWS = window.WebSocket;
    if (typeof OrigWS === "function") {
      window.WebSocket = function (...args) {
        const ws = new OrigWS(...args);
        ws.addEventListener("message", (ev) => {
          try {
            const json = tryParseSocketPayload(ev.data);
            if (!json) return;
            publishOrderBarcodes(json);
            publishOrderCounts(json);
            publishOrderProducts(json);
          } catch {
            /* ignore */
          }
        });
        return ws;
      };
      window.WebSocket.prototype = OrigWS.prototype;
      Object.assign(window.WebSocket, OrigWS);
    }
  } catch {
    /* WebSocket kancası kurulamadı */
  }

  const OrigXHR = window.XMLHttpRequest;
  if (OrigXHR) {
    const origOpen = OrigXHR.prototype.open;
    const origSend = OrigXHR.prototype.send;
    const origSetRequestHeader = OrigXHR.prototype.setRequestHeader;
    OrigXHR.prototype.open = function (method, url, ...rest) {
      this.__getirstokUrl = resolveUrl(url);
      this.__getirstokMethod = String(method || "GET").toUpperCase();
      this.__getirstokHeaders = {};
      return origOpen.call(this, method, url, ...rest);
    };
    OrigXHR.prototype.setRequestHeader = function (name, value) {
      try {
        if (this.__getirstokHeaders) this.__getirstokHeaders[String(name).toLowerCase()] = String(value);
      } catch {
        /* ignore */
      }
      return origSetRequestHeader.call(this, name, value);
    };
    OrigXHR.prototype.send = function (...args) {
      try {
        rememberGatewayHeaders(this.__getirstokUrl, this.__getirstokHeaders);
      } catch {
        /* ignore */
      }
      const rawBody = args[0];
      this.__getirstokRequestBody =
        typeof rawBody === "string"
          ? rawBody.slice(0, 100000)
          : stringifyFetchBody(rawBody);
      this.addEventListener("load", function () {
        try {
          const url = this.__getirstokUrl || "";
          if (isOidcTokenUrl(url)) {
            publishOidcToken(url, JSON.parse(this.responseText));
            return;
          }
          if (
            !url.includes("warehouse-panel-api-gateway.getirapi.com") &&
            !/bak(e|ing)|oven|suggest|recommend/i.test(url)
          ) {
            return;
          }
          const json = JSON.parse(this.responseText);
          publish(url, json);
          publishTransfer(
            {
              url,
              method: this.__getirstokMethod || "GET",
              requestBody: this.__getirstokRequestBody || null,
            },
            json
          );
          publishOrderBarcodes(json);
          publishOrderCounts(json);
          publishOrderProducts(json);
        } catch {
          /* ignore */
        }
      });
      return origSend.apply(this, args);
    };
  }
})();
