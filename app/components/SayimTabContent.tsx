"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowLeftRight, ChevronDown, Package, Scale, X } from "lucide-react";
import { EmptyState } from "./EmptyState";
import { SayimChangeModal } from "./SayimChangeModal";
import { formatTryPriceTRY } from "@/app/lib/utils";
import {
  SAYIM_DEFAULT_LOSS_LIMIT_TRY,
  groupKey,
  matchSayimItems,
  summarizeSayimResult,
  type SayimCandidate,
  type SayimGroup,
  type SayimSkipped,
} from "@/app/lib/sayimMatch";
import { upsertSupplementalCatalogProduct } from "@/app/lib/supplementalCatalogProductService";
import type { CatalogProduct, StockItemWithId } from "@/app/lib/types";

const LOSS_LIMIT_STORAGE_KEY = "getirstok.sayim.lossLimitTry";
const DEPTH_STORAGE_KEY = "getirstok.sayim.depth";
const CATEGORY_OVERRIDE_STORAGE_KEY = "getirstok.sayim.categoryByBarcode.v2";
const CATEGORY_OVERRIDE_STORAGE_KEY_LEGACY =
  "getirstok.sayim.categoryByBarcode";

type SayimDepth = "main" | "sub";

interface SayimTabContentProps {
  /** Seçili depo: güncel raf stoğu bu deponun stoğundan okunur */
  warehouseId: string;
  missingItems: StockItemWithId[];
  extraItems: StockItemWithId[];
  /** Ana + alternatif barkodları içeren katalog haritası */
  catalogByBarcode: Map<string, CatalogProduct>;
  /** Onaylanan change'i uygular: gruptaki tüm kayıtları siler. Hata durumunda kendisi bildirir. */
  onApplyChange: (group: SayimGroup) => Promise<void>;
  /** Katalog kategorisi kaydedilince üst bileşen kataloğu yenilesin */
  onCatalogReload?: () => void;
}

type CategoryOverride = { category: string; subCategory?: string };

function encodeCategoryValue(category: string, subCategory?: string): string {
  return `${category}\t${subCategory ?? ""}`;
}

function parseCategoryValue(value: string): CategoryOverride | null {
  const tab = value.indexOf("\t");
  if (tab < 0) return null;
  const category = value.slice(0, tab).trim();
  const subCategory = value.slice(tab + 1).trim();
  if (!category) return null;
  return subCategory ? { category, subCategory } : { category };
}

function buildCategorySelectGroups(catalog: Map<string, CatalogProduct>): {
  label: string;
  options: { value: string; label: string }[];
}[] {
  const byMain = new Map<string, Set<string>>();
  for (const p of catalog.values()) {
    const category = p.category?.trim();
    if (!category) continue;
    let subs = byMain.get(category);
    if (!subs) {
      subs = new Set();
      byMain.set(category, subs);
    }
    const sub = p.subCategory?.trim();
    if (sub) subs.add(sub);
  }
  return [...byMain.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], "tr"))
    .map(([label, subs]) => ({
      label,
      options: [
        { value: encodeCategoryValue(label), label: `${label} (ana)` },
        ...[...subs]
          .sort((a, b) => a.localeCompare(b, "tr"))
          .map((sub) => ({
            value: encodeCategoryValue(label, sub),
            label: sub,
          })),
      ],
    }));
}

function readCategoryOverrides(): Record<string, CategoryOverride> {
  try {
    const raw = window.localStorage.getItem(CATEGORY_OVERRIDE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, CategoryOverride> = {};
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (!val || typeof val !== "object") continue;
      const rec = val as { category?: unknown; subCategory?: unknown };
      if (typeof rec.category !== "string" || !rec.category.trim()) continue;
      out[key] = {
        category: rec.category.trim(),
        ...(typeof rec.subCategory === "string" && rec.subCategory.trim()
          ? { subCategory: rec.subCategory.trim() }
          : {}),
      };
    }
    return out;
  } catch {
    return {};
  }
}

