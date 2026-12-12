"use client";

import { useCallback, useEffect, useState } from "react";
import { X, Settings2, Loader2 } from "lucide-react";
import { PICKER_STATS_WAREHOUSES } from "@/app/lib/franchiseWarehouses";
import {
  REMOTE_FEATURE_KEYS,
  REMOTE_FEATURE_LABELS,
  type ExtensionRemoteFeaturesMap,
  type RemoteFeatureKey,
  type WarehouseRemoteFeatures,
} from "@/app/lib/extensionRemoteFeaturesService";
import type { ExtensionFeatureUsageMap } from "@/app/lib/extensionFeatureUsageService";

interface ExtensionRemoteSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

/** Anahtar yoksa panelde Açık (yerel varsayılan); kaydette tüm anahtarlar yazılır */
function withDefaults(features: WarehouseRemoteFeatures | undefined): WarehouseRemoteFeatures {
  const out: WarehouseRemoteFeatures = {};
  for (const key of REMOTE_FEATURE_KEYS) {
    out[key] = typeof features?.[key] === "boolean" ? features[key]! : true;
  }
  return out;
}

function formatUsageLine(
  usage: ExtensionFeatureUsageMap | null,
  warehouseId: string,
  key: RemoteFeatureKey
): string {
  const stat = usage?.[warehouseId]?.features?.[key];
  if (!stat || (!stat.countToday && !stat.lastAt)) return "Bugün kullanılmadı";
  const count = stat.countToday || 0;
  if (!stat.lastAt) return `Bugün ${count}`;
  try {
    const t = new Date(stat.lastAt).toLocaleTimeString("tr-TR", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Europe/Istanbul",
    });
    return `Bugün ${count} · son ${t}`;
  } catch {
    return `Bugün ${count}`;
  }
}

export function ExtensionRemoteSettingsModal({ isOpen, onClose }: ExtensionRemoteSettingsModalProps) {
  const [map, setMap] = useState<ExtensionRemoteFeaturesMap>({});
  const [usage, setUsage] = useState<ExtensionFeatureUsageMap | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedOk, setSavedOk] = useState(false);

  const loadUsage = useCallback(async () => {
    try {
      const res = await fetch("/api/extension-feature-usage", { cache: "no-store" });
      const data = (await res.json()) as {
        success?: boolean;
        warehouses?: ExtensionFeatureUsageMap;
      };
      if (res.ok && data.success && data.warehouses) {
        setUsage(data.warehouses);
      }
    } catch {
      /* kullanım özeti ikincil; sessizce geç */
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setSavedOk(false);
    try {
      const res = await fetch("/api/extension-remote-features");
      const data = (await res.json()) as {
        success?: boolean;
        warehouses?: ExtensionRemoteFeaturesMap;
        error?: string;
      };
      if (!res.ok || !data.success) {
        setError(data.error || "Yüklenemedi.");
        return;
      }
      const raw = data.warehouses || {};
      const next: ExtensionRemoteFeaturesMap = {};
      for (const wh of PICKER_STATS_WAREHOUSES) {
        next[wh.id] = withDefaults(raw[wh.id]);
      }
      setMap(next);
      await loadUsage();
    } catch {
      setError("Sunucuya ulaşılamadı.");
    } finally {
      setLoading(false);
    }
  }, [loadUsage]);

  useEffect(() => {
    if (!isOpen) return;
    void load();
  }, [isOpen, load]);

  // Modal açıkken kullanım özetini ~30 sn’de bir yenile
  useEffect(() => {
    if (!isOpen) return;
    const id = window.setInterval(() => {
      void loadUsage();
    }, 30_000);
    return () => window.clearInterval(id);
  }, [isOpen, loadUsage]);

  const setFeature = (warehouseId: string, key: RemoteFeatureKey, on: boolean) => {
    setSavedOk(false);
    setMap((prev) => ({
      ...prev,
      [warehouseId]: { ...(prev[warehouseId] || {}), [key]: on },
    }));
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    setSavedOk(false);
    try {
      const res = await fetch("/api/extension-remote-features", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ warehouses: map }),
      });
      const data = (await res.json()) as {
        success?: boolean;
        warehouses?: ExtensionRemoteFeaturesMap;
        error?: string;
      };
      if (!res.ok || !data.success) {
        setError(data.error || "Kaydedilemedi.");
        return;
      }
      const raw = data.warehouses || map;
      const next: ExtensionRemoteFeaturesMap = {};
      for (const wh of PICKER_STATS_WAREHOUSES) {
        next[wh.id] = withDefaults(raw[wh.id]);
      }
      setMap(next);
      setSavedOk(true);
      void loadUsage();
    } catch {
      setError("Sunucuya ulaşılamadı.");
    } finally {
      setSaving(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ext-remote-settings-title"
    >
      <button type="button" onClick={onClose} className="absolute inset-0 bg-black/50" aria-label="Kapat" />
      <div
        className="relative max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-xl border border-zinc-200 bg-white p-4 shadow-2xl dark:border-zinc-700 dark:bg-zinc-900 sm:p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300">
              <Settings2 className="size-5" aria-hidden />
            </div>
            <div>
              <h2 id="ext-remote-settings-title" className="text-base font-semibold text-zinc-900 dark:text-zinc-50">
                Eklenti ayarları (uzaktan)
              </h2>
              <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                Üç depo ~1–2 dk içinde uygular. Alt satırdaki sayılar ayarın açık/kapalı hali değil; bugün o
                özelliğin kaç kez kullanıldığıdır (~2 dk gecikmeli).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            aria-label="Kapat"
          >
            <X className="size-5" />
          </button>
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-zinc-500">
            <Loader2 className="size-5 animate-spin" aria-hidden />
            Yükleniyor…
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-3">
            {PICKER_STATS_WAREHOUSES.map((wh) => (
              <div
                key={wh.id}
                className="rounded-xl border border-zinc-200 bg-zinc-50/80 p-3 dark:border-zinc-700 dark:bg-zinc-800/50"
              >
                <h3 className="mb-3 text-sm font-semibold text-zinc-900 dark:text-zinc-50">{wh.name}</h3>
                <ul className="space-y-3">
                  {REMOTE_FEATURE_KEYS.map((key) => {
                    const on = map[wh.id]?.[key] !== false;
                    return (
                      <li key={key} className="flex flex-col gap-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="min-w-0 flex-1 text-xs leading-snug text-zinc-700 dark:text-zinc-300">
                            {REMOTE_FEATURE_LABELS[key]}
                          </span>
                          <select
                            className="shrink-0 rounded-lg border border-zinc-300 bg-white px-2 py-1 text-xs font-medium text-zinc-900 dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-100"
                            value={on ? "on" : "off"}
                            onChange={(e) => setFeature(wh.id, key, e.target.value === "on")}
                            aria-label={`${wh.name} — ${REMOTE_FEATURE_LABELS[key]}`}
                          >
                            <option value="on">Açık</option>
                            <option value="off">Kapalı</option>
                          </select>
                        </div>
                        <p className="text-[11px] leading-tight text-zinc-500 dark:text-zinc-400">
                          {formatUsageLine(usage, wh.id, key)}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}

        {error && (
          <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            {error}
          </p>
        )}
        {savedOk && !error && (
          <p className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
            Kaydedildi. Eklentiler kısa sürede güncellenir.
          </p>
        )}

        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            Kapat
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={loading || saving}
            className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-3 py-2 text-sm font-semibold text-white hover:bg-violet-700 disabled:opacity-60"
          >
            {saving ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
            Kaydet
          </button>
        </div>
      </div>
    </div>
  );
}
