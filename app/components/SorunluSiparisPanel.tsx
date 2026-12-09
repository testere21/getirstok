"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  FileText,
  Loader2,
  PackageX,
  RefreshCw,
} from "lucide-react";
import {
  isMeaningfulProblematicRow,
  problematicCourierColorMap,
  problematicDateColorMap,
  sortProblematicRows,
  type ProblematicOrderRow,
} from "@/app/lib/problematicOrdersParse";
import {
  readProblematicOrderDaysRange,
  readProblematicOrdersState,
  type ProblematicOrdersState,
} from "@/app/lib/problematicOrdersStore";
import {
  daysInRange,
  formatYmdShort,
  isYmd,
  istanbulTodayYmd,
  normalizeRange,
  presetRange,
  type YmdRange,
} from "@/app/lib/pickerStatsPeriod";
import {
  PICKER_STATS_WAREHOUSES,
  PICKER_STATS_WAREHOUSE_IDS,
  warehouseName,
} from "@/app/lib/franchiseWarehouses";
import { useSelectedWarehouseId } from "@/app/lib/selectedWarehouse";
import { SorunluSiparisReportModal } from "./SorunluSiparisReportModal";

function rangeLabel(range: YmdRange, today: string): string {
  const year = today.slice(0, 4);
  if (range.from === range.to) return formatYmdShort(range.from, year);
  return `${formatYmdShort(range.from, year)} – ${formatYmdShort(range.to, year)}`;
}

const RANGE_STORAGE_KEY = "getirstok.sorunluSiparis.range";
const MAX_SYNC_CALLS = 40;

type WarehouseFilter = string;

type SyncStatus =
  | { kind: "idle" }
  | { kind: "running"; done: number; total: number | null }
  | { kind: "done"; processed: number; wrote: number }
  | { kind: "error"; message: string };

interface SyncResponse {
  success: boolean;
  error?: string;
  remaining?: number;
  report?: {
    sorunluRowsWritten?: number;
    sorunluKept?: number;
    sorunluRows?: number;
  } | null;
}

