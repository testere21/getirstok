import type {
  StockItemWithId,
  StockItemType,
  ProductIssueType,
} from "./types";
import {
  listActiveTelegramChatIds,
  markTelegramSubscriberInactive,
} from "./telegramSubscriberService";
import { formatTryPriceTRY, formatYmdToTr } from "./utils";

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const TELEGRAM_BROADCAST = process.env.TELEGRAM_BROADCAST === "1";

interface TelegramAddStockItemParams {
  name: string;
  barcode: string;
  quantity: number;
  notes?: string;
  type: StockItemType;
}

export type SendTelegramOptions = {
  /** true = sessiz bildirim. Acil SKT için false bırakın (cihaz sesi/titreşim). */
  disableNotification?: boolean;
  parseMode?: "HTML";
};

/**
 * Telegram Bot API'ye mesaj gönderen temel fonksiyon.
 * Env değişkenleri tanımlı değilse sessizce çıkar (panel çalışmaya devam eder).
 */
export async function sendTelegramMessage(
  message: string,
  options?: SendTelegramOptions
): Promise<void> {
  try {
    if (!TELEGRAM_BOT_TOKEN) {
      console.warn(
        "[telegramService] TELEGRAM_BOT_TOKEN tanımlı değil; mesaj gönderilmeyecek."
      );
      return;
    }

    const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;

    const chatIds = new Set<string>();
    if (TELEGRAM_CHAT_ID) chatIds.add(String(TELEGRAM_CHAT_ID).trim());
    if (TELEGRAM_BROADCAST) {
      const subs = await listActiveTelegramChatIds();
      subs.forEach((id) => chatIds.add(String(id).trim()));
    }

    if (chatIds.size === 0) {
      console.warn(
        "[telegramService] Chat hedefi yok (TELEGRAM_CHAT_ID boş ve broadcast aboneleri yok)."
      );
      return;
    }

    // Basit rate-limit: sırayla gönder (Telegram 429 riskini azaltır)
    for (const chatId of chatIds) {
      if (!chatId) continue;
      const body: Record<string, unknown> = {
        chat_id: chatId,
        text: message,
        disable_web_page_preview: true,
        disable_notification: options?.disableNotification === true,
      };
      if (options?.parseMode) {
        body.parse_mode = options.parseMode;
      }
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => "");
        console.error(
          `[telegramService] Telegram API hatası chat_id=${chatId}: ${response.status} ${response.statusText}`,
          errorText
        );
        // Chat kapandıysa / bot engellendiyse aboneyi pasif yap
        if (TELEGRAM_BROADCAST && (response.status === 403 || response.status === 400)) {
          await markTelegramSubscriberInactive(chatId).catch(() => null);
        }
      }
    }
  } catch (error) {
    console.error("[telegramService] Telegram mesajı gönderilemedi:", error);
    // Burada hata fırlatmıyoruz ki stok işlemi panelde devam edebilsin
  }
}

/**
 * Ürün ekleme işlemi için mesaj metni oluşturur.
 * Parametre tipi, stok ekleme sırasında kullanılan temel alanlarla uyumludur.
 */
export function buildAddItemMessage(item: TelegramAddStockItemParams): string {
  const notes = item.notes?.trim() ? item.notes.trim() : "-";
  const typeLabel = item.type === "missing" ? "Eksik" : "Fazla";

  return [
    "🟢 ÜRÜN EKLENDİ",
    `Ad: ${item.name}`,
    `Barkod: ${item.barcode}`,
    `Miktar: ${item.quantity}`,
    `Tip: ${typeLabel}`,
    `Not: ${notes}`,
  ].join("\n");
}

/**
 * Ürün silme işlemi için mesaj metni oluşturur.
 */
export function buildDeleteItemMessage(item: StockItemWithId): string {
  const notes = item.notes?.trim() ? item.notes.trim() : "-";
  const typeLabel = item.type === "missing" ? "Eksik" : "Fazla";

  return [
    "🔴 ÜRÜN SİLİNDİ",
    `Ad: ${item.name}`,
    `Barkod: ${item.barcode}`,
    `Miktar: ${item.quantity}`,
    `Tip: ${typeLabel}`,
    `Not: ${notes}`,
  ].join("\n");
}

/**
 * Ürün güncelleme işlemi için mesaj metni oluşturur.
 * Sadece miktar değişimini zorunlu olarak gösterir; isim/barkod değişimi opsiyoneldir.
 */
export function buildUpdateItemMessage(
  before: StockItemWithId,
  after: StockItemWithId
): string {
  const typeLabel = after.type === "missing" ? "Eksik" : "Fazla";

  const lines: string[] = [
    "🟡 ÜRÜN GÜNCELLENDİ",
    `Ad: ${after.name}`,
    `Barkod: ${after.barcode}`,
    `Tip: ${typeLabel}`,
    `Eski miktar: ${before.quantity}`,
    `Yeni miktar: ${after.quantity}`,
  ];

  if (before.name !== after.name) {
    lines.push(`Eski ad: ${before.name}`);
    lines.push(`Yeni ad: ${after.name}`);
  }

  if (before.barcode !== after.barcode) {
    lines.push(`Eski barkod: ${before.barcode}`);
    lines.push(`Yeni barkod: ${after.barcode}`);
  }

  return lines.join("\n");
}

export interface ProductIssueTelegramPayload {
  barcode: string;
  productName?: string;
  type: ProductIssueType;
  note?: string;
  source?: string;
}

