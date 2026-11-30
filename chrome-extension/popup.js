// Popup script - İki panelin token durumunu ayrı ayrı gösterir

const franchiseStatusDiv = document.getElementById("franchiseStatus");
const franchiseTokenInfoDiv = document.getElementById("franchiseTokenInfo");
const franchiseLastCapturedDiv = document.getElementById("franchiseLastCaptured");
const franchiseWarehouseIdDiv = document.getElementById("franchiseWarehouseId");
const franchiseTestButton = document.getElementById("franchiseTestButton");

const warehouseStatusDiv = document.getElementById("warehouseStatus");
const warehouseTokenInfoDiv = document.getElementById("warehouseTokenInfo");
const warehouseLastCapturedDiv = document.getElementById("warehouseLastCaptured");
const warehouseTestButton = document.getElementById("warehouseTestButton");
const warehouseSessionDiv = document.getElementById("warehouseSession");
const warehouseRefreshButton = document.getElementById("warehouseRefreshButton");
const extensionVersionEl = document.getElementById("extensionVersion");
if (extensionVersionEl) {
  extensionVersionEl.textContent = `Sürüm ${chrome.runtime.getManifest().version}`;
}

// Local test: true → localhost:3000 | Netlify deploy sonrası false yap
const USE_LOCAL_API = false;
const API_BASE = USE_LOCAL_API
  ? "http://localhost:3000"
  : "https://getirware.netlify.app";
const API_ENDPOINT = `${API_BASE}/api/token/save`;

function setStatus(el, tone, html) {
  el.className = `status ${tone}`;
  el.innerHTML = `<span class="dot" aria-hidden="true"></span><div>${html}</div>`;
}

function setMetaRow(el, label, value) {
  if (!value) {
    el.style.display = "none";
    el.textContent = "";
    return;
  }
  el.style.display = "flex";
  el.innerHTML = `<strong>${label}</strong><span>${value}</span>`;
}

// Bayi Paneli (Franchise) token durumunu yükle
function loadFranchiseTokenStatus() {
  chrome.storage.local.get(
    ["lastToken_franchise", "lastCapturedAt_franchise", "lastWarehouseId", "lastWarehouseIdCapturedAt"],
    (result) => {
    if (result.lastToken_franchise) {
      setStatus(franchiseStatusDiv, "success", "Bayi paneli token yakalandı");
      setMetaRow(franchiseTokenInfoDiv, "Token", `${result.lastToken_franchise.substring(0, 28)}…`);
      if (result.lastCapturedAt_franchise) {
        setMetaRow(
          franchiseLastCapturedDiv,
          "Yakalanma",
          new Date(result.lastCapturedAt_franchise).toLocaleString("tr-TR")
        );
      } else {
        setMetaRow(franchiseLastCapturedDiv, "", "");
      }
      franchiseTestButton.disabled = false;
    } else {
      setStatus(
        franchiseStatusDiv,
        "error",
        'Bayi tokenı yok<small>franchise-v2.getir.com’u açıp herhangi bir sayfaya girin</small>'
      );
      setMetaRow(franchiseTokenInfoDiv, "", "");
      setMetaRow(franchiseLastCapturedDiv, "", "");
      franchiseTestButton.disabled = true;
    }

    if (result.lastWarehouseId) {
      const when = result.lastWarehouseIdCapturedAt
        ? new Date(result.lastWarehouseIdCapturedAt).toLocaleString("tr-TR")
        : "";
      const warehouseLabel = GETIRSTOK_WAREHOUSES.warehouseName(result.lastWarehouseId);
      const idShort = `${result.lastWarehouseId.slice(0, 8)}…`;
      setMetaRow(
        franchiseWarehouseIdDiv,
        "Depo",
        `${warehouseLabel || "Bilinmeyen"} · ${idShort}${when ? ` · ${when}` : ""}`
      );
    } else {
      setMetaRow(franchiseWarehouseIdDiv, "", "");
    }
  }
  );
}