const SKIP_REASON_LABEL: Record<SayimSkipped["reason"], string> = {
  no_category: "kategorisi yok",
  no_price: "fiyatı yok",
  no_quantity: "adedi sıfır",
};

function normalizeBarcode(barcode: string): string {
  return barcode.trim().replace(/\s+/g, "");
}

/** Net tutar rengi: kâr yeşil, zarar kırmızı, başabaş nötr. */
function netToneClass(net: number): string {
  if (net > 0) return "text-emerald-600 dark:text-emerald-400";
  if (net < 0) return "text-red-600 dark:text-red-400";
  return "text-zinc-600 dark:text-zinc-300";
}

function formatNet(net: number): string {
  return net > 0 ? `+${formatTryPriceTRY(net)}` : formatTryPriceTRY(net);
}

/** Eşleşme kartındaki tek taraf (fazla veya eksik) */
function SayimSideRow({
  side,
  candidate,
}: {
  side: "extra" | "missing";
  candidate: SayimCandidate;
}) {
  const isExtra = side === "extra";
  return (
    <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
      <div className="flex min-w-0 items-center gap-2">
        {candidate.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- harici CDN ürün görseli
          <img
            src={candidate.imageUrl}
            alt=""
            className="size-9 shrink-0 rounded-md border border-zinc-200 object-contain dark:border-zinc-700"
          />
        ) : (
          <span className="flex size-9 shrink-0 items-center justify-center rounded-md border border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800">
            <Package className="size-4 text-zinc-400" aria-hidden />
          </span>
        )}
        <span
          className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white"
          style={{
            backgroundColor: isExtra
              ? "var(--color-extra)"
              : "var(--color-missing)",
          }}
        >
          {isExtra ? "Fazla" : "Eksik"}
        </span>
        <span className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
          {candidate.name || "İsimsiz ürün"}
        </span>
      </div>
      <span className="shrink-0 pl-1 text-xs tabular-nums text-zinc-600 sm:pl-0 sm:text-sm dark:text-zinc-300">
        {candidate.sourceQuantity > candidate.quantity
          ? `${candidate.quantity}/${candidate.sourceQuantity} ad`
          : `${candidate.quantity} ad`}{" "}
        × {formatTryPriceTRY(candidate.unitPrice)} ={" "}
        <strong className="font-semibold text-zinc-900 dark:text-zinc-100">
          {formatTryPriceTRY(candidate.total)}
        </strong>
      </span>
    </div>
  );
}

function SayimGroupCard({
  group,
  applying,
  onRequestChange,
}: {
  group: SayimGroup;
  applying: boolean;
  onRequestChange: (group: SayimGroup) => void;
}) {
  const recordCount = group.extras.length + group.missings.length;
  const hasPartial = [...group.extras, ...group.missings].some(
    (c) => c.sourceQuantity > c.quantity
  );
  return (
    <li className="rounded-xl border border-zinc-200 bg-white p-3 shadow-sm dark:border-zinc-700 dark:bg-zinc-800">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="truncate rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:bg-zinc-700 dark:text-zinc-300">
          {group.category}
        </span>
        <span
          className={`shrink-0 text-sm font-bold tabular-nums ${netToneClass(group.net)}`}
        >
          {formatNet(group.net)}
        </span>
      </div>

      <div className="space-y-1.5">
        {group.extras.map((c) => (
          <SayimSideRow key={c.id} side="extra" candidate={c} />
        ))}
        {group.missings.map((c) => (
          <SayimSideRow key={c.id} side="missing" candidate={c} />
        ))}
      </div>

      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-zinc-100 pt-2.5 dark:border-zinc-700/60">
        <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
          {hasPartial
            ? `Eşleşen adetler kapanır, kalan listede durur (${recordCount})`
            : `Gruptaki kayıtlar kapanır (${recordCount})`}
        </span>
        <button
          type="button"
          onClick={() => onRequestChange(group)}
          disabled={applying}
          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
        >
          <ArrowLeftRight className="size-3.5" aria-hidden />
          {applying ? "Uygulanıyor…" : "Change yap"}
        </button>
      </div>
    </li>
  );
}

