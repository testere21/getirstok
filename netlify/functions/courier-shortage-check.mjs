/**
 * Netlify Scheduled Function: her dakika tetiklenir, ~10 sn aralıkla API'yi çağırır.
 * (Netlify cron en sık 1 dk; 10 sn için fonksiyon içinde döngü.)
 */
const INTERVAL_MS = 10_000;
const RUNS_PER_MINUTE = 6;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
