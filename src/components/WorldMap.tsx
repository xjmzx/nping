// The map view: every relay or host that has a country code, drawn as a pip
// on the world map.
//
// The map itself is `public/world_map.svg` — one `<path fill="currentColor">`
// over a 1294.55 × 719.05 viewBox. The webview parses SVG natively, so it is
// fetched once and its path reused here; none of JTX's SVG-parsing or Canvas
// code has an equivalent on this side. `currentColor` means the land takes
// whatever colour this component sets, so it themes itself.

import { useEffect, useState } from "react";
import { cn } from "../lib/cn";
import { MAP_H, MAP_W, spread, type Placed } from "../lib/geo";
import type { Status } from "./StatusDot";

/** Fill per status, matching StatusDot's vocabulary. */
const FILL: Record<Status, string> = {
  idle: "fill-muted/50",
  checking: "fill-digital",
  ok: "fill-ok",
  warn: "fill-warn",
  fail: "fill-alert",
};

export interface MapMarker {
  id: string;
  /** Shown beside the pip. */
  label: string;
  status: Status;
  /** Country code; anything the map can't place sends it to the unplaced list. */
  location: string;
}

/** The land path, fetched once per session and kept for every later render. */
let cachedPath: string | null = null;

function useWorldPath(): { path: string | null; error: string | null } {
  const [path, setPath] = useState<string | null>(cachedPath);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (cachedPath) return;
    let live = true;
    void (async () => {
      try {
        const res = await fetch("world_map.svg");
        if (!res.ok) throw new Error(`world_map.svg: ${res.status}`);
        const doc = new DOMParser().parseFromString(await res.text(), "image/svg+xml");
        const d = doc.querySelector("path")?.getAttribute("d");
        if (!d) throw new Error("world_map.svg has no path");
        cachedPath = d;
        if (live) setPath(d);
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      live = false;
    };
  }, []);
  return { path, error };
}

function Pip({ placed, onSelect }: { placed: Placed<MapMarker>; onSelect?: (id: string) => void }) {
  const { item, at, anchor } = placed;
  const fanned = at.x !== anchor.x || at.y !== anchor.y;
  // A fanned pip puts its label on the side away from the cluster's centre,
  // so the ring opens up instead of stacking every label in one band. The
  // pair in the Netherlands sat level with Britain's otherwise.
  const above = fanned && at.y < anchor.y;
  return (
    <g
      className={cn(onSelect && "cursor-pointer")}
      onClick={onSelect ? () => onSelect(item.id) : undefined}
    >
      {/* Only drawn when the pip was moved off its country's point, so the
          line says "it is really here", not "it is somewhere near here". */}
      {fanned && (
        <line
          x1={anchor.x}
          y1={anchor.y}
          x2={at.x}
          y2={at.y}
          className="stroke-muted/40"
          strokeWidth={0.8}
        />
      )}
      <circle cx={at.x} cy={at.y} r={6} className={cn(FILL[item.status], "opacity-25")} />
      <circle cx={at.x} cy={at.y} r={3} className={FILL[item.status]} />
      {/* Stroked in the background colour and painted stroke-first, so a
          label that lands on top of another is still readable. Europe puts
          several countries within a few map units of each other. */}
      {/* Centred under the pip rather than off to one side: neighbouring
          countries are only a few map units apart, and labels that all run
          rightwards collide (GB's lands on NL's). Stroked in the background
          colour, painted stroke-first, so any overlap stays readable. */}
      <text
        x={at.x}
        y={above ? at.y - 6 : at.y + 11}
        textAnchor="middle"
        className="fill-fg/85 stroke-bg font-mono"
        style={{ fontSize: 9, strokeWidth: 2.5, paintOrder: "stroke" }}
      >
        {item.label}
      </text>
      <title>{`${item.label} · ${item.location.toUpperCase()}`}</title>
    </g>
  );
}

export function WorldMap({
  markers,
  onSelect,
}: {
  markers: MapMarker[];
  /** Called with a marker's id when its pip is clicked. */
  onSelect?: (id: string) => void;
}) {
  const { path, error } = useWorldPath();
  const { placed, unplaced } = spread(markers, (m) => m.location);

  if (error) {
    return (
      <p className="text-xs text-alert text-center py-8">
        The map didn&apos;t load — {error}
      </p>
    );
  }

  return (
    // A column the height of the scroller, so the map fits the window instead
    // of running under the footer: the svg takes what's left after the
    // unplaced line, and preserveAspectRatio centres the world in it.
    <div className="mx-auto max-w-[1880px] h-full flex flex-col gap-3">
      <svg
        viewBox={`0 0 ${MAP_W} ${MAP_H}`}
        className="w-full flex-1 min-h-0 select-none"
        role="img"
        aria-label={`World map, ${placed.length} of ${markers.length} placed`}
      >
        {/* The land. Only the `d` is taken from the file, so `fill` has to be
            set here: an SVG path with no fill defaults to black, not to the
            `fill="currentColor"` the source carries. surfaceHover rather than
            surface, which is too close to the background to read. */}
        {path && (
          <path
            d={path}
            fill="currentColor"
            fillRule="evenodd"
            className="text-surfaceHover"
          />
        )}
        {placed.map((p) => (
          <Pip key={p.item.id} placed={p} onSelect={onSelect} />
        ))}
      </svg>

      {/* Anything without a country code it can place. Named rather than
          dropped: a relay missing from the map should say so, not vanish. */}
      {unplaced.length > 0 && (
        <p className="shrink-0 text-xs text-muted text-center text-balance">
          <span className="text-muted/70">Not on the map — no country code: </span>
          {unplaced.map((m, i) => (
            <span key={m.id}>
              {i > 0 && <span className="text-muted/40"> · </span>}
              <span className="font-mono text-fg/70">{m.label}</span>
            </span>
          ))}
        </p>
      )}
    </div>
  );
}
