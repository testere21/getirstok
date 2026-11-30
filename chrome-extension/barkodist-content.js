// barkodist.com/barkod-olusturma — Getir Raf Etiketi'nden gelen barkodu yazıp Oluştur'a basar.

const PENDING_KEY = "getirstok.barkodistPending";

function setNativeInputValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (setter) setter.call(input, value);
  else input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function activateCode128Auto() {
  document.getElementById("code-128-tab")?.click();
  document.getElementById("pills-code-128-auto-tab")?.click();
}

function fillAndCreate(barcode) {
  const code = String(barcode || "").trim();
  if (!code) return false;
  activateCode128Auto();
  const input = document.getElementById("Code128");
  const btn = document.getElementById("btnCode128");
  if (!input || !btn) return false;
  input.focus();
  setNativeInputValue(input, code);
  btn.click();
  return true;
}

async function consumePending() {
  try {
    const store = await chrome.storage.local.get(PENDING_KEY);
    const pending = store[PENDING_KEY];
    if (!pending?.barcode) return;
    if (Date.now() - (pending.at || 0) > 60_000) {
      await chrome.storage.local.remove(PENDING_KEY);
      return;
    }
    await chrome.storage.local.remove(PENDING_KEY);
    // Sayfa/canvas hazır olsun
    const tryFill = () => fillAndCreate(pending.barcode);
    if (tryFill()) return;
    setTimeout(tryFill, 400);
    setTimeout(tryFill, 1200);
  } catch {
    /* ignore */
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== "GETIRSTOK_BARKODIST_FILL") return;
  const ok = fillAndCreate(msg.barcode);
  if (!ok) {
    setTimeout(() => fillAndCreate(msg.barcode), 500);
  }
  sendResponse?.({ ok: true });
  return true;
});

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => void consumePending());
} else {
  void consumePending();
}
