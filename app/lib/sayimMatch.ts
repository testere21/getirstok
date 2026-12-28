/**
 * Sayım sekmesi: aynı kategorideki eksik ve fazla kayıtları, tutar farkının
 * mutlak değerini küçültecek şekilde gruplar. Kârı büyütmek hedef değildir;
 * farkı artıran adet grupta tutulmaz (kısmi adet kalabilir).
 */

/** Varsayılan zarar sınırı (TL). Bu tutardan fazla zarar eden gruplar işaretlenir. */
export const SAYIM_DEFAULT_LOSS_LIMIT_TRY = 50;

/** `StockItemWithId` bu şekli yapısal olarak karşılar. */
export type SayimStockInput = {
  id: string;
  name: string;
  barcode: string;
  quantity: number;
  imageUrl?: string | null;
};

export type SayimCandidate = {
  id: string;
  name: string;
  barcode: string;
  /** Bu grupta kapanan adet */
  quantity: number;
  /** Kaydın listedeki tam adedi */
  sourceQuantity: number;
  unitPrice: number;
  /** quantity * unitPrice, 2 basamağa yuvarlanmış */
  total: number;
  category: string;
  imageUrl: string | null;
};

export type SayimSkipReason = "no_category" | "no_price" | "no_quantity";

export type SayimSkipped = {
  id: string;
  name: string;
  barcode: string;
  quantity: number;
  type: "missing" | "extra";
  reason: SayimSkipReason;
};

export type SayimGroup = {
  extras: SayimCandidate[];
  missings: SayimCandidate[];
  category: string;
  extraTotal: number;
  missingTotal: number;
  /** fazla tutarı − eksik tutarı. Pozitif = kâr, negatif = zarar. */
  net: number;
  /** Zarar, ayarlanan sınırı aşıyor mu? */
  exceedsLimit: boolean;
};

/** @deprecated SayimGroup kullanın. */
export type SayimPair = {
  missing: SayimCandidate;
  extra: SayimCandidate;
  category: string;
  net: number;
  exceedsLimit: boolean;
};

export type SayimMatchResult = {
  groups: SayimGroup[];
  unmatchedMissing: SayimCandidate[];
  unmatchedExtra: SayimCandidate[];
  skipped: SayimSkipped[];
};

