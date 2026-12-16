/**
 * Netlify Scheduled Function: her dakika tetiklenir, ~20 sn aralıkla API'yi çağırır.
 * Sessiz saat: İstanbul 01:00–07:30 arası çalışmaz (depo kapalı).
 */
const INTERVAL_MS = 20_000;
const RUNS_PER_MINUTE = 3;
const QUIET_START_MIN = 1 * 60; // 01:00
const QUIET_END_MIN = 7 * 60 + 30; // 07:30

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isQuietHoursIstanbul(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Istanbul",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  const mins = hour * 60 + minute;
  return mins >= QUIET_START_MIN && mins < QUIET_END_MIN;
}

async function oneTick(baseUrl, headers) {
  const res = await fetch(`${baseUrl}/api/courier-shortage-check`, {
    method: "POST",
    headers,
  });
  const text = await res.text();
  console.log(`[courier-shortage-check] status=${res.status} body=${text.slice(0, 300)}`);
  return { status: res.status, text };
}

export default async function handler() {
  if (isQuietHoursIstanbul()) {
    console.log("[courier-shortage-check] sessiz saat (01:00–07:30 İstanbul), atlandı.");
    return new Response(JSON.stringify({ skipped: true, reason: "quiet_hours" }), { status: 200 });
  }

  const baseUrl = (process.env.URL || process.env.DEPLOY_PRIME_URL || "").replace(/\/$/, "");
  if (!baseUrl) {
    console.error("[courier-shortage-check] URL env tanımlı değil.");
    return new Response("Missing URL", { status: 500 });
  }

  const headers = {};
  if (process.env.CRON_SECRET) {
    headers["Authorization"] = `Bearer ${process.env.CRON_SECRET}`;
  }

  const results = [];
  try {
    for (let i = 0; i < RUNS_PER_MINUTE; i++) {
      const started = Date.now();
      results.push(await oneTick(baseUrl, headers));
      if (i < RUNS_PER_MINUTE - 1) {
        const wait = Math.max(0, INTERVAL_MS - (Date.now() - started));
        await sleep(wait);
      }
    }
    const last = results[results.length - 1];
    return new Response(
      JSON.stringify({ ticks: results.length, lastStatus: last?.status, lastBody: last?.text?.slice(0, 200) }),
      { status: last?.status && last.status >= 400 ? last.status : 200 }
    );
  } catch (err) {
    console.error("[courier-shortage-check] fetch hatası:", err);
    return new Response("Error", { status: 500 });
  }
}

export const config = {
  schedule: "* * * * *",
};
