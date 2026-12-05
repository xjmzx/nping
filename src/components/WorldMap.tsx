// The map view: every relay or host that has a country code, drawn as a pip
// on the world map, with zoom and pan.
//
// The map itself is `public/world_map.svg` — one `<path fill="currentColor">`
// over a 1294.55 × 719.05 viewBox. The webview parses SVG natively, so it is
// fetched once and its path reused here; none of JTX's SVG-parsing or Canvas
// code has an equivalent on this side.
//
// Pips and arcs are drawn in screen space, not map space — the land is
// transformed by the camera and everything else is positioned by applying the
// same transform by hand, so a pip, its label, the gap between fanned pips and
// the weight of an arc stay the same size however far you zoom. JTX does the
// same, for the same reason. The camera transform is a uniform scale and a
// translate, so a curve's control point can be transformed like any other
// point and the arc keeps its shape exactly.

import { useCallback, useEffect, useRef, useState } from "react";
import { Minus, Plus, Maximize2, Share2 } from "lucide-react";
import { cn } from "../lib/cn";
import {
  MAP_H,
  MAP_W,
  arcControl,
  fanOffset,
  groupByLocation,
  isPlaceable,
  loadArcs,
  suggestCode,
  loadHome,
  locate,
  saveArcs,
  saveHome,
  type Point,
} from "../lib/geo";
import type { Status } from "./StatusDot";

const FILL: Record<Status, string> = {
  idle: "fill-muted/50",
  checking: "fill-digital",
  ok: "fill-ok",
  warn: "fill-warn",
  fail: "fill-alert",
};

/** Worst case wins, so a cluster's pip shows the thing you need to know. */
const SEVERITY: Record<Status, number> = { idle: 0, ok: 1, checking: 2, warn: 3, fail: 4 };

const MIN_SCALE = 1;
const MAX_SCALE = 12;
const ZOOM_STEP = 1.6;

/** Gap between pips of machines in the same country, in on-screen units. It
 *  does not scale, so zooming in tightens the fan geographically. */
const FAN = 10;
/** Only fan once that gap is worth less than this on the map. At scale 1 a
 *  10-unit fan is about 2.4° of latitude near the Netherlands, which puts a
 *  pip in the North Sea — so until it's zoomed in, a country shows one pip on
 *  its exact point with the names listed under it. */
const MAX_FAN_MAP_UNITS = 3.5;

/** How far an arc bows out of the straight line, as a fraction of its
 *  length — enough to read as a link rather than a chord. */
const ARC_BOW = 0.18;

/** The round trip at which an arc is already as faint and thin as it gets.
 *  Past about here the picture has said all it can and the number is what
 *  you want. */
const SLOW_MS = 300;

/** How far a pip has to be from home before an arc is worth drawing. Below
 *  it the two are the same point on screen — a server in your own country —
 *  and the home ring around the pip already says so. */
const MIN_ARC_PX = 2;

/** An arc's weight from its round trip: faster is thicker and brighter, the
 *  way a good link reads. A trip nothing has measured yet is drawn at its
 *  faintest, so the link shows without claiming a number.
 *
 *  Deliberately outside the status colours. nping has no view on what
 *  latency is acceptable — a server on the far side of the world is slow and
 *  perfectly healthy — so an arc never turns amber or red, and a green pip is
 *  never contradicted by the line running into it. */
function arcStyle(ms: number | null): { width: number; opacity: number } {
  if (ms == null) return { width: 0.6, opacity: 0.18 };
  const t = Math.min(1, Math.max(0, ms) / SLOW_MS);
  return { width: 2 - 1.3 * t, opacity: 0.8 - 0.55 * t };
}

function msText(ms: number): string {
  return `${Math.round(ms)} ms`;
}

/** The slowest round trip in a group, for the one arc a cluster draws. Worst
 *  case wins, as it does for the cluster's status. */
function slowest(items: MapMarker[]): number | null {
  let out: number | null = null;
  for (const m of items) {
    const ms = m.latencyMs;
    if (ms != null && (out == null || ms > out)) out = ms;
  }
  return out;
}

export interface MapMarker {
  id: string;
  label: string;
  status: Status;
  /** Country code; anything the map can't place goes to the unplaced list. */
  location: string;
  /** Round trip in ms, if anything has measured one — ICMP for a host, the
   *  websocket connect for a relay. Null until it's been checked. */
  latencyMs?: number | null;
}