export type SayimMatchOptions = {
  categoryOf: (barcode: string) => string | null;
  priceOf: (barcode: string) => number | null;
  lossLimitTry?: number;
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function toKurus(value: number): number {
  return Math.round(value * 100);
}

function compareNames(a: string, b: string): number {
  return a.localeCompare(b, "tr-TR", { sensitivity: "base" });
}

function sortCandidates(list: SayimCandidate[]): SayimCandidate[] {
  return [...list].sort(
    (a, b) => compareNames(a.name, b.name) || a.id.localeCompare(b.id)
  );
}

function withQty(c: SayimCandidate, quantity: number): SayimCandidate {
  const q = Math.max(0, quantity);
  return {
    ...c,
    quantity: q,
    total: round2(q * c.unitPrice),
  };
}

function finalizeGroup(
  extras: readonly SayimCandidate[],
  missings: readonly SayimCandidate[],
  lossLimit: number
): SayimGroup {
  const extrasSorted = sortCandidates(extras.filter((c) => c.quantity > 0));
  const missingsSorted = sortCandidates(missings.filter((c) => c.quantity > 0));
  const extraTotal = round2(extrasSorted.reduce((acc, c) => acc + c.total, 0));
  const missingTotal = round2(missingsSorted.reduce((acc, c) => acc + c.total, 0));
  const net = round2(extraTotal - missingTotal);
  return {
    extras: extrasSorted,
    missings: missingsSorted,
    category: extrasSorted[0]?.category ?? missingsSorted[0]?.category ?? "",
    extraTotal,
    missingTotal,
    net,
    exceedsLimit: net < -lossLimit,
  };
}

function toCandidates(
  items: readonly SayimStockInput[],
  type: "missing" | "extra",
  opts: SayimMatchOptions,
  skipped: SayimSkipped[]
): SayimCandidate[] {
  const out: SayimCandidate[] = [];

  for (const item of items) {
    const quantity = Number.isFinite(item.quantity) ? item.quantity : 0;
    const base = {
      id: item.id,
      name: item.name,
      barcode: item.barcode,
      quantity,
      type,
    };

    if (quantity <= 0) {
      skipped.push({ ...base, reason: "no_quantity" });
      continue;
    }

    const category = opts.categoryOf(item.barcode)?.trim() ?? "";
    if (!category) {
      skipped.push({ ...base, reason: "no_category" });
      continue;
    }

    const unitPrice = opts.priceOf(item.barcode);
    if (unitPrice == null || !Number.isFinite(unitPrice) || unitPrice <= 0) {
      skipped.push({ ...base, reason: "no_price" });
      continue;
    }

    out.push({
      id: item.id,
      name: item.name,
      barcode: item.barcode,
      quantity,
      sourceQuantity: quantity,
      unitPrice,
      total: round2(quantity * unitPrice),
      category,
      imageUrl: item.imageUrl?.trim() || null,
    });
  }

  return out;
}

function absNetKurus(extraQty: number[], extras: SayimCandidate[], missingQty: number[], missings: SayimCandidate[]): number {
  let extra = 0;
  let missing = 0;
  for (let i = 0; i < extras.length; i++) extra += extraQty[i] * toKurus(extras[i].unitPrice);
  for (let i = 0; i < missings.length; i++) missing += missingQty[i] * toKurus(missings[i].unitPrice);
  return Math.abs(extra - missing);
}

function sumQty(qty: number[]): number {
  return qty.reduce((a, b) => a + b, 0);
}

/**
 * Kategorideki tüm adetlerden başlar; |net|'i küçültmeyen adeti tek tek çıkarır.
 * Böylece kâr şişmez, fark minimumda kalır; çıkan adet listede kalır.
 */
function peelToMinDiff(
  extras: SayimCandidate[],
  missings: SayimCandidate[]
): { extraQty: number[]; missingQty: number[] } | null {
  if (extras.length === 0 || missings.length === 0) return null;

  const extraQty = extras.map((c) => c.quantity);
  const missingQty = missings.map((c) => c.quantity);

  for (;;) {
    const currentAbs = absNetKurus(extraQty, extras, missingQty, missings);
    let bestAbs = currentAbs;
    let best: { side: "extra" | "missing"; index: number } | null = null;

    const extraUnits = sumQty(extraQty);
    const missingUnits = sumQty(missingQty);

    for (let i = 0; i < extraQty.length; i++) {
      if (extraQty[i] <= 0) continue;
      if (extraUnits <= 1) continue;
      extraQty[i] -= 1;
      const nextAbs = absNetKurus(extraQty, extras, missingQty, missings);
      extraQty[i] += 1;
      if (nextAbs < bestAbs) {
        bestAbs = nextAbs;
        best = { side: "extra", index: i };
      }
    }

    for (let i = 0; i < missingQty.length; i++) {
      if (missingQty[i] <= 0) continue;
      if (missingUnits <= 1) continue;
      missingQty[i] -= 1;
      const nextAbs = absNetKurus(extraQty, extras, missingQty, missings);
      missingQty[i] += 1;
      if (nextAbs < bestAbs) {
        bestAbs = nextAbs;
        best = { side: "missing", index: i };
      }
    }

    if (!best) break;
    if (best.side === "extra") extraQty[best.index] -= 1;
    else missingQty[best.index] -= 1;
  }

  if (sumQty(extraQty) <= 0 || sumQty(missingQty) <= 0) return null;
  return { extraQty, missingQty };
}

function splitByCounts(
  items: SayimCandidate[],
  counts: number[]
): { used: SayimCandidate[]; leftover: SayimCandidate[] } {
  const used: SayimCandidate[] = [];
  const leftover: SayimCandidate[] = [];
  for (let i = 0; i < items.length; i++) {
    const take = Math.max(0, Math.min(items[i].quantity, counts[i] ?? 0));
    const rest = items[i].quantity - take;
    if (take > 0) used.push(withQty(items[i], take));
    if (rest > 0) leftover.push({ ...withQty(items[i], rest), sourceQuantity: rest });
  }
  return { used, leftover };
}

function matchCategory(
  extras: SayimCandidate[],
  missings: SayimCandidate[],
  lossLimit: number
): {
  groups: SayimGroup[];
  unmatchedExtra: SayimCandidate[];
  unmatchedMissing: SayimCandidate[];
} {
  const groups: SayimGroup[] = [];
  let extraPool = extras.map((c) => ({ ...c }));
  let missingPool = missings.map((c) => ({ ...c }));

  while (extraPool.length > 0 && missingPool.length > 0) {
    const peeled = peelToMinDiff(extraPool, missingPool);
    if (!peeled) break;
    const extraSplit = splitByCounts(extraPool, peeled.extraQty);
    const missingSplit = splitByCounts(missingPool, peeled.missingQty);
    if (extraSplit.used.length === 0 || missingSplit.used.length === 0) break;
    groups.push(finalizeGroup(extraSplit.used, missingSplit.used, lossLimit));
    extraPool = extraSplit.leftover;
    missingPool = missingSplit.leftover;
  }

  return {
    groups,
    unmatchedExtra: extraPool,
    unmatchedMissing: missingPool,
  };
}

export function leftoverQuantity(c: SayimCandidate): number {
  return Math.max(0, c.sourceQuantity - c.quantity);
}

/**
 * Eşleştirme: kategori içinde |fazla − eksik| farkını küçültür.
 * Farkı büyüten adet (kâr şişiren fazla gibi) grupta tutulmaz.
 */
export function matchSayimItems(
  missingItems: readonly SayimStockInput[],
  extraItems: readonly SayimStockInput[],
  opts: SayimMatchOptions
): SayimMatchResult {
  const lossLimit = Math.max(
    0,
    opts.lossLimitTry ?? SAYIM_DEFAULT_LOSS_LIMIT_TRY
  );

  const skipped: SayimSkipped[] = [];
  const missing = toCandidates(missingItems, "missing", opts, skipped);
  const extra = toCandidates(extraItems, "extra", opts, skipped);

  const extrasByCategory = new Map<string, SayimCandidate[]>();
  const missingsByCategory = new Map<string, SayimCandidate[]>();
  for (const e of extra) {
    const list = extrasByCategory.get(e.category) ?? [];
    list.push(e);
    extrasByCategory.set(e.category, list);
  }
  for (const m of missing) {
    const list = missingsByCategory.get(m.category) ?? [];
    list.push(m);
    missingsByCategory.set(m.category, list);
  }

  const categories = new Set([...extrasByCategory.keys(), ...missingsByCategory.keys()]);
  const groups: SayimGroup[] = [];
  const unmatchedExtra: SayimCandidate[] = [];
  const unmatchedMissing: SayimCandidate[] = [];

  for (const category of categories) {
    const catExtras = extrasByCategory.get(category) ?? [];
    const catMissings = missingsByCategory.get(category) ?? [];
    if (catExtras.length === 0) {
      unmatchedMissing.push(...catMissings);
      continue;
    }
    if (catMissings.length === 0) {
      unmatchedExtra.push(...catExtras);
      continue;
    }
    const matched = matchCategory(catExtras, catMissings, lossLimit);
    groups.push(...matched.groups);
    unmatchedExtra.push(...matched.unmatchedExtra);
    unmatchedMissing.push(...matched.unmatchedMissing);
  }

  groups.sort(
    (a, b) =>
      compareNames(a.category, b.category) ||
      Math.abs(a.net) - Math.abs(b.net) ||
      compareNames(a.missings[0]?.name ?? "", b.missings[0]?.name ?? "")
  );

  return {
    groups,
    unmatchedMissing: sortCandidates(unmatchedMissing),
    unmatchedExtra: sortCandidates(unmatchedExtra),
    skipped,
  };
}

export function groupKey(group: SayimGroup): string {
  const extraIds = group.extras.map((c) => `${c.id}:${c.quantity}`).sort().join(",");
  const missingIds = group.missings.map((c) => `${c.id}:${c.quantity}`).sort().join(",");
  return `${extraIds}|${missingIds}`;
}

export function summarizeSayimResult(result: SayimMatchResult): {
  pairCount: number;
  withinLimitCount: number;
  exceedingCount: number;
  netTotal: number;
} {
  let netTotal = 0;
  let exceedingCount = 0;
  for (const group of result.groups) {
    if (group.exceedsLimit) {
      exceedingCount += 1;
      continue;
    }
    netTotal += group.net;
  }
  return {
    pairCount: result.groups.length,
    withinLimitCount: result.groups.length - exceedingCount,
    exceedingCount,
    netTotal: round2(netTotal),
  };
}