export function buildProductIssueMessage(
  payload: ProductIssueTelegramPayload
): string {
  const lines: string[] = [];

  const note = payload.note?.trim();
  const source = payload.source?.trim();

  if (payload.type === "product_missing") {
    lines.push("🚫 ÜRÜN YOK BİLDİRİMİ");
  } else {
    lines.push("⚠️ STOK YOK BİLDİRİMİ");
  }

  lines.push(`Barkod: ${payload.barcode}`);

  if (payload.productName?.trim()) {
    lines.push(`Ürün Adı: ${payload.productName.trim()}`);
  }

  if (source) {
    lines.push(`Kaynak: ${source}`);
  }

  if (note) {
    lines.push(`Not: ${note}`);
  }

  return lines.join("\n");
}

export interface ExpiringProductTelegramPayload {
  productName: string;
  barcode: string;
  expiryDate: string;
  removalDate: string;
}

/** Yaklaşan SKT eklendi bildirimi. */
export function buildExpiringProductAddedMessage(
  payload: ExpiringProductTelegramPayload
): string {
  const name = payload.productName.trim() || "-";
  const barcode = payload.barcode.trim() || "-";
  return [
    "🟠 YAKLAŞAN SKT EKLENDİ",
    `Ad: ${name}`,
    `Barkod: ${barcode}`,
    `SKT: ${formatYmdToTr(payload.expiryDate)}`,
    `Çıkılması gereken: ${formatYmdToTr(payload.removalDate)}`,
  ].join("\n");
}

/** Yaklaşan SKT silindi bildirimi. */
export function buildExpiringProductDeletedMessage(
  payload: ExpiringProductTelegramPayload
): string {
  const name = payload.productName.trim() || "-";
  const barcode = payload.barcode.trim() || "-";
  return [
    "🔴 YAKLAŞAN SKT SİLİNDİ",
    `Ad: ${name}`,
    `Barkod: ${barcode}`,
    `SKT: ${formatYmdToTr(payload.expiryDate)}`,
    `Çıkılması gereken: ${formatYmdToTr(payload.removalDate)}`,
  ].join("\n");
}

export interface BakeryBakeAlertItem {
  name: string;
  barcode: string;
  bakeQty: number;
}

export interface SayimChangeTelegramSide {
  name: string;
  barcode: string;
  quantity: number;
  unitPrice: number;
  total: number;
}

export interface SayimChangeTelegramPayload {
  category: string;
  extras: SayimChangeTelegramSide[];
  missings: SayimChangeTelegramSide[];
  /** fazla tutarı - eksik tutarı */
  net: number;
  /** Kısmi başarıda kullanıcıya düşen uyarı (bir kayıt silinemediyse) */
  warning?: string;
}

/**
 * Sayım sekmesindeki change işlemi bildirimi.
 * Gruptaki kayıtlar birlikte kapandığı için tek tek "ürün silindi"
 * mesajları yerine bu toplu mesaj gönderilir.
 */
export function buildSayimChangeMessage(
  payload: SayimChangeTelegramPayload
): string {
  const sideLines = (label: string, items: SayimChangeTelegramSide[]): string[] => {
    const lines: string[] = [];
    items.forEach((s, i) => {
      const prefix = items.length > 1 ? `${label} ${i + 1}` : label;
      lines.push(
        `${prefix}: ${s.name.trim() || "-"}`,
        `Barkod: ${s.barcode.trim() || "-"}`,
        `Miktar: ${s.quantity} × ${formatTryPriceTRY(
          s.unitPrice
        )} = ${formatTryPriceTRY(s.total)}`
      );
      if (i < items.length - 1) lines.push("");
    });
    return lines;
  };

  const netLabel =
    payload.net > 0 ? "kâr" : payload.net < 0 ? "zarar" : "başabaş";
  const netAmount = `${payload.net > 0 ? "+" : ""}${formatTryPriceTRY(
    payload.net
  )}`;
  const recordCount = payload.extras.length + payload.missings.length;

  const lines = ["🔁 SAYIM İLE ÜRÜN DÜZENLENDİ"];
  const category = payload.category.trim();
  if (category) lines.push(`Kategori: ${category}`);
  lines.push("");
  lines.push(...sideLines("Fazla", payload.extras));
  lines.push("");
  lines.push(...sideLines("Eksik", payload.missings));
  lines.push("");
  lines.push(`Toplam fark: ${netAmount} (${netLabel})`);

  const warning = payload.warning?.trim();
  if (warning) {
    lines.push(`⚠️ ${warning}`);
  } else {
    lines.push(
      recordCount === 2
        ? "İki kayıt da panelden silindi."
        : `${recordCount} kayıt panelden silindi.`
    );
  }

  return lines.join("\n");
}

export interface InventoryCheckTelegramPayload {
  inventoryCheckId: string;
  productNames: string[];
}

/** Kasa/Palet sekmesinden depo panelinde sayım açıldığında gönderilir. */
export function buildInventoryCheckMessage(
  payload: InventoryCheckTelegramPayload
): string {
  const lines = [
    "📋 KASA/PALET SAYIMI AÇILDI",
    `Ürün sayısı: ${payload.productNames.length}`,
  ];
  for (const name of payload.productNames) {
    lines.push(`• ${name.trim() || "-"}`);
  }
  lines.push(`Sayım no: ${payload.inventoryCheckId}`);
  return lines.join("\n");
}

export function buildBakeryBakeAlertMessage(
  items: BakeryBakeAlertItem[],
  slotLabel?: string | null
): string {
  const lines = ["🔥 FIRIN UYARISI — PİŞİRİLMELİ"];
  const slot = slotLabel?.trim();
  if (slot) lines.push(`Aralık: ${slot}`);
  lines.push("");
  const total = items.reduce((n, it) => n + it.bakeQty, 0);
  for (const it of items) {
    const name = it.name.trim() || "-";
    lines.push(`• ${name} — ${it.bakeQty} adet (raf: 0)`);
  }
  lines.push("");
  lines.push(`Toplam pişirilecek: ${total}`);
  return lines.join("\n");
}


