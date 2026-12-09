"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { FileText, X } from "lucide-react";
import {
  problematicCourierColorMap,
  problematicDateColorMap,
  sortProblematicRows,
  type ProblematicOrderRow,
} from "@/app/lib/problematicOrdersParse";

interface SorunluSiparisReportModalProps {
  rows: ProblematicOrderRow[];
  title: string;
  /** Verisi olmayan / sıfır olan günler: "10 Kas", "11 Kas" */
  missingDayLabels?: string[];
  onClose: () => void;
}

const FIT_MARGIN = 24;

function FitToWidth({ children }: { children: React.ReactNode }) {
  const innerRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<{ scale: number; width: number; height: number } | null>(null);

  useEffect(() => {
    const inner = innerRef.current;
    if (!inner) return;
    const measure = () => {
      const width = inner.offsetWidth;
      const height = inner.offsetHeight;
      const scale = Math.min(1, (window.innerWidth - FIT_MARGIN) / width);
      setFit((prev) =>
        prev && prev.scale === scale && prev.width === width && prev.height === height
          ? prev
          : { scale, width, height }
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(inner);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  return (
    <div
      className="shrink-0"
      style={fit ? { width: fit.width * fit.scale, height: fit.height * fit.scale } : { visibility: "hidden" }}
    >
      <div
        ref={innerRef}
        className="w-max"
        style={{ transform: `scale(${fit?.scale ?? 1})`, transformOrigin: "top left" }}
      >
        {children}
      </div>
    </div>
  );
}

interface CourierCandidate {
  key: string;
  name: string;
  orderCount: number;
  rowCount: number;
}

export function SorunluSiparisReportModal({
  rows,
  title,
  missingDayLabels = [],
  onClose,
}: SorunluSiparisReportModalProps) {
  const [step, setStep] = useState<"select" | "report">("select");
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const missingWarning =
    missingDayLabels.length > 0
      ? ` (${missingDayLabels.join(", ")} istatistiği eksik !!!)`
      : "";

  const candidates = useMemo<CourierCandidate[]>(() => {
    const map = new Map<string, { name: string; orders: Set<string>; rows: number }>();
    for (const r of rows) {
      let cur = map.get(r.courierKey);
      if (!cur) {
        cur = { name: r.courierName, orders: new Set(), rows: 0 };
        map.set(r.courierKey, cur);
      }
      cur.orders.add(r.orderId);
      cur.rows++;
    }
    return [...map.entries()]
      .map(([key, v]) => ({
        key,
        name: v.name,
        orderCount: v.orders.size,
        rowCount: v.rows,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, "tr"));
  }, [rows]);

  const reportRows = useMemo(() => {
    const filtered = rows.filter((r) => !excluded.has(r.courierKey));
    return sortProblematicRows(filtered);
  }, [rows, excluded]);

  const dateColors = useMemo(() => problematicDateColorMap(reportRows), [reportRows]);
  const courierColors = useMemo(() => problematicCourierColorMap(reportRows), [reportRows]);

  const toggle = (key: string) =>
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  if (step === "report") {
    return (
      <div
        className="fixed inset-0 z-[80] overflow-auto bg-zinc-200"
        role="dialog"
        aria-modal="true"
        aria-label="Sorunlu sipariş raporu"
      >
        <div className="flex min-h-full flex-col items-center gap-3 px-3 py-3 sm:justify-center sm:p-6">
          <div className="flex gap-2 self-end sm:absolute sm:right-4 sm:top-4">
            <button
              type="button"
              onClick={() => setStep("select")}
              className="min-h-[36px] rounded-lg border border-zinc-300 bg-white px-3 text-sm font-medium text-zinc-700 shadow-sm hover:bg-zinc-50"
            >
              Kişileri düzenle
            </button>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-zinc-800 px-3 text-sm font-medium text-white shadow-sm hover:bg-zinc-700"
            >
              <X className="size-4" aria-hidden />
              Kapat
            </button>
          </div>
          <FitToWidth>
            <div
              className="bg-white text-black"
              style={{ fontFamily: "Calibri, Carlito, Arial, sans-serif" }}
            >
              <div className="mb-3 border border-black bg-white px-4 py-3 text-center">
                <p className="text-[22px] font-bold uppercase tracking-wide text-zinc-900">
                  Sorunlu Sipariş Raporu
                </p>
                <p className="mt-1 text-[16px] font-medium text-zinc-700">
                  {title}
                  {missingWarning ? (
                    <span className="font-bold text-red-600">{missingWarning}</span>
                  ) : null}
                </p>
              </div>
              <table className="border-collapse">
                <thead>
                  <tr>
                    {["TARİH", "TOPLAYICI", "AD SOYAD", "AÇIKLAMA", "ÜRÜN SAYISI", "ÜRÜN"].map(
                      (label, i) => (
                        <th
                          key={label}
                          scope="col"
                          className={`whitespace-nowrap border border-black px-3 py-2.5 text-center align-middle text-[17px] font-semibold uppercase leading-tight tracking-wider text-blue-800 ${
                            i === 0 || i === 1 || i === 2 || i === 5 ? "min-w-[12rem]" : "w-[7rem]"
                          }`}
                          style={{ backgroundColor: "#D6EAF8" }}
                        >
                          {label}
                        </th>
                      )
                    )}
                  </tr>
                </thead>
                <tbody>
                  {reportRows.map((r) => {
                    const dateBg = dateColors.get(r.orderDate);
                    const courierBg = courierColors.get(r.id);
                    return (
                      <tr key={r.id} className="bg-white text-[16px] leading-snug">
                        <td
                          className="whitespace-nowrap border border-black px-2 py-0.5 text-center"
                          style={dateBg ? { backgroundColor: dateBg } : undefined}
                        >
                          {r.atDisplay}
                        </td>
                        <td className="whitespace-nowrap border border-black px-2 py-0.5 text-center">
                          {r.pickerName}
                        </td>
                        <td
                          className="whitespace-nowrap border border-black px-2 py-0.5 text-center font-bold"
                          style={courierBg ? { backgroundColor: courierBg } : undefined}
                        >
                          {r.courierName}
                        </td>
                        <td
                          className="whitespace-nowrap border border-black px-2 py-0.5 text-center"
                          style={courierBg ? { backgroundColor: courierBg } : undefined}
                        >
                          {r.description}
                        </td>
                        <td
                          className="whitespace-nowrap border border-black px-2 py-0.5 text-center tabular-nums"
                          style={courierBg ? { backgroundColor: courierBg } : undefined}
                        >
                          {r.productCount}
                        </td>
                        <td
                          className="whitespace-nowrap border border-black px-2 py-0.5 text-center"
                          style={courierBg ? { backgroundColor: courierBg } : undefined}
                        >
                          {r.productName}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </FitToWidth>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-[80] flex items-end justify-center sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sorunlu-siparis-report-title"
    >
      <button type="button" onClick={onClose} className="absolute inset-0 bg-black/50" aria-label="Kapat" />
      <div className="relative flex max-h-[92vh] w-full max-w-md flex-col rounded-t-2xl border border-zinc-200 bg-white shadow-2xl sm:rounded-xl dark:border-zinc-700 dark:bg-zinc-900">
        <div className="flex items-start justify-between gap-3 border-b border-zinc-200 px-4 py-3 dark:border-zinc-700">
          <div className="min-w-0">
            <h3
              id="sorunlu-siparis-report-title"
              className="text-base font-semibold text-zinc-900 dark:text-zinc-50"
            >
              Sorunlu sipariş raporu
            </h3>
            <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">{title}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 text-zinc-500 transition hover:bg-zinc-200 hover:text-zinc-700 dark:hover:bg-zinc-700 dark:hover:text-zinc-300"
            aria-label="Kapat"
          >
            <X className="size-5" />
          </button>
        </div>
        <p className="px-4 pt-3 text-sm text-zinc-600 dark:text-zinc-300">
          Raporda görünmeyecek kuryelerin işaretini kaldır.
        </p>
        <ul className="flex-1 divide-y divide-zinc-100 overflow-y-auto overscroll-contain px-4 py-1 dark:divide-zinc-800">
          {candidates.map((c) => (
            <li key={c.key}>
              <label className="flex min-h-[48px] cursor-pointer items-center gap-3 py-2.5">
                <input
                  type="checkbox"
                  checked={!excluded.has(c.key)}
                  onChange={() => toggle(c.key)}
                  className="size-5 rounded border-zinc-300 accent-teal-600"
                />
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  {c.name}
                </span>
                <span className="shrink-0 text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                  {c.orderCount} sipariş · {c.rowCount} satır
                </span>
              </label>
            </li>
          ))}
          {candidates.length === 0 && (
            <li className="py-6 text-center text-sm text-zinc-500">Bu dönemde sorunlu sipariş yok.</li>
          )}
        </ul>
        <div className="flex flex-col-reverse gap-2 border-t border-zinc-200 px-4 py-3 sm:flex-row sm:justify-end dark:border-zinc-700">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-lg border border-zinc-300 px-3 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            Vazgeç
          </button>
          <button
            type="button"
            disabled={reportRows.length === 0}
            onClick={() => setStep("report")}
            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-teal-600 px-3 text-sm font-medium text-white hover:bg-teal-700 disabled:opacity-50 dark:bg-teal-500 dark:text-zinc-900"
          >
            <FileText className="size-4" aria-hidden />
            Raporu oluştur ({reportRows.length})
          </button>
        </div>
      </div>
    </div>
  );
}
