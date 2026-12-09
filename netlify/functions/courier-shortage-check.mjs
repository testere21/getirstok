/**
 * Netlify Scheduled Function: 3 dakikada bir kurye sayısı kontrolünü tetikler.
 * Eksik kurye varsa /api/courier-shortage-check üzerinden Telegram grubuna uyarı atar.
 */
export default async function handler() {
  const baseUrl = (process.env.URL || process.env.DEPLOY_PRIME_URL || "").replace(/\/$/, "");
  if (!baseUrl) {
    console.error("[courier-shortage-check] URL env tanımlı değil.");
    return new Response("Missing URL", { status: 500 });
  }

  const headers = {};
  if (process.env.CRON_SECRET) {
    headers["Authorization"] = `Bearer ${process.env.CRON_SECRET}`;
  }

  try {
    const res = await fetch(`${baseUrl}/api/courier-shortage-check`, {
      method: "POST",
      headers,
    });
    const text = await res.text();
    console.log(`[courier-shortage-check] status=${res.status} body=${text.slice(0, 300)}`);
    return new Response(text, { status: res.status });
  } catch (err) {
    console.error("[courier-shortage-check] fetch hatası:", err);
    return new Response("Error", { status: 500 });
  }
}

export const config = {
  schedule: "*/3 * * * *",
};
