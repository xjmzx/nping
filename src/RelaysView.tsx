import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RotateCcw, Search, X } from "lucide-react";
import { cn } from "./lib/cn";
import { exportRelays, importRelays, probeRelay, type RelayProbe } from "./lib/tauri";
import {
  compareValues,
  exportJson,
  type RelayEntry,
  matchesSearch,
  parseImport,
  relayKey,
  sortValue,
  type SortKey,
} from "./lib/relays";
import { cardsPerPage, isCardView, useColumns, useNow, useSort, useStoredView, useToast } from "./lib/ui";
import { relayLocationsFromHosts } from "./lib/hosts";
import { RelayCard, overallStatus } from "./components/RelayCard";
import { RELAY_COLUMNS, type RelayItem } from "./components/RelayTable";
import { CardGrid, RowActions } from "./components/Card";
import { DataTable } from "./components/DataTable";
import { WorldMap, type MapMarker } from "./components/WorldMap";
import {
  AddButton,
  CheckAllButton,
  Counts,
  Empty,
  ImportButton,
  Pager,
  Section,
  ToastText,
  ToolButton,
  ViewToggle,
  tally,
} from "./components/Section";
import { ExportButton, SyncStatus } from "./components/SyncStatus";
import { useExportSync } from "./lib/sync";

const DEFAULT_RELAYS = [
  "wss://relay.nfunc.xyz",
  "wss://relay.damus.io",
  "wss://nos.lol",
];

const STORAGE_KEY = "nping.relays";
const VIEW_KEY = "nping.view";
// Last result per relay url, so a restart doesn't blank the list. Keyed by
// url (not row id — ids are per session), kept apart from the list itself.
const RESULTS_KEY = "nping.relayResults";
// Country code per relay, keyed by url like the results above rather than
// stored in the list itself: `nping.relays` keeps its plain array of urls, so
// nothing has to migrate and a relay removed and added back keeps its place.
const PLACES_KEY = "nping.relayPlaces";
// One-shot: relay.fizx.uk was decommissioned (its host no longer resolves), so
// a list saved while it was a default drops it once. Flagged so a relay you
// add back by hand afterwards is left alone — this is a tester.
const FIZX_DROPPED_KEY = "nping.migrated.fizxRelayDropped";
const DEAD_RELAY = "wss://relay.fizx.uk";

interface StoredRelayResult {
  at: number;
  probe: RelayProbe;
}