/** One pip as it will be drawn: its screen position, and everything the arc
 *  into it needs. Arcs and pips are built from one list so they can't
 *  disagree about where a machine is. */
interface Placed {
  key: string;
  /** Screen position of the pip itself. */
  at: Point;
  /** Screen position of its country's point — where a leader line starts. */
  anchor: Point;
  leader: boolean;
  status: Status;
  label: string;
  extra?: { label: string; status: Status }[];
  title: string;
  ms: number | null;
  /** `ms` is the slowest of several machines sharing this pip, not one
   *  machine's own figure — the arc's label says so. */
  slow: boolean;
}

/** The land path, fetched once per session and kept for every later render. */
let cachedPath: string | null = null;
let inFlight: Promise<string> | null = null;

function useWorldPath(): { path: string | null; error: string | null } {
  const [path, setPath] = useState<string | null>(cachedPath);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (cachedPath) return;
    let live = true;
    // One request even if several maps mount at once: the promise is shared,
    // not just the result.
    inFlight ??= (async () => {
      const res = await fetch("world_map.svg");
      if (!res.ok) throw new Error(`world_map.svg: ${res.status}`);
      const doc = new DOMParser().parseFromString(await res.text(), "image/svg+xml");
      const d = doc.querySelector("path")?.getAttribute("d");
      if (!d) throw new Error("world_map.svg has no path");
      cachedPath = d;
      return d;
    })();
    inFlight.then(
      (d) => live && setPath(d),
      (e) => {
        inFlight = null;
        if (live) setError(e instanceof Error ? e.message : String(e));
      },
    );
    return () => {
      live = false;
    };
  }, []);
  return { path, error };
}

interface Camera {
  scale: number;
  x: number;
  y: number;
}

const HOME: Camera = { scale: 1, x: 0, y: 0 };

/** Keep the map covering the frame: at scale 1 it sits exactly in it, and
 *  zoomed in it can't be dragged past its own edges. */
function clamp(c: Camera): Camera {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, c.scale));
  return {
    scale,
    x: Math.min(0, Math.max(MAP_W * (1 - scale), c.x)),
    y: Math.min(0, Math.max(MAP_H * (1 - scale), c.y)),
  };
}

/** Zoom about a fixed point, so whatever is under the pointer stays there. */
function zoomAt(c: Camera, factor: number, at: Point): Camera {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, c.scale * factor));
  return clamp({
    scale,
    x: at.x - ((at.x - c.x) / c.scale) * scale,
    y: at.y - ((at.y - c.y) / c.scale) * scale,
  });
}

function Pip({
  at,
  status,
  label,
  extra,
  title,
}: {
  at: Point;
  status: Status;
  label: string;
  /** Further lines under the label — the other machines in this country. */
  extra?: { label: string; status: Status }[];
  title: string;
}) {
  return (
    <g>
      <circle cx={at.x} cy={at.y} r={6} className={cn(FILL[status], "opacity-25")} />
      <circle cx={at.x} cy={at.y} r={3} className={FILL[status]} />
      {/* Stroked in the background colour and painted stroke-first, so a
          label over a coastline or another label stays readable. */}
      <text
        x={at.x}
        y={at.y + 11}
        textAnchor="middle"
        className="fill-fg/85 stroke-bg font-mono"
        style={{ fontSize: 9, strokeWidth: 2.5, paintOrder: "stroke" }}
      >
        {label}
      </text>
      {extra?.map((e, i) => (
        <text
          key={e.label + i}
          x={at.x}
          y={at.y + 11 + (i + 1) * 10}
          textAnchor="middle"
          className={cn("stroke-bg font-mono", FILL[e.status])}
          style={{ fontSize: 9, strokeWidth: 2.5, paintOrder: "stroke" }}
        >
          {e.label}
        </text>
      ))}
      <title>{title}</title>
    </g>
  );
}