// Depo Paneli (Warehouse) token durumunu yükle
function loadWarehouseTokenStatus() {
  chrome.storage.local.get(
    ["lastToken_warehouse", "lastCapturedAt_warehouse", "lastRefreshedAt_warehouse"],
    (result) => {
    if (result.lastToken_warehouse) {
      setStatus(warehouseStatusDiv, "success", "Depo paneli token yakalandı");
      setMetaRow(warehouseTokenInfoDiv, "Token", `${result.lastToken_warehouse.substring(0, 28)}…`);

      const stamps = [result.lastCapturedAt_warehouse, result.lastRefreshedAt_warehouse]
        .filter(Boolean)
        .map((s) => new Date(s))
        .filter((d) => !Number.isNaN(d.getTime()))
        .sort((a, b) => b - a);
      if (stamps.length > 0) {
        setMetaRow(warehouseLastCapturedDiv, "Güncelleme", stamps[0].toLocaleString("tr-TR"));
      } else {
        setMetaRow(warehouseLastCapturedDiv, "", "");
      }

      warehouseTestButton.disabled = false;
    } else {
      setStatus(
        warehouseStatusDiv,
        "error",
        'Depo tokenı yok<small>warehouse.getir.com açıkken sayfayı yenileyin veya ürün / transfer listesini açın</small>'
      );
      setMetaRow(warehouseTokenInfoDiv, "", "");
      setMetaRow(warehouseLastCapturedDiv, "", "");
      warehouseTestButton.disabled = true;
    }
    }
  );
}

