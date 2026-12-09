"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Bike,
  ChevronDown,
  FileText,
  Loader2,
  RefreshCw,
} from "lucide-react";
import {
  aggregateCourierCdiRows,
  formatCourierPct,
  type CourierCdiRow,
  type CourierGrade,
  type StoredCdiCourier,
} from "@/app/lib/courierCdiMerge";
import {
  readCourierCdiDaysRange,
  readCourierCdiState,
  type CourierCdiState,
} from "@/app/lib/courierCdiStore";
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
import { CourierCdiReportModal } from "./CourierCdiReportModal";

function rangeLabel(range: YmdRange, today: string): string {
  const year = today.slice(0, 4);
  if (range.from === range.to) return formatYmdShort(range.from, year);
  return `${formatYmdShort(range.from, year)} – ${formatYmdShort(range.to, year)}`;
}

const RANGE_STORAGE_KEY = "getirstok.courierCdi.range";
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
    couriersWritten?: number;
    daysWritten?: number;
    kept?: number;
    rows?: number;
  } | null;
}

function dayCacheKey(warehouseId: string, ymd: string): string {
  return `${warehouseId}|${ymd}`;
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

function gradeRowClass(grade: CourierGrade | null): string {
  if (grade === "A++") {
    return "bg-emerald-200 text-emerald-950 dark:bg-emerald-900/50 dark:text-emerald-100";
  }
  if (grade === "A+") {
    return "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200";
  }
  if (grade === "A") {
    return "bg-amber-50 text-amber-950 dark:bg-amber-950/40 dark:text-amber-100";
  }
  return "bg-red-50 text-red-900 dark:bg-red-950/40 dark:text-red-200";
}

function gradeBadgeClass(grade: CourierGrade | null): string {
  if (grade === "A++") return "bg-emerald-800 text-white";
  if (grade === "A+") return "bg-emerald-400 text-emerald-950";
  if (grade === "A") return "bg-amber-500 text-white";
  return "bg-red-600 text-white";
}

export function KuryeCdiPanel() {
  const panelWarehouseId = useSelectedWarehouseId();
  const [warehouseFilter, setWarehouseFilter] = useState<WarehouseFilter>(panelWarehouseId);
  const [range, setRange] = useState<YmdRange>(readStoredRange);
  const [state, setState] = useState<CourierCdiState | null>(null);
  const [dayCache, setDayCache] = useState<Map<string, Record<string, StoredCdiCourier>>>(() => new Map());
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
  const rangeDays = useMemo(() => daysInRange(range), [range]);
  const dateLabel =
    range.from === range.to
      ? `${range.from} 00:00:00`
      : `${formatYmdShort(range.from)} – ${formatYmdShort(range.to)}`;

  const refreshMeta = useCallback(async () => {
    const next = await readCourierCdiState();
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
        if (!cancelled) setLoadError("Kurye CDI durumu okunamadı. Sayfayı yenileyip tekrar deneyin.");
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
        const next = new Map<string, Record<string, StoredCdiCourier>>();
        await Promise.all(
          selectedWarehouseIds.map(async (warehouseId) => {
            const days = await readCourierCdiDaysRange(warehouseId, range.from, range.to);
            for (const [ymd, couriers] of days) {
              next.set(dayCacheKey(warehouseId, ymd), couriers);
            }
          })
        );
        if (!cancelled) {
          setDayCache(next);
          setLoadError(null);
        }
      } catch {
        if (!cancelled) setLoadError("Kurye CDI verileri okunamadı. Sayfayı yenileyip tekrar deneyin.");
      } finally {
        if (!cancelled) setLoadingDays(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [range.from, range.to, selectedWarehouseIds, cacheTick]);

  /** Kurye Disiplin İndeksi raporlarını okur; her girişte otomatik çalışmaz. */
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
        const res = await fetch("/api/courier-cdi/sync", { method: "POST" });
        const data = (await res.json().catch(() => null)) as SyncResponse | null;
        if (!res.ok || !data?.success) {
          throw new Error(data?.error ?? "Raporlar okunamadı.");
        }
        if (!data.report) break;
        done++;
        wrote += data.report.couriersWritten ?? 0;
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

  const rows = useMemo<CourierCdiRow[]>(() => {
    const buckets: Array<{
      warehouseId: string;
      warehouseName: string;
      couriers: Record<string, StoredCdiCourier>;
    }> = [];
    for (const warehouseId of selectedWarehouseIds) {
      for (const ymd of rangeDays) {
        const day = dayCache.get(dayCacheKey(warehouseId, ymd));
        if (!day || Object.keys(day).length === 0) continue;
        buckets.push({
          warehouseId,
          warehouseName: warehouseName(warehouseId),
          couriers: day,
        });
      }
    }
    return aggregateCourierCdiRows(buckets, dateLabel, {
      mergeAcrossWarehouses: warehouseFilter === "all",
    });
  }, [dayCache, dateLabel, rangeDays, selectedWarehouseIds, warehouseFilter]);

  const dataReady = !loadingDays && state != null;
  const warehouseLabel =
    warehouseFilter === "all" ? "Tüm depolar" : warehouseName(warehouseFilter);
  const rangeSummary =
    range.from === range.to
      ? formatYmdShort(range.from)
      : `${formatYmdShort(range.from)} – ${formatYmdShort(range.to)}`;

  const missingStatDayLabels = useMemo(() => {
    if (warehouseFilter === "all" || loadingDays) return [];
    const latestDay = state?.latestDay ?? null;
    const year = today.slice(0, 4);
    return rangeDays
      .filter((ymd) => {
        if (latestDay != null && ymd > latestDay) return true;
        const day = dayCache.get(dayCacheKey(warehouseFilter, ymd));
        if (day == null) return true;
        return Object.keys(day).length === 0;
      })
      .map((ymd) => formatYmdShort(ymd, year));
  }, [warehouseFilter, loadingDays, state?.latestDay, rangeDays, dayCache, today]);

  const syncStatusDesktop =
    sync.kind === "running"
      ? sync.total
        ? `Disiplin raporları okunuyor (${sync.done}/${sync.total})…`
        : "Kurye Disiplin İndeksi okunuyor…"
      : sync.kind === "done" && sync.processed > 0
        ? sync.wrote > 0
          ? `${sync.processed} rapor işlendi, ${sync.wrote} kurye günü kaydedildi`
          : `${sync.processed} rapor kontrol edildi`
        : state?.lastSyncAt
          ? `Kayıtlı veri · son yazım ${formatDateTime(state.lastSyncAt)}`
          : "Kayıtlı veri yoksa Raporları Oku ile çek";

  const syncStatusMobile =
    sync.kind === "running"
      ? sync.total
        ? `Okunuyor (${sync.done}/${sync.total})…`
        : "Kontrol ediliyor…"
      : sync.kind === "done" && sync.processed > 0
        ? sync.wrote > 0
          ? `${sync.processed} rapor · ${sync.wrote} kurye`
          : `${sync.processed} rapor kontrol`
        : state?.lastSyncAt
          ? `Son: ${formatDateTime(state.lastSyncAt)}`
          : "Henüz okunmadı";

  return (
    <div className="flex flex-col gap-3 sm:gap-4">
      {/* Mobil üst bar */}
      <div className="flex items-start justify-between gap-2 sm:hidden">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-50">
            <Bike className="size-5 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden />
            Kurye CDI
          </h2>
          <p className="mt-0.5 truncate text-[11px] text-zinc-500" aria-live="polite">
            {syncStatusMobile}
            {dataReady && rows.length > 0 ? ` · ${rows.length} kurye` : ""}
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

      {/* Masaüstü üst bar */}
      <div className="hidden flex-wrap items-center justify-between gap-2 sm:flex">
        <h2 className="flex items-center gap-2 text-base font-semibold text-zinc-900 dark:text-zinc-50">
          <Bike className="size-5 text-teal-600 dark:text-teal-400" aria-hidden />
          Kurye CDI
        </h2>
        <div className="flex items-center gap-2">
          <span className="text-xs text-zinc-500 dark:text-zinc-400" aria-live="polite">
            {syncStatusDesktop}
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

      {/* Mobil filtre özeti */}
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

      {/* Masaüstü filtreler */}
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
                : "Seçili depo ve tarih aralığı için CDI raporu"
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
          Bu aralık için CDI yok.
          <button
            type="button"
            onClick={() => void runSync()}
            className="mt-3 block w-full text-teal-700 underline sm:mt-2 sm:inline sm:w-auto dark:text-teal-400"
          >
            Raporları oku
          </button>
        </div>
      ) : (
        <>
          {/* Mobil kartlar */}
          <ul className="flex flex-col gap-2.5 md:hidden">
            {rows.map((row) => (
              <li
                key={row.key}
                className={`overflow-hidden rounded-2xl border border-zinc-200 shadow-sm dark:border-zinc-700 ${gradeRowClass(row.grade)}`}
              >
                <div className="px-3.5 py-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-[15px] font-semibold">
                        {row.name}
                        {row.excluded ? (
                          <span className="ml-1 text-[10px] font-normal opacity-70">(yeni)</span>
                        ) : null}
                      </p>
                      <p className="mt-0.5 truncate text-xs opacity-80">
                        {row.warehouseName} · {row.dateLabel}
                      </p>
                    </div>
                    <span
                      className={`inline-flex min-w-[2.5rem] shrink-0 justify-center rounded-md px-2 py-1 text-xs font-bold ${gradeBadgeClass(row.grade)}`}
                    >
                      {row.grade ?? "—"}
                    </span>
                  </div>
                  <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-lg bg-black/5 px-2 py-1.5 dark:bg-white/10">
                      <p className="text-[10px] uppercase tracking-wide opacity-70">Sipariş</p>
                      <p className="text-sm font-semibold tabular-nums">{row.orderCount}</p>
                    </div>
                    <div className="rounded-lg bg-black/5 px-2 py-1.5 dark:bg-white/10">
                      <p className="text-[10px] uppercase tracking-wide opacity-70">Disiplin</p>
                      <p className="text-sm font-semibold tabular-nums">
                        {formatCourierPct(row.disciplineScore)}
                      </p>
                    </div>
                    <div className="rounded-lg bg-black/5 px-2 py-1.5 dark:bg-white/10">
                      <p className="text-[10px] uppercase tracking-wide opacity-70">Görme</p>
                      <p className="text-sm font-semibold tabular-nums">
                        {formatCourierPct(row.seeScore)}
                      </p>
                    </div>
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-2 text-center text-[11px]">
                    <div>
                      <p className="opacity-60">El değ.</p>
                      <p className="font-medium tabular-nums">{formatCourierPct(row.handScore)}</p>
                    </div>
                    <div>
                      <p className="opacity-60">Yolda</p>
                      <p className="font-medium tabular-nums">{formatCourierPct(row.roadScore)}</p>
                    </div>
                    <div>
                      <p className="opacity-60">Dönüş</p>
                      <p className="font-medium tabular-nums">{formatCourierPct(row.returnScore)}</p>
                    </div>
                  </div>
                </div>
              </li>
            ))}
          </ul>

          {/* Masaüstü tablo */}
          <div className="hidden overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-700 md:block">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-zinc-50 text-xs uppercase tracking-wide text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400">
                <tr>
                  <th className="px-3 py-2 font-semibold">Ad Soyad</th>
                  <th className="px-3 py-2 font-semibold">Depo</th>
                  <th className="px-3 py-2 font-semibold">Tarih</th>
                  <th className="px-3 py-2 font-semibold text-right">Sipariş</th>
                  <th className="px-3 py-2 font-semibold text-right">Görme</th>
                  <th className="px-3 py-2 font-semibold text-right">El Değiştirme</th>
                  <th className="px-3 py-2 font-semibold text-right">Yolda</th>
                  <th className="px-3 py-2 font-semibold text-right">Geri Dönüş</th>
                  <th className="px-3 py-2 font-semibold text-right">Disiplin</th>
                  <th className="px-3 py-2 font-semibold text-center">Harf</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.key} className={gradeRowClass(row.grade)}>
                    <td className="px-3 py-2 font-medium">
                      {row.name}
                      {row.excluded ? (
                        <span className="ml-1 text-[10px] font-normal opacity-70">(yeni)</span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">{row.warehouseName}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{row.dateLabel}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{row.orderCount}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatCourierPct(row.seeScore)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatCourierPct(row.handScore)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatCourierPct(row.roadScore)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatCourierPct(row.returnScore)}</td>
                    <td className="px-3 py-2 text-right tabular-nums font-semibold">
                      {formatCourierPct(row.disciplineScore)}
                    </td>
                    <td className="px-3 py-2 text-center">
                      <span
                        className={`inline-flex min-w-[2.5rem] justify-center rounded px-1.5 py-0.5 text-xs font-bold ${gradeBadgeClass(row.grade)}`}
                      >
                        {row.grade ?? "—"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {rows.length > 0 && (
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          Skorlar CDI sipariş ortalamasıdır. Kurye, o günkü son siparişinin deposunda tek satır
          olarak toplanır.
        </p>
      )}

      {reportOpen && warehouseFilter !== "all" && (
        <CourierCdiReportModal
          rows={rows.filter((r) => r.orderCount > 0)}
          title={`${warehouseName(warehouseFilter)} · ${rangeLabel(range, today)}`}
          missingDayLabels={missingStatDayLabels}
          onClose={() => setReportOpen(false)}
        />
      )}
    </div>
  );
}
