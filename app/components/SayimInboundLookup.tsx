"use client";

import { useState } from "react";
import { AlertTriangle, Search, X } from "lucide-react";
import type { CatalogProduct } from "@/app/lib/types";
import {
  INBOUND_LOOKUP_MAX_BARCODES,
  formatInboundRangeLabel,
  formatIstanbulYmdLong,
  formatShortReceivedAgoLabel,
  latestShortHitYmd,
  parseInboundLookupBarcodes,
  type InboundLookupStatus,
} from "@/app/lib/inboundShortReceived";

type LookupHit = {
  deliveryId: string;
  transferOrderNumber: string | null;
  orderedCount: number | null;
  receivedCount: number | null;
  kind: "short" | "over" | "ok" | "unknown";
  ymd?: string | null;
};

type LookupRow = {
  barcode: string;
  productId: string | null;
  status: InboundLookupStatus;
  hits: LookupHit[];
};

function statusCopy(
  status: InboundLookupStatus,
  hits: LookupHit[] = []
): {
  label: string;
  className: string;
} {
  switch (status) {
    case "short": {
      const ymd = latestShortHitYmd(hits);
      return {
        label:
          (ymd && formatShortReceivedAgoLabel(ymd)) ||
          "Son iki ayda sevkiyatta eksik alındı",
        className: "text-red-700 dark:text-red-300",
      };
    }
    case "over":
      return {
        label: "Son iki ayda sevkiyatta fazla alınmış",
        className: "text-amber-700 dark:text-amber-300",
      };
    case "ok":
      return {
        label: "Son iki ayda teslimatlarda sipariş = alınan",
        className: "text-emerald-700 dark:text-emerald-300",
      };
    case "none":
      return {
        label: "Son iki ayda transfer teslimatı yok",
        className: "text-zinc-600 dark:text-zinc-300",
      };
    case "unresolved":
      return {
        label: "Ürün kimliği bulunamadı",
        className: "text-red-700 dark:text-red-300",
      };
    case "unchecked":
      return {
        label: "Teslimat detayı alınamadı",
        className: "text-red-700 dark:text-red-300",
      };
  }
}

function hitKindLabel(kind: LookupHit["kind"]): string {
  if (kind === "short") return "eksik";
  if (kind === "over") return "fazla";
  if (kind === "ok") return "tam";
  return "?";
}

export function SayimInboundLookup({
  warehouseId,
  catalogByBarcode,
}: {
  warehouseId: string;
  catalogByBarcode: Map<string, CatalogProduct>;
}) {
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [month, setMonth] = useState<string | null>(null);
  const [rows, setRows] = useState<LookupRow[] | null>(null);

  const productName = (barcode: string) => {
    const product =
      catalogByBarcode.get(barcode) ?? catalogByBarcode.get(barcode.trim());
    return product?.name?.trim() || null;
  };

  const runLookup = async () => {
    const barcodes = parseInboundLookupBarcodes(query).slice(
      0,
      INBOUND_LOOKUP_MAX_BARCODES
    );
    if (barcodes.length === 0) {
      setError("En az bir barkod yazın.");
      setRows(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/warehouse-transfer/short-received", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ warehouseId, barcodes, mode: "lookup" }),
      });
      const data = (await res.json()) as {
        success?: unknown;
        error?: unknown;
        month?: unknown;
        lookups?: unknown;
      };
      if (!res.ok || data.success === false) {
        setRows(null);
        setError(
          typeof data.error === "string" && data.error.trim()
            ? data.error.trim()
            : "Sevkiyat kontrol edilemedi"
        );
        return;
      }
      const lookups = Array.isArray(data.lookups) ? data.lookups : [];
      const parsed: LookupRow[] = [];
      for (const item of lookups) {
        if (!item || typeof item !== "object") continue;
        const rec = item as LookupRow;
        if (typeof rec.barcode !== "string" || !rec.barcode) continue;
        parsed.push({
          barcode: rec.barcode,
          productId: rec.productId ?? null,
          status: rec.status,
          hits: Array.isArray(rec.hits)
            ? rec.hits.map((hit) => ({
                ...hit,
                ymd:
                  hit && typeof hit === "object" && typeof hit.ymd === "string"
                    ? hit.ymd
                    : null,
              }))
            : [],
        });
      }
      setMonth(typeof data.month === "string" ? data.month : null);
      setRows(parsed);
    } catch {
      setRows(null);
      setError("Sevkiyat kontrol edilemedi");
    } finally {
      setLoading(false);
    }
  };

  const closeLookup = () => {
    setQuery("");
    setRows(null);
    setError(null);
    setMonth(null);
  };

  const hasLookup = Boolean(query || error || rows);

  return (
    <div className="border-b border-zinc-200 bg-white px-3 py-2 dark:border-zinc-700 dark:bg-zinc-900/40">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void runLookup();
        }}
      >
        <label className="sr-only" htmlFor="sayim-inbound-barcode">
          Barkod ile son iki ay eksik alım sorgula
        </label>
        <input
          id="sayim-inbound-barcode"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Barkod yaz — son iki ayda eksik alındı mı?"
          className="min-w-[12rem] flex-1 rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs text-zinc-900 placeholder:text-zinc-400 dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500"
        />
        <button
          type="submit"
          disabled={loading || !warehouseId}
          className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg bg-zinc-900 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
        >
          <Search className="size-3.5" aria-hidden />
          {loading ? "Bakılıyor…" : "Bak"}
        </button>
        {hasLookup ? (
          <button
            type="button"
            onClick={closeLookup}
            className="inline-flex min-h-[32px] items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-zinc-600 transition hover:bg-zinc-200 dark:text-zinc-300 dark:hover:bg-zinc-700"
            aria-label="Aramayı kapat"
            title="Kapat"
          >
            <X className="size-3.5" aria-hidden />
            Kapat
          </button>
        ) : null}
      </form>

      {error ? (
        <p
          role="alert"
          className="mt-2 flex items-start gap-1.5 text-xs font-medium text-red-700 dark:text-red-300"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {error}
        </p>
      ) : null}

      {rows ? (
        <ul className="mt-2 space-y-1.5">
          {month ? (
            <li className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {formatInboundRangeLabel(month)} Transfer Teslimat
            </li>
          ) : null}
          {rows.map((row) => {
            const copy = statusCopy(row.status, row.hits);
            const name = productName(row.barcode);
            return (
              <li
                key={row.barcode}
                className="rounded-lg bg-zinc-50 px-2.5 py-1.5 dark:bg-zinc-800/60"
              >
                <p className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
                  {name || row.barcode}
                  {name ? (
                    <span className="ml-1.5 font-normal tabular-nums text-zinc-500 dark:text-zinc-400">
                      {row.barcode}
                    </span>
                  ) : null}
                </p>
                <p className={`text-[11px] font-medium ${copy.className}`}>
                  {copy.label}
                </p>
                {row.hits.length > 0 ? (
                  <ul className="mt-1 space-y-0.5 font-mono text-[11px] tabular-nums text-zinc-600 dark:text-zinc-300">
                    {row.hits.map((hit) => (
                      <li key={`${hit.deliveryId}-${hit.kind}`}>
                        {hitKindLabel(hit.kind)}
                        {hit.ymd && formatIstanbulYmdLong(hit.ymd)
                          ? ` · ${formatIstanbulYmdLong(hit.ymd)}`
                          : ""}{" "}
                        · {hit.transferOrderNumber || hit.deliveryId.slice(-6)} ·
                        sipariş {hit.orderedCount ?? "—"} / alınan{" "}
                        {hit.receivedCount ?? "—"}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