// Depo oturumunun otomatik yenileme durumu
function formatMinutes(ms) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes} dk`;
  const hours = Math.floor(minutes / 60);
  return `${hours} sa ${minutes % 60} dk`;
}

function loadWarehouseSessionStatus() {
  chrome.storage.local.get(
    ["oidcRefreshToken", "oidcExpiresAt", "oidcRefreshExpiresAt", "oidcSessionEndedAt"],
    (result) => {
      const now = Date.now();
      const refreshExpiresAt = Number(result.oidcRefreshExpiresAt) || 0;
      const hasSession = !!result.oidcRefreshToken && refreshExpiresAt > now;

      warehouseRefreshButton.disabled = !hasSession;

      if (!hasSession) {
        setMetaRow(
          warehouseSessionDiv,
          "Oturum",
          result.oidcSessionEndedAt
            ? "Sonlandı — depo paneline tekrar giriş yapın"
            : "Yenileme pasif — depo paneline giriş yapın"
        );
        return;
      }

      const expiresAt = Number(result.oidcExpiresAt) || 0;
      const tokenLeft = expiresAt > now ? formatMinutes(expiresAt - now) : "süresi doldu";
      setMetaRow(
        warehouseSessionDiv,
        "Oturum",
        `Aktif · Token ${tokenLeft} · Kalan ${formatMinutes(refreshExpiresAt - now)}`
      );
    }
  );
}

// İlk yükleme
loadFranchiseTokenStatus();
loadWarehouseTokenStatus();
loadWarehouseSessionStatus();

// Storage değişikliklerini dinle (token yakalandığında otomatik güncelle)
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local") {
    if (changes.lastToken_franchise || changes.lastCapturedAt_franchise || changes.lastWarehouseId) {
      loadFranchiseTokenStatus();
    }
    if (
      changes.lastToken_warehouse ||
      changes.lastCapturedAt_warehouse ||
      changes.lastRefreshedAt_warehouse
    ) {
      loadWarehouseTokenStatus();
    }
    if (changes.oidcExpiresAt || changes.oidcRefreshToken || changes.oidcSessionEndedAt) {
      loadWarehouseSessionStatus();
    }
  }
});

// Depo token'ını elle yenile
warehouseRefreshButton.addEventListener("click", () => {
  warehouseRefreshButton.disabled = true;
  warehouseRefreshButton.textContent = "Yenileniyor...";
  chrome.runtime.sendMessage({ type: "WAREHOUSE_TOKEN_REFRESH_NOW" }, (res) => {
    warehouseRefreshButton.textContent = "Token'ı Şimdi Yenile";
    if (chrome.runtime.lastError) {
      alert(`Yenileme kanalı hatası: ${chrome.runtime.lastError.message}`);
    } else if (!res || !res.ok) {
      alert(`Token yenilenemedi.\n\n${(res && res.detail) || "Bilinmeyen hata"}`);
    }
    loadWarehouseTokenStatus();
    loadWarehouseSessionStatus();
  });
});

// ---- Depo özellikleri (algılanan depo için, bu bilgisayara özel; parola ile korunur) ----
// Seçimler `featureOverrides` altında saklanır: { [depoKimliği]: { [özellik]: true | false } }.
// `chrome.storage.local` bu bilgisayardaki tarayıcıya özeldir: başka bilgisayara ya da hesaba geçmez.
// Seçilmeyen özellik depo varsayılanını kullanır. Token gönderimi, sevkiyat yakalama ve fırın istatistiği
// kilitlidir: bu pencerede gösterilmez ve depolanmış bir seçim olsa bile `warehouses.js` onu yok sayar.
// Parola yalnızca yanlışlıkla değişikliği önler (eklenti dosyaları okunabilir); güvenlik sınırı değildir.
const SETTINGS_PASSWORD_HASH = "cf2e709c876886c57926dfbc5d1b53b5b26c9933c66aca93ab400553ff5fd695";
const SETTINGS_PASSWORD_SALT = "getirstok-ayar:";
/** Ayarları düzenlenen depo: açık sekmedeki (yoksa son görülen) tanınan depo; yoksa null */
let settingsWarehouseId = null;

const settingsDetectedDiv = document.getElementById("settingsDetected");
const settingsLockDiv = document.getElementById("settingsLock");
const settingsBodyDiv = document.getElementById("settingsBody");
const settingsPasswordInput = document.getElementById("settingsPassword");
const settingsUnlockButton = document.getElementById("settingsUnlockButton");
const settingsLockAgainButton = document.getElementById("settingsLockAgainButton");
const settingsLockMsgDiv = document.getElementById("settingsLockMsg");
const settingsListDiv = document.getElementById("settingsList");
const settingsViewsDiv = document.getElementById("settingsViews");
const settingsNoteDiv = document.getElementById("settingsNote");
const settingsResetButton = document.getElementById("settingsResetButton");

let settingsOverrides = {};
let settingsPageViews = {};
let settingsUnlocked = false;
let settingsJustSaved = false;

function cleanOverrides(raw) {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

async function hashSettingsPassword(text) {
  const bytes = new TextEncoder().encode(SETTINGS_PASSWORD_SALT + text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function tryUnlockSettings() {
  const entered = settingsPasswordInput.value.trim();
  settingsPasswordInput.value = "";
  if (!entered) return;
  const hash = await hashSettingsPassword(entered);
  if (hash === SETTINGS_PASSWORD_HASH) {
    settingsUnlocked = true;
    settingsLockMsgDiv.className = "settings-note";
    settingsLockMsgDiv.textContent = "";
  } else {
    settingsUnlocked = false;
    settingsLockMsgDiv.className = "settings-note warn";
    settingsLockMsgDiv.textContent = "Parola yanlış. Ayarlar açılmadı.";
  }
  renderSettings();
}

function lockSettingsAgain() {
  settingsUnlocked = false;
  settingsJustSaved = false;
  settingsLockMsgDiv.className = "settings-note";
  settingsLockMsgDiv.textContent = "";
  renderSettings();
  settingsPasswordInput?.focus();
}

function settingsNote() {
  if (!settingsWarehouseId) {
    settingsNoteDiv.className = "settings-note";
    settingsNoteDiv.textContent = "";
    return;
  }
  const features = GETIRSTOK_WAREHOUSES.featuresFor(settingsWarehouseId, settingsOverrides);
  const warnings = [];
  if (!features.layout) {
    warnings.push("Sadeleştirilmiş görünüm kapalı: tüm sayfalar eski görünümde, aşağıdaki sayfa görünümleri uygulanmaz.");
  }
  if (features.picking && !features.barcodeSearch) {
    warnings.push("Toplama modu çalışması için barkod eşleştirme de açık olmalı.");
  }
  settingsNoteDiv.className = warnings.length ? "settings-note warn" : "settings-note";
  const base = settingsJustSaved
    ? "Kaydedildi. Değişiklik için açık Getir depo sayfalarını yenileyin."
    : "Değişiklikten sonra açık Getir depo sayfalarını yenileyin.";
  settingsNoteDiv.textContent = [...warnings, base].join(" ");
}

function popupScrollY() {
  return window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
}

function restorePopupScroll(y) {
  const apply = () => {
    window.scrollTo(0, y);
    document.documentElement.scrollTop = y;
    document.body.scrollTop = y;
  };
  apply();
  requestAnimationFrame(apply);
}

function markRowChanged(selectEl, changed) {
  const row = selectEl?.closest?.(".feature-row");
  if (!row) return;
  row.classList.toggle("changed", !!changed);
}

function renderSettings() {
  const scrollY = popupScrollY();
  // Parola girilene kadar ayarlar gizlenir; yalnızca kilit kapısı görünür
  if (settingsLockDiv) settingsLockDiv.hidden = settingsUnlocked;
  if (settingsBodyDiv) settingsBodyDiv.hidden = !settingsUnlocked;

  if (!settingsUnlocked) {
    settingsListDiv.textContent = "";
    settingsViewsDiv.textContent = "";
    if (settingsNoteDiv) settingsNoteDiv.textContent = "";
    if (settingsResetButton) settingsResetButton.disabled = true;
    return;
  }

  const editable = !!settingsWarehouseId && GETIRSTOK_WAREHOUSES.isEditableWarehouse(settingsWarehouseId);
  settingsResetButton.disabled = !editable;
  settingsListDiv.textContent = "";
  settingsViewsDiv.textContent = "";
  if (!editable) {
    settingsNote();
    if (settingsNoteDiv && !settingsNoteDiv.textContent) {
      settingsNoteDiv.className = "settings-note warn";
      settingsNoteDiv.textContent =
        "Düzenlenebilir depo algılanamadı. Getir depo paneli sekmesini açıp tekrar deneyin.";
    }
    restorePopupScroll(scrollY);
    return;
  }

  const defaults = GETIRSTOK_WAREHOUSES.WAREHOUSES[settingsWarehouseId].features;
  const mine = cleanOverrides(settingsOverrides[settingsWarehouseId]);
  for (const name of GETIRSTOK_WAREHOUSES.EDITABLE_FEATURE_NAMES) {
    const row = document.createElement("div");
    row.className = "feature-row";
    const label = document.createElement("span");
    label.textContent = GETIRSTOK_WAREHOUSES.FEATURE_LABELS[name] || name;
    const select = document.createElement("select");
    for (const [value, text] of [
      ["on", "Açık"],
      ["off", "Kapalı"],
    ]) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = text;
      select.appendChild(option);
    }
    const on =
      typeof mine[name] === "boolean" ? mine[name] === true : defaults[name] === true;
    select.value = on ? "on" : "off";
    if (typeof mine[name] === "boolean" && mine[name] !== (defaults[name] === true)) {
      row.classList.add("changed");
    }
    select.addEventListener("change", () => saveFeatureChoice(name, select.value, select));
    row.append(label, select);
    settingsListDiv.appendChild(row);
  }

  const chosenViews = cleanOverrides(settingsPageViews[settingsWarehouseId]);
  for (const page of GETIRSTOK_WAREHOUSES.PAGE_VIEWS) {
    const row = document.createElement("div");
    row.className = "feature-row";
    const label = document.createElement("span");
    label.textContent = page.label;
    const select = document.createElement("select");
    for (const mode of page.modes) {
      const option = document.createElement("option");
      option.value = mode;
      option.textContent = GETIRSTOK_WAREHOUSES.VIEW_MODE_LABELS[mode] || mode;
      select.appendChild(option);
    }
    const current = page.modes.includes(chosenViews[page.key]) ? chosenViews[page.key] : "new";
    select.value = current;
    if (current !== "new") row.classList.add("changed");
    select.addEventListener("change", () => savePageView(page.key, select.value, select));
    row.append(label, select);
    settingsViewsDiv.appendChild(row);
  }
  settingsNote();
  restorePopupScroll(scrollY);
}

function savePageView(pageKey, mode, selectEl) {
  const warehouseId = settingsWarehouseId;
  if (!settingsUnlocked || !warehouseId || !GETIRSTOK_WAREHOUSES.isEditableWarehouse(warehouseId)) {
    return;
  }
  const page = GETIRSTOK_WAREHOUSES.PAGE_VIEWS.find((p) => p.key === pageKey);
  if (!page || !page.modes.includes(mode)) {
    return;
  }
  chrome.storage.local.get(["pageViews"], (result) => {
    const all = { ...cleanOverrides(result.pageViews) };
    const mine = { ...cleanOverrides(all[warehouseId]) };
    if (mode === "new") delete mine[pageKey];
    else mine[pageKey] = mode;
    if (Object.keys(mine).length > 0) all[warehouseId] = mine;
    else delete all[warehouseId];
    chrome.storage.local.set({ pageViews: all }, () => {
      settingsPageViews = all;
      settingsJustSaved = true;
      // Listeyi yeniden çizme — popup en üste zıplamasın
      markRowChanged(selectEl, mode !== "new");
      settingsNote();
    });
  });
}

function saveFeatureChoice(name, value, selectEl) {
  // Kilit kapalıysa ya da depo değiştirilemezse hiçbir şey yazılmaz
  const warehouseId = settingsWarehouseId;
  if (
    !settingsUnlocked ||
    !warehouseId ||
    !GETIRSTOK_WAREHOUSES.isEditableWarehouse(warehouseId) ||
    GETIRSTOK_WAREHOUSES.LOCKED_FEATURES.includes(name) ||
    (value !== "on" && value !== "off")
  ) {
    return;
  }
  const defaults = GETIRSTOK_WAREHOUSES.WAREHOUSES[warehouseId]?.features || {};
  const wantOn = value === "on";
  chrome.storage.local.get(["featureOverrides"], (result) => {
    const all = { ...cleanOverrides(result.featureOverrides) };
    const mine = { ...cleanOverrides(all[warehouseId]) };
    // Depo varsayılanıyla aynıysa kaydı sil (gereksiz override birikmesin)
    if (wantOn === (defaults[name] === true)) delete mine[name];
    else mine[name] = wantOn;
    if (Object.keys(mine).length > 0) all[warehouseId] = mine;
    else delete all[warehouseId];
    chrome.storage.local.set({ featureOverrides: all }, () => {
      settingsOverrides = all;
      settingsJustSaved = true;
      // Listeyi yeniden çizme — popup en üste zıplamasın
      markRowChanged(selectEl, wantOn !== (defaults[name] === true));
      settingsNote();
    });
  });
}

function describeDetectedWarehouse(id, source) {
  if (!id) return "Depo algılanamadı. Getir depo paneli (warehouse.getir.com) sayfasını açın.";
  const name = GETIRSTOK_WAREHOUSES.warehouseName(id);
  const where = source === "tab" ? "Açık sekmedeki depo" : "Son görülen depo";
  return name
    ? `${where}: ${name}`
    : `${where}: tanınmayan depo (${id}). Yalnızca temel görünüm çalışır, panele veri gönderilmez.`;
}

function loadWarehouseSettings() {
  const finish = (tabWarehouseId) => {
    chrome.storage.local.get(["lastWarehouseId", "featureOverrides", "pageViews"], (result) => {
      settingsOverrides = cleanOverrides(result.featureOverrides);
      settingsPageViews = cleanOverrides(result.pageViews);
      const detectedId = tabWarehouseId || GETIRSTOK_WAREHOUSES.normalizeId(result.lastWarehouseId);
      settingsWarehouseId = detectedId && GETIRSTOK_WAREHOUSES.isEditableWarehouse(detectedId) ? detectedId : null;
      const text = describeDetectedWarehouse(detectedId, tabWarehouseId ? "tab" : "stored");
      if (settingsDetectedDiv) {
        settingsDetectedDiv.style.display = "inline-flex";
        settingsDetectedDiv.textContent = text;
      }
      renderSettings();
    });
  };
  try {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      void chrome.runtime.lastError;
      finish(GETIRSTOK_WAREHOUSES.warehouseIdFromPageUrl(tabs && tabs[0] && tabs[0].url));
    });
  } catch {
    finish(null);
  }
}

settingsUnlockButton.addEventListener("click", tryUnlockSettings);
settingsPasswordInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") tryUnlockSettings();
});
settingsLockAgainButton?.addEventListener("click", lockSettingsAgain);

settingsResetButton.addEventListener("click", () => {
  const warehouseId = settingsWarehouseId;
  if (!settingsUnlocked || !warehouseId) return;
  chrome.storage.local.get(["featureOverrides", "pageViews"], (result) => {
    const all = { ...cleanOverrides(result.featureOverrides) };
    delete all[warehouseId];
    const views = { ...cleanOverrides(result.pageViews) };
    delete views[warehouseId];
    chrome.storage.local.set({ featureOverrides: all, pageViews: views }, () => {
      settingsOverrides = all;
      settingsPageViews = views;
      settingsJustSaved = true;
      renderSettings();
    });
  });
});

loadWarehouseSettings();

// Bayi Paneli test butonu
franchiseTestButton.addEventListener("click", async () => {
  franchiseTestButton.disabled = true;
  franchiseTestButton.textContent = "Gönderiliyor...";
  
  chrome.storage.local.get(["lastToken_franchise"], async (result) => {
    if (!result.lastToken_franchise) {
      alert("Bayi Paneli token bulunamadı!");
      franchiseTestButton.disabled = false;
      franchiseTestButton.textContent = "Token Test Et";
      return;
    }
    
    try {
      const response = await fetch(API_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ 
          token: result.lastToken_franchise,
          type: "franchise"
        }),
      });
      
      if (response.ok) {
        alert("Bayi Paneli token başarıyla gönderildi!");
      } else {
        const error = await response.text();
        alert(`Hata: ${error}`);
      }
    } catch (error) {
      alert(`Hata: ${error.message}`);
    } finally {
      franchiseTestButton.disabled = false;
      franchiseTestButton.textContent = "Token Test Et";
    }
  });
});

// Depo Paneli test butonu
warehouseTestButton.addEventListener("click", async () => {
  warehouseTestButton.disabled = true;
  warehouseTestButton.textContent = "Gönderiliyor...";
  
  chrome.storage.local.get(["lastToken_warehouse", "lastWarehouseId"], async (result) => {
    if (!result.lastToken_warehouse) {
      alert("Depo Paneli token bulunamadı!");
      warehouseTestButton.disabled = false;
      warehouseTestButton.textContent = "Token Test Et";
      return;
    }
    // Depo token'ı depo kimliğiyle gider; kimlik yoksa panel yanlış depoya yazmasın diye gönderilmez
    const warehouseId = GETIRSTOK_WAREHOUSES.normalizeId(result.lastWarehouseId);
    if (!warehouseId || !GETIRSTOK_WAREHOUSES.isKnownWarehouse(warehouseId)) {
      alert("Depo algılanamadı. Depo paneli (warehouse.getir.com) sayfasını açıp tekrar deneyin.");
      warehouseTestButton.disabled = false;
      warehouseTestButton.textContent = "Token Test Et";
      return;
    }
    
    try {
      const response = await fetch(API_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ 
          token: result.lastToken_warehouse,
          type: "warehouse",
          warehouseId
        }),
      });
      
      if (response.ok) {
        alert("Depo Paneli token başarıyla gönderildi!");
      } else {
        const error = await response.text();
        alert(`Hata: ${error}`);
      }
    } catch (error) {
      alert(`Hata: ${error.message}`);
    } finally {
      warehouseTestButton.disabled = false;
      warehouseTestButton.textContent = "Token Test Et";
    }
  });
});
