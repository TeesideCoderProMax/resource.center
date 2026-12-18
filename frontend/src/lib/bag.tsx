"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { isValidIsoDate } from "./dates";

/**
 * Client-side loan bag: model IDs and chosen booking window (`startDate` and `loanDurationDays`),
 * kept in this browser. It is a convenience list, not a reservation; the Loan API reserves each
 * model separately when the borrower submits.
 */
export interface BagSelection {
  loanDurationDays?: number;
  startDate?: string;
}

export interface BagEntry extends BagSelection {
  modelId: string;
}

interface Bag {
  ids: string[];
  entries: BagEntry[];
  hydrated: boolean;
  get: (id: string) => BagEntry | undefined;
  has: (id: string) => boolean;
  add: (id: string, selection?: BagSelection) => void;
  update: (id: string, selection: BagSelection) => void;
  remove: (id: string) => void;
  clear: () => void;
}

const KEY = "loan-bag:v1";
const BagContext = createContext<Bag | null>(null);

function normalizeSelection(selection?: BagSelection): BagSelection {
  if (!selection) return {};
  const out: BagSelection = {};
  if (typeof selection.loanDurationDays === "number" && Number.isInteger(selection.loanDurationDays) && selection.loanDurationDays >= 1) {
    out.loanDurationDays = selection.loanDurationDays;
  }
  if (isValidIsoDate(selection.startDate)) {
    out.startDate = selection.startDate;
  }
  return out;
}

function read(): BagEntry[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: BagEntry[] = [];
    for (const item of raw) {
      if (typeof item === "string") {
        if (!item || seen.has(item)) continue;
        seen.add(item);
        out.push({ modelId: item });
        continue;
      }
      if (typeof item === "object" && item !== null) {
        const obj = item as Record<string, unknown>;
        const modelId = typeof obj.modelId === "string" ? obj.modelId : "";
        if (!modelId || seen.has(modelId)) continue;
        seen.add(modelId);
        const sel = normalizeSelection({
          loanDurationDays: typeof obj.loanDurationDays === "number" ? obj.loanDurationDays : undefined,
          startDate: typeof obj.startDate === "string" ? obj.startDate : undefined,
        });
        out.push({ modelId, ...sel });
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function BagProvider({ children }: { children: React.ReactNode }) {
  const [entries, setEntries] = useState<BagEntry[]>([]);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setEntries(read());
    setHydrated(true);
  }, []);
  useEffect(() => {
    const sync = (e: StorageEvent) => { if (e.key === KEY) setEntries(read()); };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  const save = useCallback((update: (prev: BagEntry[]) => BagEntry[]) => {
    setEntries((prev) => {
      const next = update(prev);
      try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* storage blocked: keep in memory */ }
      return next;
    });
  }, []);

  const ids = useMemo(() => entries.map((e) => e.modelId), [entries]);

  const value = useMemo<Bag>(() => ({
    ids,
    entries,
    hydrated,
    get: (id) => entries.find((e) => e.modelId === id),
    has: (id) => entries.some((e) => e.modelId === id),
    add: (id, selection) => save((p) => {
      const sel = normalizeSelection(selection);
      const idx = p.findIndex((e) => e.modelId === id);
      if (idx === -1) return [...p, { modelId: id, ...sel }];
      return p.map((e, i) => (i === idx ? { ...e, ...sel } : e));
    }),
    update: (id, selection) => save((p) => {
      const sel = normalizeSelection(selection);
      return p.map((e) => (e.modelId === id ? { ...e, ...sel } : e));
    }),
    remove: (id) => save((p) => p.filter((x) => x.modelId !== id)),
    clear: () => save(() => []),
  }), [ids, entries, hydrated, save]);

  return <BagContext.Provider value={value}>{children}</BagContext.Provider>;
}

/** Null outside BagProvider (e.g. isolated component tests): bag controls then render nothing. */
export function useBag(): Bag | null {
  return useContext(BagContext);
}