export function WorldMap({
  markers,
  /** What the round trip in `latencyMs` actually measures, for the labels:
   *  "ping" for a host, "connect" for a relay. */
  latencyName = "round trip",
}: {
  markers: MapMarker[];
  latencyName?: string;
}) {
  const { path, error } = useWorldPath();
  const svgRef = useRef<SVGSVGElement>(null);
  const [cam, setCam] = useState<Camera>(HOME);
  const drag = useRef<{ x: number; y: number; cam: Camera } | null>(null);
  const [dragging, setDragging] = useState(false);
  // Where this computer is, and whether to draw the arcs. Both belong to the
  // machine rather than to a section, so both views read the same two keys.
  const [home, setHome] = useState(loadHome);
  const [arcs, setArcs] = useState(loadArcs);

  useEffect(() => saveHome(home), [home]);
  useEffect(() => saveArcs(arcs), [arcs]);

  const { groups, unplaced } = groupByLocation(markers, (m) => m.location);

  // Buttons and keys zoom about the middle of what's placed, not the middle
  // of the map — most lists sit in a country or two, and the map's own centre
  // is open ocean, so zooming there walks away from everything.
  const focus: Point = groups.length
    ? {
        x: groups.reduce((t, g) => t + g.anchor.x, 0) / groups.length,
        y: groups.reduce((t, g) => t + g.anchor.y, 0) / groups.length,
      }
    : { x: MAP_W / 2, y: MAP_H / 2 };
  const focusRef = useRef(focus);
  focusRef.current = focus;

  /** A mouse position in the svg's own coordinates. */
  const toMap = useCallback((e: { clientX: number; clientY: number }): Point => {
    const svg = svgRef.current;
    if (!svg) return { x: MAP_W / 2, y: MAP_H / 2 };
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: MAP_W / 2, y: MAP_H / 2 };
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    return { x: p.x, y: p.y };
  }, []);

  // Wheel zoom has to be a non-passive listener — React's onWheel is passive,
  // so it can't preventDefault and the page scrolls instead of the map zooming.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = Math.pow(ZOOM_STEP, -e.deltaY / 240);
      setCam((c) => zoomAt(c, factor, toMap(e)));
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [toMap]);

  useEffect(() => {
    if (!drag.current) return;
    const onMove = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const p = toMap(e);
      setCam(clamp({ ...d.cam, x: d.cam.x + (p.x - d.x), y: d.cam.y + (p.y - d.y) }));
    };
    const onUp = () => {
      drag.current = null;
      setDragging(false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [dragging, toMap]);

  // + / − / 0 while the map is showing, matching JTX's keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.key === "+" || e.key === "=") setCam((c) => zoomAt(c, ZOOM_STEP, focusRef.current));
      else if (e.key === "-") setCam((c) => zoomAt(c, 1 / ZOOM_STEP, focusRef.current));
      else if (e.key === "0") setCam(HOME);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (error) {
    return <p className="text-xs text-alert text-center py-8">The map didn&apos;t load — {error}</p>;
  }

  const toScreen = (p: Point): Point => ({
    x: p.x * cam.scale + cam.x,
    y: p.y * cam.scale + cam.y,
  });
  // Fanning is only honest once the gap is small on the map itself.
  const fanned = FAN / cam.scale <= MAX_FAN_MAP_UNITS;

  // The toggle is the whole latency layer, not just the curves: with it on
  // the round trip is shown beside each name, with it off the labels read as
  // they did. So the numbers are there before a home is typed, which is also
  // how you see there is something for an arc to carry.
  const labelOf = (m: MapMarker) =>
    arcs && m.latencyMs != null ? `${m.label} · ${msText(m.latencyMs)}` : m.label;
  const titleOf = (m: MapMarker) =>
    m.latencyMs != null ? `${m.label} (${latencyName} ${msText(m.latencyMs)})` : m.label;

  const placed: Placed[] = [];
  for (const g of groups) {
    const a = toScreen(g.anchor);
    if (g.items.length === 1 || !fanned) {
      // One pip on the country's exact point. The others are named under it
      // rather than moved off the country to make room.
      const worst = g.items.reduce<Status>(
        (w, m) => (SEVERITY[m.status] > SEVERITY[w] ? m.status : w),
        "idle",
      );
      placed.push({
        key: g.code,
        at: a,
        anchor: a,
        leader: false,
        status: g.items.length === 1 ? g.items[0].status : worst,
        label: labelOf(g.items[0]),
        extra: g.items.slice(1).map((m) => ({ label: labelOf(m), status: m.status })),
        title: `${g.code} · ${g.items.map(titleOf).join(", ")}`,
        ms: slowest(g.items),
        slow: g.items.length > 1,
      });
    } else {
      g.items.forEach((m, i) => {
        const off = fanOffset(i, g.items.length, FAN);
        placed.push({
          key: m.id,
          at: { x: a.x + off.x, y: a.y + off.y },
          anchor: a,
          leader: true,
          status: m.status,
          label: labelOf(m),
          title: `${titleOf(m)} · ${g.code}`,
          ms: m.latencyMs ?? null,
          slow: false,
        });
      });
    }
  }

  const homeCode = home.trim().toUpperCase();
  const homeBad = homeCode !== "" && !isPlaceable(homeCode);
  const homePoint = arcs && !homeBad ? locate(homeCode) : null;
  const homeAt = homePoint ? toScreen(homePoint) : null;
  // One arc per pip, so a cluster draws one line while it is one pip and
  // splits into a line each once zooming fans it out.
  const arcList = homeAt
    ? placed.filter((pl) => Math.hypot(pl.at.x - homeAt.x, pl.at.y - homeAt.y) >= MIN_ARC_PX)
    : [];

  // "nothing typed" and "typed, but not a code" are different mistakes.
  const noCode = unplaced.filter((m) => m.location.trim() === "");
  const badCode = unplaced.filter((m) => m.location.trim() !== "");
  // Only suggest when every bad code is the same mistake; two different
  // wrong codes with one "try …" after them would read as advice for both.
  const badCodes = new Set(badCode.map((m) => m.location.trim().toUpperCase()));
  const hintForBad = badCodes.size === 1 ? suggestCode([...badCodes][0]) : null;

  const measured = arcList.filter((pl) => pl.ms != null).length;
  const hint = homeBad
    ? `“${homeCode}” isn't a country code this map places`
    : homeCode === ""
      ? "a country code here draws an arc to each server"
      : !arcs
        ? "arcs are off"
        : placed.length === 0
          ? "nothing placed to draw an arc to"
          : arcList.length === 0
            ? `everything placed is in ${homeCode} as well`
            : measured === 0
              ? `${arcList.length} ${arcList.length === 1 ? "arc" : "arcs"} — nothing checked yet, so they're all at their faintest`
              : `${arcList.length} ${arcList.length === 1 ? "arc" : "arcs"} — thicker and brighter is a shorter ${latencyName}`;

  return (
    <div className="mx-auto max-w-[1880px] h-full flex flex-col gap-3">
      <div className="relative flex-1 min-h-0">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${MAP_W} ${MAP_H}`}
          className={cn("w-full h-full select-none touch-none", dragging ? "cursor-grabbing" : "cursor-grab")}
          role="img"
          aria-label={`World map, ${markers.length - unplaced.length} of ${markers.length} placed`}
          onPointerDown={(e) => {
            const p = toMap(e);
            drag.current = { x: p.x, y: p.y, cam };
            setDragging(true);
          }}
          onDoubleClick={(e) => setCam((c) => zoomAt(c, ZOOM_STEP, toMap(e)))}
        >
          {/* The land. Only the `d` is taken from the file, so `fill` has to
              be set here: a path with no fill defaults to black, not to the
              `fill="currentColor"` the source carries. */}
          {path && (
            <g transform={`translate(${cam.x} ${cam.y}) scale(${cam.scale})`}>
              <path d={path} fill="currentColor" fillRule="evenodd" className="text-surfaceHover" />
            </g>
          )}

          {/* Arcs under the pips and under the home ring, so a line never
              sits over the thing it runs into. */}
          {arcList.map((pl) => {
            const c = arcControl(homeAt!, pl.at, ARC_BOW);
            const st = arcStyle(pl.ms);
            return (
              <path
                key={`arc-${pl.key}`}
                d={`M ${homeAt!.x} ${homeAt!.y} Q ${c.x} ${c.y} ${pl.at.x} ${pl.at.y}`}
                fill="none"
                strokeWidth={st.width}
                strokeOpacity={st.opacity}
                strokeLinecap="round"
                // A trip nothing has measured is dashed, not merely faint:
                // at the slow end a measured arc is nearly as pale, and
                // "slow" and "unknown" must not look like each other.
                strokeDasharray={pl.ms == null ? "3 4" : undefined}
                className="stroke-accent"
              >
                <title>
                  {pl.ms == null
                    ? `${pl.title} — no ${latencyName} measured`
                    : `${pl.title} — ${pl.slow ? "slowest " : ""}${latencyName} ${msText(pl.ms)} from ${homeCode}`}
                </title>
              </path>
            );
          })}

          {homeAt && (
            <g>
              <circle
                cx={homeAt.x}
                cy={homeAt.y}
                r={8}
                fill="none"
                strokeWidth={1.2}
                strokeOpacity={0.8}
                className="stroke-accent"
              />
              <circle cx={homeAt.x} cy={homeAt.y} r={2} className="fill-accent" />
              {/* Above the pip, where the server labels aren't. */}
              <text
                x={homeAt.x}
                y={homeAt.y - 12}
                textAnchor="middle"
                className="fill-accent/90 stroke-bg font-mono"
                style={{ fontSize: 9, strokeWidth: 2.5, paintOrder: "stroke" }}
              >
                home
              </text>
              <title>{`Home — ${homeCode}`}</title>
            </g>
          )}

          {placed.map((pl) => (
            <g key={pl.key}>
              {pl.leader && (
                <line
                  x1={pl.anchor.x}
                  y1={pl.anchor.y}
                  x2={pl.at.x}
                  y2={pl.at.y}
                  className="stroke-muted/40"
                  strokeWidth={0.8}
                />
              )}
              <Pip
                at={pl.at}
                status={pl.status}
                label={pl.label}
                extra={pl.extra}
                title={pl.title}
              />
            </g>
          ))}
        </svg>

        <div className="absolute bottom-1 right-1 flex flex-col gap-1">
          <button
            onClick={() => setArcs((on) => !on)}
            title={arcs ? "Hide the latency arcs" : "Show the latency arcs"}
            aria-pressed={arcs}
            className={cn(
              "p-1.5 rounded-md bg-panel/80 border transition-colors",
              arcs
                ? "border-accent/50 text-accent hover:bg-surface"
                : "border-surface/60 text-muted hover:text-fg hover:bg-surface",
            )}
          >
            <Share2 size={14} />
          </button>
          {(
            [
              [Plus, "Zoom in (+)", () => setCam((c) => zoomAt(c, ZOOM_STEP, focus))],
              [Minus, "Zoom out (−)", () => setCam((c) => zoomAt(c, 1 / ZOOM_STEP, focus))],
              [Maximize2, "Whole world (0)", () => setCam(HOME)],
            ] as const
          ).map(([Icon, title, onClick]) => (
            <button
              key={title}
              onClick={onClick}
              title={title}
              className="p-1.5 rounded-md bg-panel/80 border border-surface/60 text-muted
                         hover:text-fg hover:bg-surface transition-colors"
            >
              <Icon size={14} />
            </button>
          ))}
        </div>
      </div>

      <div className="shrink-0 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs">
        <span className="inline-flex items-center gap-1.5">
          <label htmlFor="map-home" className="text-muted/70">
            Home
          </label>
          <input
            id="map-home"
            value={home}
            // Two letters, upper case, nothing else — the field can only ever
            // hold the shape of a country code.
            onChange={(e) =>
              setHome(e.target.value.replace(/[^a-zA-Z]/g, "").slice(0, 2).toUpperCase())
            }
            placeholder="··"
            spellCheck={false}
            title="The country this computer is in — where the latency arcs start"
            className="w-9 px-1 py-0.5 text-center font-mono rounded border border-surface
                       bg-surface/60 text-fg placeholder:text-muted/50
                       focus:outline-none focus:border-muted/60"
          />
        </span>
        <span className={cn("text-balance", homeBad ? "text-warn" : "text-muted/70")}>{hint}</span>
      </div>

      {/* Two different faults, and telling them apart is the whole value of
          the line: one is "you haven't said", the other is "what you said
          isn't a code" — which read as the same thing until a machine with
          `SW` typed into it was reported as having no country code. */}
      {noCode.length > 0 && (
        <p className="shrink-0 text-xs text-muted text-center text-balance">
          <span className="text-muted/70">Not on the map — no country code: </span>
          {noCode.map((m, i) => (
            <span key={m.id}>
              {i > 0 && <span className="text-muted/40"> · </span>}
              <span className="font-mono text-fg/70">{m.label}</span>
            </span>
          ))}
        </p>
      )}

      {badCode.length > 0 && (
        <p className="shrink-0 text-xs text-center text-balance">
          <span className="text-warn/80">Not on the map — not a country code: </span>
          {badCode.map((m, i) => (
            <span key={m.id}>
              {i > 0 && <span className="text-muted/40"> · </span>}
              <span className="font-mono text-fg/70">{m.label}</span>
              <span className="font-mono text-warn/90"> {m.location.trim().toUpperCase()}</span>
            </span>
          ))}
          {hintForBad && <span className="text-muted/70"> — try {hintForBad}</span>}
        </p>
      )}
    </div>
  );
}