/** Katlanır alt bölüm — varsayılan kapalı */
function CollapsibleSection({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (count === 0) return null;

  return (
    <div className="border-t border-zinc-200 dark:border-zinc-700">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex min-h-[44px] w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-sm font-medium text-zinc-700 transition hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-700/50"
      >
        <span>
          {title}{" "}
          <span className="tabular-nums text-zinc-500 dark:text-zinc-400">
            ({count})
          </span>
        </span>
        <ChevronDown
          className={`size-4 shrink-0 transition-transform duration-200 motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
          aria-hidden
        />
      </button>
      {open && <div className="px-3 pb-3">{children}</div>}
    </div>
  );
}

function PlainCandidateList({
  candidates,
  side,
}: {
  candidates: SayimCandidate[];
  side: "missing" | "extra";
}) {
  return (
    <ul className="space-y-1">
      {candidates.map((c) => (
        <li
          key={c.id}
          className="flex items-center justify-between gap-2 rounded-lg bg-zinc-50 px-2.5 py-1.5 text-xs dark:bg-zinc-900/40"
        >
          <span className="min-w-0 truncate text-zinc-800 dark:text-zinc-200">
            <span
              className="mr-1.5 font-semibold"
              style={{
                color:
                  side === "extra"
                    ? "var(--color-extra)"
                    : "var(--color-missing)",
              }}
            >
              {side === "extra" ? "Fazla" : "Eksik"}
            </span>
            {c.name || "İsimsiz ürün"}
          </span>
          <span className="shrink-0 tabular-nums text-zinc-500 dark:text-zinc-400">
            {c.quantity} ad · {formatTryPriceTRY(c.total)} · {c.category}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function SayimTabContent({
  warehouseId,
  missingItems,
  extraItems,
  catalogByBarcode,
  onApplyChange,
  onCatalogReload,
}: SayimTabContentProps) {
  const [lossLimit, setLossLimit] = useState(SAYIM_DEFAULT_LOSS_LIMIT_TRY);
  const [depth, setDepth] = useState<SayimDepth>("sub");
  const [confirmGroup, setConfirmGroup] = useState<SayimGroup | null>(null);
  const [applyingKey, setApplyingKey] = useState<string | null>(null);
  const [categoryOverrides, setCategoryOverrides] = useState<
    Record<string, CategoryOverride>
  >({});
  const [savingBarcode, setSavingBarcode] = useState<string | null>(null);
  const [pendingCategory, setPendingCategory] = useState<{
    row: SayimSkipped;
    value: string;
  } | null>(null);

  // Ayarlar mount sonrası okunur; sunucu render'ı ile uyumsuzluk olmasın.
  useEffect(() => {
    try {
      const storedLimit = window.localStorage.getItem(LOSS_LIMIT_STORAGE_KEY);
      if (storedLimit != null) {
        const parsed = Number(storedLimit);
        if (Number.isFinite(parsed) && parsed >= 0) setLossLimit(parsed);
      }
      const storedDepth = window.localStorage.getItem(DEPTH_STORAGE_KEY);
      if (storedDepth === "main" || storedDepth === "sub") setDepth(storedDepth);
      try {
        window.localStorage.removeItem(CATEGORY_OVERRIDE_STORAGE_KEY_LEGACY);
      } catch {
        /* yok sayılır */
      }
      setCategoryOverrides(readCategoryOverrides());
    } catch {
      /* localStorage kapalı olabilir */
    }
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(LOSS_LIMIT_STORAGE_KEY, String(lossLimit));
      window.localStorage.setItem(DEPTH_STORAGE_KEY, depth);
    } catch {
      /* yok sayılır */
    }
  }, [lossLimit, depth]);

  const result = useMemo(() => {
    const lookup = (barcode: string) =>
      catalogByBarcode.get(barcode) ??
      catalogByBarcode.get(normalizeBarcode(barcode));

    // Kaydın kendi görseli yoksa katalogdakini kullan
    const withImage = (items: StockItemWithId[]) =>
      items.map((item) =>
        item.imageUrl
          ? item
          : { ...item, imageUrl: lookup(item.barcode)?.imageUrl ?? null }
      );

    return matchSayimItems(withImage(missingItems), withImage(extraItems), {
      categoryOf: (barcode) => {
        const key = normalizeBarcode(barcode);
        const override = categoryOverrides[key] ?? categoryOverrides[barcode];
        if (override) {
          if (depth === "sub") {
            return override.subCategory ?? override.category;
          }
          return override.category;
        }
        const product = lookup(barcode);
        if (!product) return null;
        if (depth === "sub") {
          return product.subCategory ?? product.category ?? null;
        }
        return product.category ?? null;
      },
      priceOf: (barcode) => lookup(barcode)?.price ?? null,
      lossLimitTry: lossLimit,
    });
  }, [missingItems, extraItems, catalogByBarcode, depth, lossLimit, categoryOverrides]);

  const summary = useMemo(() => summarizeSayimResult(result), [result]);

  const withinLimitGroups = useMemo(
    () => result.groups.filter((g) => !g.exceedsLimit),
    [result.groups]
  );
  const exceedingGroups = useMemo(
    () => result.groups.filter((g) => g.exceedsLimit),
    [result.groups]
  );

  const categorySelectGroups = useMemo(
    () => buildCategorySelectGroups(catalogByBarcode),
    [catalogByBarcode]
  );

  const assignCategory = async (row: SayimSkipped, value: string) => {
    const parsed = parseCategoryValue(value);
    const barcode = normalizeBarcode(row.barcode);
    if (!parsed || !barcode) return;

    setCategoryOverrides((prev) => {
      const next = { ...prev, [barcode]: parsed };
      try {
        window.localStorage.setItem(CATEGORY_OVERRIDE_STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* yok sayılır */
      }
      return next;
    });

    setSavingBarcode(barcode);
    try {
      const existing =
        catalogByBarcode.get(row.barcode) ?? catalogByBarcode.get(barcode);
      await upsertSupplementalCatalogProduct(
        {
          name: existing?.name?.trim() || row.name || "İsimsiz ürün",
          barcode,
          imageUrl: existing?.imageUrl,
          productId: existing?.productId,
          price: existing?.price,
          category: parsed.category,
          subCategory: parsed.subCategory,
          storageType: existing?.storageType,
        },
        "manual_add"
      );
      onCatalogReload?.();
    } catch (err) {
      console.error("[sayim] kategori kaydedilemedi:", err);
    } finally {
      setSavingBarcode(null);
    }
  };

  const applyConfirmedGroup = async (group: SayimGroup) => {
    setApplyingKey(groupKey(group));
    try {
      await onApplyChange(group);
    } finally {
      setApplyingKey(null);
    }
  };

  const hasAnyInput = missingItems.length > 0 || extraItems.length > 0;

  return (
    <div className="flex min-h-[8rem] flex-col sm:max-h-[55vh] sm:overflow-hidden">
      {/* Ayarlar */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-zinc-200 bg-zinc-50 px-3 py-2 dark:border-zinc-700 dark:bg-zinc-800/50">
        <label className="flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200">
          Zarar sınırı
          <input
            type="number"
            min={0}
            step={5}
            value={lossLimit}
            onChange={(e) => {
              const parsed = Number(e.target.value);
              setLossLimit(Number.isFinite(parsed) && parsed >= 0 ? parsed : 0);
            }}
            className="w-20 rounded-lg border border-zinc-300 bg-white px-2 py-1 text-xs tabular-nums text-zinc-900 dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-100"
            aria-label="Zarar sınırı (TL)"
          />
          <span className="text-zinc-500 dark:text-zinc-400">TL</span>
        </label>

        <div
          className="flex items-center gap-1"
          role="group"
          aria-label="Kategori derinliği"
        >
          {(
            [
              ["main", "Ana kategori"],
              ["sub", "Alt kategori"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setDepth(value)}
              aria-pressed={depth === value}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                depth === value
                  ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                  : "text-zinc-600 hover:bg-zinc-200 dark:text-zinc-300 dark:hover:bg-zinc-700"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <span className="ml-auto text-xs text-zinc-600 dark:text-zinc-300">
          <strong className="tabular-nums">{summary.withinLimitCount}</strong>{" "}
          eşleşme · net{" "}
          <strong className={`tabular-nums ${netToneClass(summary.netTotal)}`}>
            {formatNet(summary.netTotal)}
          </strong>
        </span>
      </div>

      {/* Eşleşmeler */}
      <div className="sm:min-h-0 sm:flex-1 sm:overflow-auto">
        {withinLimitGroups.length === 0 ? (
          <EmptyState
            title={
              hasAnyInput
                ? "Eşleşen grup bulunamadı"
                : "Sayım için kayıt yok"
            }
            message={
              hasAnyInput
                ? "Aynı kategoride, zarar sınırı içinde kalan bir eksik/fazla grubu çıkmadı. Zarar sınırını artırabilir veya aşağıdaki bölümlere bakabilirsiniz."
                : "Eksik ve fazla ürün ekledikçe aynı kategorideki kayıtlar burada karşılaştırılır."
            }
            icon={Scale}
          />
        ) : (
          <ul className="space-y-2 p-3">
            {withinLimitGroups.map((group) => (
              <SayimGroupCard
                key={groupKey(group)}
                group={group}
                applying={applyingKey === groupKey(group)}
                onRequestChange={setConfirmGroup}
              />
            ))}
          </ul>
        )}

        <CollapsibleSection
          title="Zarar sınırını aşan eşleşmeler"
          count={exceedingGroups.length}
        >
          <ul className="space-y-2">
            {exceedingGroups.map((group) => (
              <SayimGroupCard
                key={groupKey(group)}
                group={group}
                applying={applyingKey === groupKey(group)}
                onRequestChange={setConfirmGroup}
              />
            ))}
          </ul>
        </CollapsibleSection>

        <CollapsibleSection
          title="Eşleşme bulunamayan kayıtlar"
          count={result.unmatchedMissing.length + result.unmatchedExtra.length}
        >
          <div className="space-y-2">
            <PlainCandidateList
              candidates={result.unmatchedMissing}
              side="missing"
            />
            <PlainCandidateList
              candidates={result.unmatchedExtra}
              side="extra"
            />
          </div>
        </CollapsibleSection>

        <CollapsibleSection
          title="Sayıma giremeyen kayıtlar"
          count={result.skipped.length}
        >
          <ul className="space-y-1">
            {result.skipped.map((s) => {
              const barcode = normalizeBarcode(s.barcode);
              const canPickCategory =
                s.reason === "no_category" && barcode.length >= 6;
              return (
                <li
                  key={`${s.type}-${s.id}`}
                  className="flex flex-col gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs sm:flex-row sm:items-center sm:justify-between sm:gap-2 dark:bg-amber-950/30"
                >
                  <span className="min-w-0 truncate text-zinc-800 dark:text-zinc-200">
                    <span
                      className="mr-1.5 font-semibold"
                      style={{
                        color:
                          s.type === "extra"
                            ? "var(--color-extra)"
                            : "var(--color-missing)",
                      }}
                    >
                      {s.type === "extra" ? "Fazla" : "Eksik"}
                    </span>
                    {s.name || "İsimsiz ürün"}
                  </span>
                  {canPickCategory ? (
                    <select
                      aria-label={`${s.name || "Ürün"} için kategori seç`}
                      disabled={savingBarcode === barcode}
                      defaultValue=""
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => {
                        const value = e.target.value;
                        e.target.value = "";
                        if (value) setPendingCategory({ row: s, value });
                      }}
                      className="max-w-full shrink-0 rounded-md border border-amber-300 bg-white px-2 py-1 text-[11px] text-zinc-800 dark:border-amber-800 dark:bg-zinc-900 dark:text-zinc-100"
                    >
                      <option value="" disabled>
                        {savingBarcode === barcode
                          ? "Kaydediliyor…"
                          : "Kategori seç"}
                      </option>
                      {categorySelectGroups.map((group) => (
                        <optgroup key={group.label} label={group.label}>
                          {group.options.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  ) : (
                    <span className="shrink-0 font-medium text-amber-700 dark:text-amber-400">
                      {SKIP_REASON_LABEL[s.reason]}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </CollapsibleSection>
      </div>

      <SayimChangeModal
        warehouseId={warehouseId}
        group={confirmGroup}
        applying={confirmGroup !== null && applyingKey === groupKey(confirmGroup)}
        onClose={() => setConfirmGroup(null)}
        onConfirm={() => {
          if (!confirmGroup) return;
          const group = confirmGroup;
          void applyConfirmedGroup(group).then(() => setConfirmGroup(null));
        }}
      />

      {pendingCategory && (
        <CategoryAssignConfirm
          row={pendingCategory.row}
          value={pendingCategory.value}
          applying={
            savingBarcode === normalizeBarcode(pendingCategory.row.barcode)
          }
          onClose={() => {
            if (savingBarcode) return;
            setPendingCategory(null);
          }}
          onConfirm={() => {
            const pending = pendingCategory;
            void assignCategory(pending.row, pending.value).then(() =>
              setPendingCategory(null)
            );
          }}
        />
      )}
    </div>
  );
}

function CategoryAssignConfirm({
  row,
  value,
  applying,
  onClose,
  onConfirm,
}: {
  row: SayimSkipped;
  value: string;
  applying: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const parsed = parseCategoryValue(value);
  const categoryLabel = parsed
    ? parsed.subCategory
      ? `${parsed.category} / ${parsed.subCategory}`
      : parsed.category
    : value;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sayim-category-confirm-title"
    >
      <button
        type="button"
        onClick={() => {
          if (!applying) onClose();
        }}
        className="absolute inset-0 bg-black/50"
        aria-label="Kapat"
      />
      <div className="relative w-full max-w-md overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-700 dark:bg-zinc-900">
        <div className="flex items-start justify-between gap-3 border-b border-zinc-200 px-4 py-3 dark:border-zinc-700">
          <div>
            <h2
              id="sayim-category-confirm-title"
              className="text-base font-semibold text-zinc-900 dark:text-zinc-50"
            >
              Kategoriyi onayla
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Bu ürün sayıma seçilen kategoriyle girecek.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={applying}
            className="rounded-lg p-1 text-zinc-500 transition hover:bg-zinc-200 hover:text-zinc-700 disabled:opacity-40 dark:hover:bg-zinc-700 dark:hover:text-zinc-300"
            aria-label="Kapat"
          >
            <X className="size-5" />
          </button>
        </div>
        <div className="space-y-2 px-4 py-3 text-sm">
          <p className="font-medium text-zinc-900 dark:text-zinc-100">
            {row.name || "İsimsiz ürün"}
          </p>
          <p className="text-zinc-600 dark:text-zinc-300">
            Kategori:{" "}
            <span className="font-semibold text-zinc-900 dark:text-zinc-50">
              {categoryLabel}
            </span>
          </p>
        </div>
        <div className="flex gap-2 border-t border-zinc-200 px-4 py-3 dark:border-zinc-700">
          <button
            type="button"
            onClick={onClose}
            disabled={applying}
            className="flex-1 rounded-lg border border-zinc-300 bg-white px-3 py-2.5 text-sm font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
          >
            Vazgeç
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={applying}
            className="flex-1 rounded-lg bg-zinc-900 px-3 py-2.5 text-sm font-semibold text-white shadow transition hover:bg-zinc-700 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
          >
            {applying ? "Kaydediliyor…" : "Onayla"}
          </button>
        </div>
      </div>
    </div>
  );
}
