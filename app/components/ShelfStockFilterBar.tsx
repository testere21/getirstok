"use client";

import type { ShelfStockFilter } from "@/app/lib/shelfStockFilter";

const PRESETS: { label: string; filter: ShelfStockFilter }[] = [
  { label: "Tümü", filter: { kind: "all" } },
  { label: "stok 0", filter: { kind: "eq", value: 0 } },
  { label: "stok 1", filter: { kind: "eq", value: 1 } },
  { label: "stok 2", filter: { kind: "eq", value: 2 } },
];

function sameFilter(a: ShelfStockFilter, b: ShelfStockFilter): boolean {
  if (a.kind === "all" && b.kind === "all") return true;
  if (a.kind === "eq" && b.kind === "eq") return a.value === b.value;
  return false;
}

export function ShelfStockFilterBar({
  value,
  onChange,
  loading,
  matchedCount,
  totalCount,
  error,
}: {
  value: ShelfStockFilter;
  onChange: (next: ShelfStockFilter) => void;
  loading: boolean;
  matchedCount: number;
  totalCount: number;
  error: string | null;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {PRESETS.map((preset) => {
        const active = sameFilter(value, preset.filter);
        return (
          <button
            key={preset.label}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(preset.filter)}
            className={`rounded-lg px-2 py-1 text-xs font-medium transition ${
              active
                ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                : "text-zinc-600 hover:bg-zinc-200 dark:text-zinc-300 dark:hover:bg-zinc-700"
            }`}
          >
            {preset.label}
          </button>
        );
      })}
      {loading ? (
        <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
          Raf stoğu yükleniyor…
        </span>
      ) : value.kind !== "all" ? (
        <span className="text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
          {matchedCount}/{totalCount}
        </span>
      ) : null}
      {error ? (
        <span className="text-[11px] font-medium text-red-600 dark:text-red-400">
          {error}
        </span>
      ) : null}
    </div>
  );
}