function loadResults(): Record<string, StoredRelayResult> {
  try {
    const raw = localStorage.getItem(RESULTS_KEY);
    const v = raw ? (JSON.parse(raw) as Record<string, StoredRelayResult>) : null;
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/** The stored list with each row's remembered result attached. */
function loadInitial() {
  const rows = loadRows();
  const stored = loadResults();
  const probes: Record<string, RelayProbe> = {};
  const at: Record<string, number> = {};
  for (const r of rows) {
    const s = stored[relayKey(r.url)];
    if (s) {
      probes[r.id] = s.probe;
      at[r.id] = s.at;
    }
  }
  return { rows, probes, at };
}

interface Row {
  id: string;
  url: string;
  /** Country code typed on the card. Blank means "ask the host list", and if
   *  that has nothing either the relay stays off the map. */
  location: string;
}

function loadPlaces(): Record<string, string> {
  try {
    const raw = localStorage.getItem(PLACES_KEY);
    const v = raw ? (JSON.parse(raw) as Record<string, string>) : null;
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

function newId(): string {
  // crypto.randomUUID is available in the WebKit webview.
  return crypto.randomUUID();
}

function loadRows(): Row[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      let urls = JSON.parse(raw) as string[];
      if (Array.isArray(urls) && !localStorage.getItem(FIZX_DROPPED_KEY)) {
        urls = urls.filter((u) => typeof u !== "string" || relayKey(u) !== DEAD_RELAY);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(urls));
        localStorage.setItem(FIZX_DROPPED_KEY, "1");
      }
      if (Array.isArray(urls) && urls.length) {
        const places = loadPlaces();
        return urls.map((url) => ({ id: newId(), url, location: places[relayKey(url)] ?? "" }));
      }
    }
  } catch {
    /* fall through to defaults */
  }
  const places = loadPlaces();
  return DEFAULT_RELAYS.map((url) => ({ id: newId(), url, location: places[relayKey(url)] ?? "" }));
}

/** The relay tester: nping's original view. `brand` is the shared left side of
 *  the header (logo + view switch), owned by App. */
export default function RelaysView({ brand }: { brand: ReactNode }) {
  const [initial] = useState(loadInitial);
  const [rows, setRows] = useState<Row[]>(initial.rows);
  const [probes, setProbes] = useState<Record<string, RelayProbe>>(initial.probes);
  // When each row's probe was taken (epoch ms); read only alongside `probes`.
  const [checkedAt, setCheckedAt] = useState<Record<string, number>>(initial.at);
  const now = useNow();
  const [checking, setChecking] = useState<Record<string, boolean>>({});
  const [page, setPage] = useState(0);
  const [view, setView] = useStoredView(VIEW_KEY);
  const [query, setQuery] = useState("");
  const { sortKey, sortDir, onSort } = useSort<SortKey>();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [toast, setToast] = useToast();
  const searchRef = useRef<HTMLInputElement>(null);
  const cols = useColumns();

  // Every row with its derived status, duplicate flag and search verdict,
  // in the chosen sort (cards and list alike). An empty (just-added) row
  // always shows, so a search can't hide it.
  const items: RelayItem[] = useMemo(() => {
    const seen = new Map<string, number>();
    for (const r of rows) {
      if (r.url.trim()) seen.set(relayKey(r.url), (seen.get(relayKey(r.url)) ?? 0) + 1);
    }
    const list = rows
      .map((r) => {
        const probe = probes[r.id];
        const isChecking = !!checking[r.id];
        return {
          id: r.id,
          url: r.url,
          location: r.location,
          probe,
          checking: isChecking,
          status: overallStatus(probe, isChecking),
          dup: (seen.get(relayKey(r.url)) ?? 0) > 1,
          checkedAt: probe ? checkedAt[r.id] : undefined,
        };
      })
      .filter(
        (it) =>
          it.url.trim() === "" || matchesSearch(it.url, it.probe, it.status, it.dup, query),
      );
    if (!sortKey) return list;
    return [...list].sort((a, b) =>
      compareValues(
        sortValue(sortKey, a.url, a.probe, a.status),
        sortValue(sortKey, b.url, b.probe, b.status),
        sortDir,
      ),
    );
  }, [rows, probes, checkedAt, checking, query, sortKey, sortDir]);

  // Wide windows page two rows of cards at a time (6 at 3 columns); the
  // single-column default window just scrolls. The four-card view always
  // pages at four.
  const pageSize = cardsPerPage(view, cols > 1 ? cols * 2 : Infinity);
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  const safePage = Math.min(page, pageCount - 1);
  const visibleItems =
    pageSize === Infinity
      ? items
      : items.slice(safePage * pageSize, (safePage + 1) * pageSize);

  // A new search starts from the first page.
  useEffect(() => setPage(0), [query]);

  useEffect(() => {
    if (page !== safePage) setPage(safePage);
  }, [page, safePage]);

  // "/" jumps to search; PageUp / PageDown flip card pages. None of these
  // fire while typing in an input.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.key === "/") searchRef.current?.focus();
      else if (!isCardView(view)) return;
      else if (e.key === "PageDown") setPage((p) => Math.min(p + 1, pageCount - 1));
      else if (e.key === "PageUp") setPage((p) => Math.max(p - 1, 0));
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pageCount, view]);

  // Persist the relay list (urls only) whenever it changes, and the locations
  // beside it. Only relays that have one are written, so the map is empty
  // rather than full of blanks for anyone not using it.
  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(rows.map((r) => r.url)));
    const places: Record<string, string> = {};
    for (const r of rows) if (r.location.trim()) places[relayKey(r.url)] = r.location.trim();
    localStorage.setItem(PLACES_KEY, JSON.stringify(places));
  }, [rows]);

  useEffect(() => {
    const out: Record<string, StoredRelayResult> = {};
    for (const r of rows) {
      const probe = probes[r.id];
      const at = checkedAt[r.id];
      if (probe && at != null && r.url.trim()) out[relayKey(r.url)] = { at, probe };
    }
    try {
      localStorage.setItem(RESULTS_KEY, JSON.stringify(out));
    } catch {
      /* results are a convenience; the next check rebuilds them */
    }
  }, [rows, probes, checkedAt]);

  // Keep a live ref to rows so checkAll always sees the latest urls.
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  // Locations the host list already knows, so a relay you also run as a host
  // places itself. Read when the rows change — switching to this section is
  // what follows editing a host, so it picks those up without a reload.
  const inherited = useMemo(() => relayLocationsFromHosts(), [rows]);

  const entries: RelayEntry[] = useMemo(
    () => rows.map((r) => ({ url: r.url, location: r.location })),
    [rows],
  );
  const exported = useMemo(() => exportJson(entries), [entries]);
  const sync = useExportSync(
    "nping.relaysSync",
    exported,
    rows.every((r) => r.url.trim() === ""),
  );
  const syncRef = useRef(sync);
  syncRef.current = sync;

  const checkOne = useCallback(async (id: string) => {
    const row = rowsRef.current.find((r) => r.id === id);
    if (!row || row.url.trim() === "") return;
    setChecking((c) => ({ ...c, [id]: true }));
    try {
      const result = await probeRelay(row.url.trim());
      setProbes((p) => ({ ...p, [id]: result }));
      setCheckedAt((a) => ({ ...a, [id]: Date.now() }));
    } catch (e) {
      // The command shouldn't reject for ordinary failures, but guard anyway.
      setProbes((p) => ({
        ...p,
        [id]: {
          url: row.url,
          ok: false,
          connectOk: false,
          connectMs: null,
          connectError: String(e),
          reqOk: false,
          reqMs: null,
          reqEvents: 0,
          reqEose: false,
          reqError: null,
          notice: null,
          info: null,
          infoError: null,
        },
      }));
    } finally {
      setChecking((c) => ({ ...c, [id]: false }));
    }
  }, []);

  const checkAll = useCallback(() => {
    rowsRef.current
      .filter((r) => r.url.trim() !== "")
      .forEach((r) => void checkOne(r.id));
  }, [checkOne]);

  const updateLocation = useCallback((id: string, location: string) => {
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, location } : r)));
  }, []);

  const updateUrl = useCallback((id: string, url: string) => {
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, url } : r)));
    // The stored probe is for the old url — drop it so the card resets.
    setProbes((p) => {
      if (!(id in p)) return p;
      const next = { ...p };
      delete next[id];
      return next;
    });
  }, []);

  const addRow = useCallback(() => {
    const id = newId();
    setRows((rs) => [...rs, { id, url: "", location: "" }]);
    // Jump to the page the new card lands on (clamped once rows update), and
    // in the list view open its card so the url can be typed.
    setPage(Number.MAX_SAFE_INTEGER);
    setExpandedId(id);
  }, []);

  const doExport = useCallback(async () => {
    try {
      const json = exportJson(rowsRef.current.map((r) => ({ url: r.url, location: r.location })));
      const path = await exportRelays(json, undefined, syncRef.current.record?.path);
      if (path) {
        syncRef.current.markSynced(json, path, "export");
        setToast({ text: `Exported to ${path}`, tone: "ok" });
      }
    } catch (e) {
      setToast({ text: `Export failed: ${String(e)}`, tone: "alert" });
    }
  }, [setToast]);

  // Import merges: new urls are appended, ones already in the list (or
  // repeated within the file) are skipped.
  const doImport = useCallback(async () => {
    try {
      const file = await importRelays(syncRef.current.record?.path);
      if (file == null) return;
      const incoming = parseImport(file.contents);
      const wasEmpty = rowsRef.current.every((r) => r.url.trim() === "");
      const have = new Set(rowsRef.current.map((r) => relayKey(r.url)));
      const fresh: Row[] = [];
      for (const entry of incoming) {
        const k = relayKey(entry.url);
        if (have.has(k)) continue;
        have.add(k);
        fresh.push({ id: newId(), url: entry.url, location: entry.location });
      }
      setRows((rs) => [...rs, ...fresh]);
      if (wasEmpty)
        syncRef.current.markSynced(
          exportJson(fresh.map((r) => ({ url: r.url, location: r.location }))),
          file.path,
          "import",
        );
      else syncRef.current.rememberPath(file.path);
      const skipped = incoming.length - fresh.length;
      setToast({
        text:
          `Imported ${fresh.length} relay${fresh.length === 1 ? "" : "s"}` +
          (skipped ? ` · ${skipped} already in the list` : ""),
        tone: "ok",
      });
    } catch (e) {
      setToast({ text: `Import failed: ${e instanceof Error ? e.message : String(e)}`, tone: "alert" });
    }
  }, [setToast]);

  const removeRow = useCallback((id: string) => {
    setRows((rs) => rs.filter((r) => r.id !== id));
    setProbes((p) => {
      const next = { ...p };
      delete next[id];
      return next;
    });
  }, []);

  const resetDefaults = useCallback(() => {
    // Keep any location already stored for a default relay, so a reset of the
    // list behaves like a fresh load rather than silently clearing the map.
    const places = loadPlaces();
    setRows(
      DEFAULT_RELAYS.map((url) => ({ id: newId(), url, location: places[relayKey(url)] ?? "" })),
    );
    setProbes({});
    setChecking({});
    setPage(0);
  }, []);

  const anyChecking = Object.values(checking).some(Boolean);
  const counts = useMemo(
    () => tally(rows.map((r) => overallStatus(probes[r.id], !!checking[r.id]))),
    [rows, probes, checking],
  );

  const card = (it: RelayItem) => (
    <RelayCard
      url={it.url}
      location={it.location}
      inheritedLocation={inherited[relayKey(it.url)]}
      probe={it.probe}
      checking={it.checking}
      checkedAt={it.checkedAt}
      now={now}
      onChange={(url) => updateUrl(it.id, url)}
      onLocationChange={(location) => updateLocation(it.id, location)}
      onCheck={() => void checkOne(it.id)}
      onRemove={() => removeRow(it.id)}
    />
  );

  const listed = view === "list" && items.length > 0;

  return (
    <Section
      brand={brand}
      flushTop={listed}
      controls={
        <>
          {/* Below md the box is just its icon, and opens leftwards over the
              brand while focused or holding a query; from md up it sits in
              the row at full width. */}
          <div className="relative shrink-0 h-8 w-8 md:w-40 lg:w-64">
            <div
              className={cn(
                // Open, it stops short of the section switch: 23.5rem is the
                // header's left padding + switch + gap, and the controls to
                // the right of the box. Add a control here and grow it.
                "absolute right-0 inset-y-0 z-10 w-full max-md:focus-within:w-[min(14rem,calc(100vw-23.5rem))]",
                query && "max-md:w-[min(14rem,calc(100vw-23.5rem))]",
              )}
            >
              <Search
                size={14}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted pointer-events-none"
              />
              <input
                ref={searchRef}
                value={query}
                spellCheck={false}
                placeholder="Search  (/)"
                title={"Filter relays by url, software or description.\nnip:42 — relays that list NIP-42\nis:ok · is:warn · is:fail · is:dup"}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setQuery("");
                    e.currentTarget.blur();
                  }
                }}
                className={cn(
                  "w-full h-full pl-8 pr-7 rounded-md bg-surface text-sm text-fg",
                  "placeholder:text-muted/60 focus:outline-none focus:ring-1 focus:ring-accent/50",
                  // Collapsed, the left padding alone is the icon's 32px square.
                  !query && "max-md:pr-0 max-md:focus:pr-7",
                  "max-md:placeholder:text-transparent max-md:focus:placeholder:text-muted/60",
                )}
              />
              {query && (
                <button
                  onClick={() => setQuery("")}
                  title="Clear search"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-muted hover:text-fg"
                >
                  <X size={14} />
                </button>
              )}
            </div>
          </div>
          <ViewToggle view={view} onChange={setView} />
          <ImportButton what="relays" onClick={() => void doImport()} />
          <ExportButton
            stale={sync.stale}
            disabled={rows.length === 0}
            record={sync.record}
            onClick={() => void doExport()}
          />
          <ToolButton onClick={resetDefaults} title="Restore default relays">
            <RotateCcw size={16} />
          </ToolButton>
          <AddButton what="relay" onClick={addRow} />
          <CheckAllButton
            busy={anyChecking}
            disabled={rows.every((r) => r.url.trim() === "")}
            onClick={checkAll}
          />
        </>
      }
      footer={
        <>
          <Counts total={rows.length} shown={items.length} noun="relay" {...counts} />
          <SyncStatus savedFlash={sync.savedFlash} stale={sync.stale} record={sync.record} />
          <ToastText toast={toast} />
          {isCardView(view) && pageCount > 1 && (
            <Pager page={safePage} pageCount={pageCount} onPage={setPage} />
          )}
        </>
      }
    >
      {rows.length === 0 ? (
        <Empty>
          <span>
            No relays. Click <span className="text-fg">Add</span> or import a JSON list.
          </span>
        </Empty>
      ) : items.length === 0 ? (
        <Empty>
          <span>
            No relays match <span className="text-fg font-mono">{query}</span>.
          </span>
        </Empty>
      ) : view === "map" ? (
        <WorldMap
          latencyName="connect"
          markers={items.map(
            (it): MapMarker => ({
              id: it.id,
              label: it.url.replace(/^wss?:\/\//, "").replace(/\/+$/, ""),
              status: it.status,
              location: it.location.trim() || inherited[relayKey(it.url)] || "",
              // The websocket open, not an ICMP round trip — TCP, TLS and the
              // upgrade, so several trips plus a handshake. Named "connect" on
              // the map for that reason: it's the right order of magnitude and
              // the wrong number to call a ping.
              latencyMs: it.probe?.connectMs ?? null,
            }),
          )}
        />
      ) : view === "list" ? (
        <DataTable
          columns={RELAY_COLUMNS}
          items={items}
          id={(it) => it.id}
          sortKey={sortKey}
          sortDir={sortDir}
          onSort={onSort}
          expandedId={expandedId}
          onToggle={(id) => setExpandedId((cur) => (cur === id ? null : id))}
          wide={cols > 1}
          actions={(it) => (
            <RowActions
              small
              checking={it.checking}
              disabled={it.url.trim() === ""}
              what="relay"
              onCheck={() => void checkOne(it.id)}
              onRemove={() => removeRow(it.id)}
            />
          )}
          expanded={card}
        />
      ) : (
        <CardGrid big={view === "cards4"}>
          {visibleItems.map((it) => (
            <Fragment key={it.id}>{card(it)}</Fragment>
          ))}
        </CardGrid>
      )}
    </Section>
  );
}