function readStoredRange(): YmdRange {
  const fallback = presetRange("last7", istanbulTodayYmd());
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(RANGE_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<YmdRange>;
    if (isYmd(parsed.from!) && isYmd(parsed.to!)) {
      return normalizeRange({ from: parsed.from!, to: parsed.to! });
    }
  } catch {
    /* ignore */
  }
  return fallback;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString("tr-TR", {
    timeZone: "Europe/Istanbul",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Mobil kartlarda kısa saat: 05 Ara · 19:10 */
function formatCardTime(atDisplay: string): string {
  const m = atDisplay.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/);
  if (!m) return atDisplay;
  const months = [
    "Oca",
    "Şub",
    "Mar",
    "Nis",
    "May",
    "Haz",
    "Tem",
    "Ağu",
    "Eyl",
    "Eki",
    "Kas",
    "Ara",
  ];
  return `${Number(m[3])} ${months[Number(m[2]) - 1]} · ${m[4]}:${m[5]}`;
}

function syncStatusText(sync: SyncStatus, lastSyncAt: string | null | undefined): string {
  if (sync.kind === "running") {
    return sync.total
      ? `Okunuyor (${sync.done}/${sync.total})…`
      : "Kontrol ediliyor…";
  }
  if (sync.kind === "done" && sync.processed > 0) {
    return sync.wrote > 0
      ? `${sync.processed} rapor · ${sync.wrote} satır`
      : `${sync.processed} rapor kontrol`;
  }
  if (lastSyncAt) return `Son: ${formatDateTime(lastSyncAt)}`;
  return "Henüz okunmadı";
}

export function SorunluSiparisPanel() {
  const panelWarehouseId = useSelectedWarehouseId();
  const [warehouseFilter, setWarehouseFilter] = useState<WarehouseFilter>(panelWarehouseId);
  const [range, setRange] = useState<YmdRange>(readStoredRange);
  const [state, setState] = useState<ProblematicOrdersState | null>(null);
  const [rows, setRows] = useState<ProblematicOrderRow[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sync, setSync] = useState<SyncStatus>({ kind: "idle" });
  const [loadingDays, setLoadingDays] = useState(false);
  const [cacheTick, setCacheTick] = useState(0);
  const [reportOpen, setReportOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const syncingRef = useRef(false);
  const resyncRequestedRef = useRef(false);
  const runSyncRef = useRef<() => Promise<void>>(async () => undefined);
  const today = istanbulTodayYmd();

  useEffect(() => {
    setWarehouseFilter(panelWarehouseId);
  }, [panelWarehouseId]);

  useEffect(() => {
    window.localStorage.setItem(RANGE_STORAGE_KEY, JSON.stringify(range));
  }, [range]);

  const selectedWarehouseIds = useMemo(
    () => (warehouseFilter === "all" ? [...PICKER_STATS_WAREHOUSE_IDS] : [warehouseFilter]),
    [warehouseFilter]
  );

  const refreshMeta = useCallback(async () => {
    const next = await readProblematicOrdersState();
    setState(next);
    return next;
  }, []);

  useEffect(() => {
    let cancelled = false;
    refreshMeta()
      .then(() => {
        if (!cancelled) setLoadError(null);
      })
      .catch(() => {
        if (!cancelled) setLoadError("Sorunlu sipariş durumu okunamadı. Sayfayı yenileyip tekrar deneyin.");
      });
    return () => {
      cancelled = true;
    };
  }, [refreshMeta]);

  useEffect(() => {
    let cancelled = false;
    setLoadingDays(true);
    (async () => {
      try {
        const all: ProblematicOrderRow[] = [];
        await Promise.all(
          selectedWarehouseIds.map(async (warehouseId) => {
            const dayRows = await readProblematicOrderDaysRange(warehouseId, range.from, range.to);
            all.push(...dayRows);
          })
        );
        if (!cancelled) {
          setRows(sortProblematicRows(all.filter(isMeaningfulProblematicRow)));
          setLoadError(null);
        }
      } catch {
        if (!cancelled) {
          setLoadError("Sorunlu sipariş verileri okunamadı. Sayfayı yenileyip tekrar deneyin.");
        }
      } finally {
        if (!cancelled) setLoadingDays(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [range.from, range.to, selectedWarehouseIds, cacheTick]);

  const runSync = useCallback(async (): Promise<void> => {
    if (syncingRef.current) {
      resyncRequestedRef.current = true;
      return;
    }
    syncingRef.current = true;
    resyncRequestedRef.current = false;
    setSync({ kind: "running", done: 0, total: null });
    let done = 0;
    let total: number | null = null;
    let wrote = 0;
    try {
      for (let i = 0; i < MAX_SYNC_CALLS; i++) {
        const res = await fetch("/api/picker-stats/sync", { method: "POST" });
        const data = (await res.json().catch(() => null)) as SyncResponse | null;
        if (!res.ok || !data?.success) {
          throw new Error(data?.error ?? "Raporlar okunamadı.");
        }
        if (!data.report) break;
        done++;
        wrote += data.report.sorunluRowsWritten ?? 0;
        total ??= done + (data.remaining ?? 0);
        setSync({ kind: "running", done, total });
        if (!data.remaining) break;
      }
      setSync({ kind: "done", processed: done, wrote });
      if (wrote > 0 || done > 0) setCacheTick((t) => t + 1);
      await refreshMeta();
    } catch (error) {
      setSync({
        kind: "error",
        message: error instanceof Error ? error.message : "Raporlar okunamadı.",
      });
    } finally {
      syncingRef.current = false;
      if (resyncRequestedRef.current) void runSyncRef.current();
    }
  }, [refreshMeta]);

  useEffect(() => {
    runSyncRef.current = runSync;
  }, [runSync]);

  const dateColors = useMemo(() => problematicDateColorMap(rows), [rows]);
  const courierColors = useMemo(() => problematicCourierColorMap(rows), [rows]);
  const dataReady = !loadingDays && state != null;
  const warehouseLabel =
    warehouseFilter === "all" ? "Tüm depolar" : warehouseName(warehouseFilter);
  const rangeSummary =
    range.from === range.to
      ? formatYmdShort(range.from)
      : `${formatYmdShort(range.from)} – ${formatYmdShort(range.to)}`;

  const rangeDays = useMemo(() => daysInRange(range), [range]);
  /** Sorunlu kayıt olmayan gün normal olabilir; yalnızca henüz veri gelmemiş günleri uyar. */
  const missingStatDayLabels = useMemo(() => {
    if (warehouseFilter === "all" || loadingDays) return [];
    const latestDay = state?.latestDay ?? null;
    const year = today.slice(0, 4);
    return rangeDays
      .filter((ymd) => latestDay == null || ymd > latestDay)
      .map((ymd) => formatYmdShort(ymd, year));
  }, [warehouseFilter, loadingDays, state?.latestDay, rangeDays, today]);

  return (
    <div className="flex flex-col gap-3 sm:gap-4">
      {/* Mobil üst bar */}
      <div className="flex items-start justify-between gap-2 sm:hidden">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-50">
            <PackageX className="size-5 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden />
            Sorunlu Sipariş
          </h2>
          <p className="mt-0.5 truncate text-[11px] text-zinc-500" aria-live="polite">
            {syncStatusText(sync, state?.lastSyncAt)}
            {dataReady && rows.length > 0 ? ` · ${rows.length} kayıt` : ""}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => void runSync()}
            disabled={sync.kind === "running"}
            className="inline-flex size-10 items-center justify-center rounded-full border border-zinc-200 bg-white text-zinc-700 disabled:opacity-60 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-200"
            aria-label="Raporları oku"
          >
            <RefreshCw className={`size-4 ${sync.kind === "running" ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            onClick={() => setReportOpen(true)}
            disabled={warehouseFilter === "all" || !dataReady || rows.length === 0}
            className="inline-flex size-10 items-center justify-center rounded-full bg-violet-700 text-white disabled:opacity-40"
            aria-label="Rapor al"
          >
            <FileText className="size-4" />
          </button>
        </div>
      </div>

      {/* Masaüstü üst bar (eski düzen) */}
      <div className="hidden flex-wrap items-center justify-between gap-2 sm:flex">
        <h2 className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-50">
          <PackageX className="size-5 text-teal-600 dark:text-teal-400" aria-hidden />
          Sorunlu Sipariş
        </h2>
        <div className="flex items-center gap-2">
          <span className="text-xs text-zinc-500 dark:text-zinc-400" aria-live="polite">
            {sync.kind === "running"
              ? sync.total
                ? `Eksik raporlar tamamlanıyor (${sync.done}/${sync.total})…`
                : "Eksik raporlar kontrol ediliyor…"
              : sync.kind === "done" && sync.processed > 0
                ? sync.wrote > 0
                  ? `${sync.processed} rapor işlendi, ${sync.wrote} sorunlu satır kaydedildi`
                  : `${sync.processed} rapor kontrol edildi`
                : state?.lastSyncAt
                  ? `Kayıtlı veri · son yazım ${formatDateTime(state.lastSyncAt)}`
                  : "Kayıtlı veri yoksa Raporları Oku ile çek"}
          </span>
          <button
            type="button"
            onClick={() => void runSync()}
            disabled={sync.kind === "running"}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 text-sm font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
          >
            <RefreshCw className={`size-4 ${sync.kind === "running" ? "animate-spin" : ""}`} aria-hidden />
            Raporları Oku
          </button>
        </div>
      </div>

      {sync.kind === "error" && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>Raporlar okunamadı: {sync.message} Tablo eldeki verilerle gösteriliyor.</span>
        </div>
      )}
      {loadError && (
        <div className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>{loadError}</span>
        </div>
      )}

      {/* Mobil: özet + açılır filtre */}
      <div className="sm:hidden">
        <button
          type="button"
          onClick={() => setFiltersOpen((o) => !o)}
          className="flex w-full min-h-[44px] items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-white px-3 text-left dark:border-zinc-700 dark:bg-zinc-900"
          aria-expanded={filtersOpen}
        >
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium text-zinc-900 dark:text-zinc-50">
              {warehouseLabel}
            </span>
            <span className="block truncate text-[11px] text-zinc-500">{rangeSummary}</span>
          </span>
          <ChevronDown
            className={`size-4 shrink-0 text-zinc-400 transition ${filtersOpen ? "rotate-180" : ""}`}
            aria-hidden
          />
        </button>
        {filtersOpen && (
          <div className="mt-2 flex flex-col gap-3 rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-700 dark:bg-zinc-900/60">
            <label className="flex flex-col gap-1 text-xs font-medium text-zinc-500">
              Depo
              <select
                value={warehouseFilter}
                onChange={(e) => setWarehouseFilter(e.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-zinc-200 bg-white px-3 text-sm font-medium text-zinc-900 dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-100"
              >
                <option value="all">Tüm depolar</option>
                {PICKER_STATS_WAREHOUSES.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1 text-xs font-medium text-zinc-500">
                Başlangıç
                <input
                  type="date"
                  value={range.from}
                  onChange={(e) =>
                    setRange((r) => normalizeRange({ from: e.target.value, to: r.to }))
                  }
                  className="min-h-[44px] w-full rounded-xl border border-zinc-200 bg-white px-2.5 text-sm dark:border-zinc-600 dark:bg-zinc-900"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-zinc-500">
                Bitiş
                <input
                  type="date"
                  value={range.to}
                  onChange={(e) =>
                    setRange((r) => normalizeRange({ from: r.from, to: e.target.value }))
                  }
                  className="min-h-[44px] w-full rounded-xl border border-zinc-200 bg-white px-2.5 text-sm dark:border-zinc-600 dark:bg-zinc-900"
                />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setRange(presetRange("yesterday", istanbulTodayYmd()))}
                className="min-h-[36px] rounded-full bg-zinc-100 px-3 text-xs font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
              >
                Dün
              </button>
              {state?.latestDay && (
                <span className="text-[11px] text-zinc-400">
                  Veri {formatYmdShort(state.latestDay, istanbulTodayYmd().slice(0, 4))} tarihine
                  kadar
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Masaüstü filtreler (eski düzen: depo+rapor, alt satırda tarih) */}
      <div className="hidden flex-col gap-3 sm:flex">
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="radiogroup"
            aria-label="Depo"
            className="inline-flex flex-wrap rounded-lg bg-zinc-100 p-1 dark:bg-zinc-800"
          >
            {[{ id: "all", name: "Tüm depolar" }, ...PICKER_STATS_WAREHOUSES].map((w) => (
              <button
                key={w.id}
                type="button"
                role="radio"
                aria-checked={warehouseFilter === w.id}
                onClick={() => setWarehouseFilter(w.id)}
                className={`min-h-[34px] rounded-md px-3 text-sm font-medium transition ${
                  warehouseFilter === w.id
                    ? "bg-white text-teal-700 shadow-sm dark:bg-zinc-900 dark:text-teal-400"
                    : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                }`}
              >
                {w.name}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setReportOpen(true)}
            disabled={warehouseFilter === "all" || !dataReady || rows.length === 0}
            title={
              warehouseFilter === "all"
                ? "Rapor için bir depo seç"
                : "Seçili depo ve tarih aralığı için sorunlu sipariş raporu"
            }
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-violet-700 px-3 text-sm font-medium text-white shadow-sm transition hover:bg-violet-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <FileText className="size-4" aria-hidden />
            Rapor al
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="flex items-center gap-1.5 text-zinc-600 dark:text-zinc-300">
            Başlangıç
            <input
              type="date"
              value={range.from}
              onChange={(e) => setRange((r) => normalizeRange({ from: e.target.value, to: r.to }))}
              className="rounded-md border border-zinc-300 bg-white px-2 py-1.5 dark:border-zinc-600 dark:bg-zinc-900"
            />
          </label>
          <label className="flex items-center gap-1.5 text-zinc-600 dark:text-zinc-300">
            Bitiş
            <input
              type="date"
              value={range.to}
              onChange={(e) => setRange((r) => normalizeRange({ from: r.from, to: e.target.value }))}
              className="rounded-md border border-zinc-300 bg-white px-2 py-1.5 dark:border-zinc-600 dark:bg-zinc-900"
            />
          </label>
          <button
            type="button"
            onClick={() => setRange(presetRange("yesterday", istanbulTodayYmd()))}
            className="rounded-md px-2 py-1.5 text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            Dün
          </button>
          {state?.latestDay && (
            <span className="text-xs text-zinc-500 dark:text-zinc-400">
              Veri {formatYmdShort(state.latestDay, istanbulTodayYmd().slice(0, 4))} tarihine kadar
            </span>
          )}
        </div>
      </div>

      {!dataReady ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-dashed border-zinc-200 py-12 text-sm text-zinc-500 dark:border-zinc-700">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Yükleniyor…
        </div>
      ) : rows.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-200 px-4 py-12 text-center text-sm text-zinc-500 dark:border-zinc-700">
          Bu aralıkta sorunlu sipariş yok.
          <button
            type="button"
            onClick={() => void runSync()}
            className="mt-3 block w-full text-teal-700 underline dark:text-teal-400"
          >
            Raporları tekrar oku
          </button>
        </div>
      ) : (
        <>
          {/* Mobil kartlar */}
          <ul className="flex flex-col gap-2.5 md:hidden">
            {rows.map((row) => {
              const dateAccent = dateColors.get(row.orderDate);
              return (
                <li
                  key={row.id}
                  className="overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-sm dark:border-zinc-700 dark:bg-zinc-950"
                >
                  <div className="flex">
                    <div
                      className="w-1.5 shrink-0 self-stretch"
                      style={{ backgroundColor: dateAccent ?? "#e4e4e7" }}
                      aria-hidden
                    />
                    <div className="min-w-0 flex-1 px-3.5 py-3">
                      <div className="flex items-baseline justify-between gap-2">
                        <p className="truncate text-[15px] font-semibold text-zinc-900 dark:text-zinc-50">
                          {row.courierName || "—"}
                        </p>
                        <time className="shrink-0 text-[11px] tabular-nums text-zinc-400">
                          {formatCardTime(row.atDisplay)}
                        </time>
                      </div>
                      <p className="mt-0.5 truncate text-xs text-zinc-500">
                        Toplayıcı · {row.pickerName}
                      </p>
                      <p className="mt-2 text-sm font-medium text-zinc-800 dark:text-zinc-200">
                        {row.description}
                      </p>
                      {(row.productName || row.productCount > 0) && (
                        <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                          <span className="font-semibold tabular-nums text-zinc-800 dark:text-zinc-200">
                            {row.productCount}
                          </span>
                          {row.productName ? ` × ${row.productName}` : ""}
                        </p>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>

          {/* Masaüstü tablo */}
          <div className="hidden border border-black bg-white dark:border-zinc-600 dark:bg-zinc-950 md:block">
            <table className="w-full table-fixed border-collapse text-center text-sm text-black dark:text-zinc-100">
              <colgroup>
                <col className="w-[11rem]" />
                <col className="w-[9rem]" />
                <col className="w-[9rem]" />
                <col className="w-[14rem]" />
                <col className="w-[5.5rem]" />
                <col />
              </colgroup>
              <thead>
                <tr>
                  {["TARİH", "TOPLAYICI", "AD SOYAD", "AÇIKLAMA", "ÜRÜN SAYISI", "ÜRÜN"].map(
                    (label) => (
                      <th
                        key={label}
                        scope="col"
                        className="sticky top-0 z-10 border border-black px-2 py-2.5 text-[12px] font-semibold uppercase tracking-wider text-blue-800 dark:border-zinc-600 dark:text-blue-200"
                        style={{ backgroundColor: "#D6EAF8" }}
                      >
                        {label}
                      </th>
                    )
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const dateBg = dateColors.get(row.orderDate);
                  const courierBg = courierColors.get(row.id);
                  const redStyle = courierBg
                    ? { backgroundColor: courierBg, color: "#000" }
                    : undefined;
                  return (
                    <tr key={row.id} className="bg-white dark:bg-zinc-950">
                      <td
                        className="whitespace-nowrap border border-black px-2 py-1.5 tabular-nums dark:border-zinc-600"
                        style={dateBg ? { backgroundColor: dateBg, color: "#000" } : undefined}
                      >
                        {row.atDisplay}
                      </td>
                      <td className="break-words border border-black px-2 py-1.5 dark:border-zinc-600">
                        {row.pickerName}
                      </td>
                      <td
                        className="break-words border border-black px-2 py-1.5 font-bold dark:border-zinc-600"
                        style={redStyle}
                      >
                        {row.courierName}
                      </td>
                      <td
                        className="break-words border border-black px-2 py-1.5 dark:border-zinc-600"
                        style={redStyle}
                      >
                        {row.description}
                      </td>
                      <td
                        className="whitespace-nowrap border border-black px-2 py-1.5 tabular-nums dark:border-zinc-600"
                        style={redStyle}
                      >
                        {row.productCount}
                      </td>
                      <td
                        className="break-words border border-black px-2 py-1.5 text-left dark:border-zinc-600"
                        style={redStyle}
                      >
                        {row.productName}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {rows.length > 0 && (
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          <span className="sm:hidden">
            Önce tarihe, sonra kurye adına göre sıralı. Sol şerit günü gösterir.
          </span>
          <span className="hidden sm:inline">
            Satırlar önce tarihe, sonra kurye adına göre sıralanır. TARİH hücresi güne göre
            renklendirilir; kırmızı kurye bloklarında AD SOYAD ve sağındaki sütunlar boyanır.
          </span>
        </p>
      )}

      {reportOpen && warehouseFilter !== "all" && (
        <SorunluSiparisReportModal
          rows={rows}
          title={`${warehouseName(warehouseFilter)} · ${rangeLabel(range, today)}`}
          missingDayLabels={missingStatDayLabels}
          onClose={() => setReportOpen(false)}
        />
      )}
    </div>
  );
}
