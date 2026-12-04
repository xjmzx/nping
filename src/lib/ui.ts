// View state both sections share: the card grid's column count, the ticking
// clock behind "3 min ago", the remembered cards/list choice, the footer
// toast and the three-state column sort.

import { useCallback, useEffect, useState } from "react";
import type { SortDir } from "./relays";

// The card grid's breakpoints (lg → 2 columns, xl → 3). CardGrid's classes
// must use the same two; the list view drops its secondary columns below lg.
const MQ_2COL = "(min-width: 1024px)";
const MQ_3COL = "(min-width: 1280px)";

function useMediaQuery(q: string): boolean {
  const [on, setOn] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const update = () => setOn(m.matches);
    m.addEventListener("change", update);
    return () => m.removeEventListener("change", update);
  }, [q]);
  return on;
}

export function useColumns(): number {
  const two = useMediaQuery(MQ_2COL);
  const three = useMediaQuery(MQ_3COL);
  return three ? 3 : two ? 2 : 1;
}

/** The current time, re-read every 30 s — enough for "checked 3 min ago". */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** `cards4` is the readability view: four larger cards, scaled up. It pages
 *  at four whatever the window width, which is the whole point of it — the
 *  `cards` view instead fills the width and pages at two rows. */
export type View = "cards" | "cards4" | "list" | "map";

const VIEWS: readonly View[] = ["cards", "cards4", "list", "map"];

/** The two card views. The list and the map page nothing and have no grid. */
export function isCardView(view: View): boolean {
  return view === "cards" || view === "cards4";
}

function isView(v: unknown): v is View {
  return typeof v === "string" && (VIEWS as readonly string[]).includes(v);
}

/** How many cards a page holds. The four-card view is always four; any other
 *  card view keeps whatever the section does normally, which differs — Relays
 *  pages two rows of cards, Hosts has never paged at all. Pass that in as
 *  `normal` (use `Infinity` for "show them all") so adding this view doesn't
 *  quietly start paging a section that didn't. */
export function cardsPerPage(view: View, normal: number): number {
  if (!isCardView(view)) return Infinity;
  return view === "cards4" ? 4 : normal;
}

export function useStoredView(key: string): [View, (v: View) => void] {
  const [view, setView] = useState<View>(() => {
    try {
      const v = localStorage.getItem(key);
      return isView(v) ? v : "cards";
    } catch {
      return "cards";
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, view);
    } catch {
      /* the view is a convenience; fine to lose */
    }
  }, [key, view]);
  return [view, setView];
}

export type Toast = { text: string; tone: "ok" | "alert" } | null;

/** A footer message that clears itself after 6 s. */
export function useToast(): [Toast, (t: Toast) => void] {
  const [toast, setToast] = useState<Toast>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);
  return [toast, setToast];
}

/** First click sorts ascending (status: failures first); second flips; third
 *  returns to the stored order. */
export function useSort<K extends string>() {
  const [sortKey, setSortKey] = useState<K | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const onSort = useCallback(
    (key: K) => {
      if (sortKey !== key) {
        setSortKey(key);
        setSortDir("asc");
      } else if (sortDir === "asc") setSortDir("desc");
      else setSortKey(null);
    },
    [sortKey, sortDir],
  );
  return { sortKey, sortDir, onSort };
}
