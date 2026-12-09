"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { FileText, X } from "lucide-react";
import {
  formatCourierPct,
  type CourierCdiRow,
  type CourierGrade,
} from "@/app/lib/courierCdiMerge";

interface CourierCdiReportModalProps {
  rows: CourierCdiRow[];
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

/** Excel başlık rengi */
const PURPLE = "#7030A0";
/** %30 altı hücre vurgusu — koyu kırmızı */
const LOW_SCORE_BG = "#9C0006";
const LOW_SCORE = 0.3;

function gradeBg(grade: CourierGrade | null): string {
  if (grade === "A++") return "#6AA84F"; // koyu yeşil
  if (grade === "A+") return "#C6EFCE"; // açık yeşil
  if (grade === "A") return "#FFEB9C";
  return "#FFC7CE";
}

function gradeFg(grade: CourierGrade | null): string {
  if (grade === "A++") return "#FFFFFF";
  if (grade === "A+") return "#006100";
  if (grade === "A") return "#9C5700";
  return "#9C0006";
}

function scoreCellStyle(
  score: number | null,
  grade: CourierGrade | null
): { backgroundColor: string; color: string } {
  if (score != null && score < LOW_SCORE) {
    return { backgroundColor: LOW_SCORE_BG, color: "#FFFFFF" };
  }
  return { backgroundColor: gradeBg(grade), color: gradeFg(grade) };
}

export function CourierCdiReportModal({
  rows,
  title,
  missingDayLabels = [],
  onClose,
}: CourierCdiReportModalProps) {
  const [step, setStep] = useState<"select" | "report">("select");
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set());
  /** Rapor oturumunda elle yazılan vardiya notları (kurye key → metin) */
  const [shiftNotes, setShiftNotes] = useState<Record<string, string>>({});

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

  const candidates = useMemo(
    () => [...rows].sort((a, b) => a.name.localeCompare(b.name, "tr")),
    [rows]
  );
  const reportRows = useMemo(
    () =>
      candidates
        .filter((r) => !excluded.has(r.key))
        .sort(
          (a, b) =>
            (b.disciplineScore ?? -1) - (a.disciplineScore ?? -1) ||
            a.name.localeCompare(b.name, "tr")
        ),
    [candidates, excluded]
  );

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
        aria-label="Kurye CDI raporu"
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
                  Kurye Disiplin İndexi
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
                    {[
                      "AD SOYAD",
                      "SİPARİŞ SAYISI",
                      "SİPARİŞ GÖRME",
                      "EL DEĞİŞTİRME",
                      "YOLDA",
                      "GERİ DÖNÜŞ",
                      "DİSİPLİN",
                      "HARF NOTU",
                      "VARDİYA UYUMSUZLUĞU",
                    ].map((label, i) => (
                      <th
                        key={label}
                        scope="col"
                        className={`border border-black px-3 py-2 text-center align-middle text-[20px] font-bold leading-tight text-white ${
                          i === 0 ? "min-w-[18rem]" : i === 8 ? "min-w-[12rem]" : "w-[7.5rem]"
                        }`}
                        style={{ backgroundColor: PURPLE }}
                      >
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {reportRows.map((r) => {
                    const rowBg = gradeBg(r.grade);
                    const rowFg = gradeFg(r.grade);
                    return (
                      <tr
                        key={r.key}
                        className="text-[20px] font-bold leading-snug"
                        style={{ backgroundColor: rowBg, color: rowFg }}
                      >
                        <td className="whitespace-nowrap border border-black px-2 py-0.5 text-left">
                          {r.name.toLocaleUpperCase("tr-TR")}
                        </td>
                        <td className="border border-black px-2 py-0.5 text-center tabular-nums">
                          {r.orderCount}
                        </td>
                        {(
                          [
                            r.seeScore,
                            r.handScore,
                            r.roadScore,
                            r.returnScore,
                            r.disciplineScore,
                          ] as const
                        ).map((score, i) => {
                          const style = scoreCellStyle(score, r.grade);
                          return (
                            <td
                              key={i}
                              className="border border-black px-2 py-0.5 text-center tabular-nums"
                              style={style}
                            >
                              {formatCourierPct(score)}
                            </td>
                          );
                        })}
                        <td className="border border-black px-2 py-0.5 text-center">{r.grade ?? "—"}</td>
                        <td
                          className="border border-black p-0 align-middle"
                          style={{ backgroundColor: "#FFFFFF", color: "#000000" }}
                        >
                          <input
                            type="text"
                            value={shiftNotes[r.key] ?? ""}
                            onChange={(e) =>
                              setShiftNotes((prev) => ({ ...prev, [r.key]: e.target.value }))
                            }
                            placeholder=""
                            aria-label={`${r.name} vardiya uyumsuzluğu`}
                            className="w-full min-w-[10rem] border-0 bg-transparent px-2 py-0.5 text-center text-[18px] font-bold text-black outline-none placeholder:text-zinc-300"
                          />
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
      aria-labelledby="courier-cdi-report-title"
    >
      <button type="button" onClick={onClose} className="absolute inset-0 bg-black/50" aria-label="Kapat" />
      <div className="relative flex max-h-[92vh] w-full max-w-md flex-col rounded-t-2xl border border-zinc-200 bg-white shadow-2xl sm:max-h-[85vh] sm:rounded-xl dark:border-zinc-700 dark:bg-zinc-900">
        <div className="flex items-start justify-between gap-3 border-b border-zinc-200 px-4 py-3 dark:border-zinc-700">
          <div className="min-w-0">
            <h3
              id="courier-cdi-report-title"
              className="text-base font-semibold text-zinc-900 dark:text-zinc-50"
            >
              Kurye CDI raporu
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
          Raporda görünmeyecek kişilerin işaretini kaldır.
        </p>
        <ul className="flex-1 divide-y divide-zinc-100 overflow-y-auto overscroll-contain px-4 py-1 dark:divide-zinc-800">
          {candidates.map((r) => (
            <li key={r.key}>
              <label className="flex min-h-[48px] cursor-pointer items-center gap-3 py-2.5">
                <input
                  type="checkbox"
                  checked={!excluded.has(r.key)}
                  onChange={() => toggle(r.key)}
                  className="size-5 rounded border-zinc-300 accent-teal-600"
                />
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  {r.name}
                </span>
                <span className="shrink-0 text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                  {r.orderCount} sipariş · {r.grade ?? "—"}
                </span>
              </label>
            </li>
          ))}
          {candidates.length === 0 && (
            <li className="py-6 text-center text-sm text-zinc-500">Bu dönemde siparişi olan kurye yok.</li>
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
