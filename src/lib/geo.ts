// Where a server sits on the world map.
//
// The map is `public/world_map.svg`, carried over from JTX (macos-node/jtx),
// which took it from world-flash — a 2003 Flash 5 movie salvaged as vectors.
// It is one `<path fill="currentColor">` over a 1294.55 × 719.05 viewBox, so
// the webview draws it directly: none of JTX's SVG parsing or Canvas code is
// needed here, and `currentColor` means the land takes nping's theme.
//
// The projection below is a port of JTX's GallProjection.swift. Keep the two
// in step — the constants were fitted together against the same map.

/** The map's viewBox, and the units every position below is in. */
export const MAP_W = 1294.55;
export const MAP_H = 719.05;

// Gall stereographic. The 2003 map recorded no projection; these were fitted
// in Sept 2026 against ten coastal extremes (Cape Agulhas, Cape York, Cape
// Horn, northern Greenland …) to an RMS of about 3 px — roughly 1° of
// longitude. Don't "tidy" them: they describe this map, not the projection.
const RADIUS = 291.862;
const ORIGIN_X = 602.783;
const ORIGIN_Y = 448.051;
/** The map's left edge. It splits in the Bering Strait, so the span is
 *  −167.3° … +192.1° and anything further west wraps round to the east side. */
const WEST_EDGE = -167.3;
const K = 1 + Math.SQRT2 / 2;

export interface Point {
  x: number;
  y: number;
}

/** Latitude/longitude to a position on the map, in map units. */
export function project(latitude: number, longitude: number): Point {
  let lon = longitude;
  while (lon < WEST_EDGE) lon += 360;
  while (lon >= WEST_EDGE + 360) lon -= 360;
  return {
    x: ORIGIN_X + (RADIUS * (lon * Math.PI)) / 180 / Math.SQRT2,
    y: ORIGIN_Y - RADIUS * K * Math.tan((latitude * Math.PI) / 360),
  };
}

// ── country centroids ────────────────────────────────────────────────────
//
// A host's location is a country code typed by hand ("DE"), so a country is
// as precise as this can be: every server in one country lands on one point,
// and `spread()` below fans them apart.
//
// Deliberately not exhaustive. A code that isn't here is reported as unplaced
// and listed beside the map, which is honest — a guessed centroid would put a
// server confidently in the wrong place and nothing would ever say so.
const CENTROIDS: Record<string, [number, number]> = {
  AE: [24.0, 54.0], AR: [-35.4, -65.2], AT: [47.6, 14.1], AU: [-25.3, 133.8],
  BE: [50.6, 4.6], BG: [42.7, 25.5], BR: [-10.8, -52.9], CA: [56.1, -106.3],
  CH: [46.8, 8.2], CL: [-35.7, -71.1], CN: [35.9, 104.2], CO: [4.1, -72.9],
  CY: [35.1, 33.4], CZ: [49.8, 15.5], DE: [51.2, 10.4], DK: [56.0, 10.0],
  EE: [58.6, 25.0], EG: [26.8, 30.8], ES: [40.0, -3.7], FI: [64.0, 26.0],
  FR: [46.6, 2.5], GB: [54.0, -2.0], GR: [39.0, 22.0], HK: [22.3, 114.2],
  HR: [45.1, 15.2], HU: [47.2, 19.4], ID: [-2.5, 118.0], IE: [53.2, -8.0],
  IL: [31.4, 35.0], IN: [22.0, 79.0], IS: [64.9, -19.0], IT: [42.8, 12.6],
  JP: [36.2, 138.3], KE: [0.2, 37.9], KR: [36.5, 127.8], LT: [55.2, 23.9],
  LU: [49.8, 6.1], LV: [56.9, 24.9], MD: [47.2, 28.5], MT: [35.9, 14.4],
  MX: [23.6, -102.5], MY: [4.2, 102.0], NG: [9.1, 8.7], NL: [52.1, 5.3],
  NO: [61.0, 9.0], NZ: [-41.5, 172.8], PE: [-9.2, -75.0], PH: [12.9, 121.8],
  PL: [51.9, 19.1], PT: [39.4, -8.2], RO: [45.9, 24.9], RS: [44.2, 20.8],
  RU: [61.5, 105.3], SA: [24.0, 45.0], SE: [62.2, 15.0], SG: [1.35, 103.82],
  SI: [46.1, 14.8], SK: [48.7, 19.5], TH: [15.1, 101.0], TR: [39.0, 35.2],
  TW: [23.7, 121.0], UA: [48.4, 31.2], US: [39.8, -98.6], VN: [16.0, 106.3],
  ZA: [-29.0, 24.7],
};

/** Codes this map can place, for the editor's help text. */
export const PLACEABLE = Object.keys(CENTROIDS).sort();

/** A typed location ("de", " NL ") to a map position, or null if it isn't a
 *  country code this map knows. */
export function locate(location: string): Point | null {
  const c = CENTROIDS[location.trim().toUpperCase()];
  return c ? project(c[0], c[1]) : null;
}

export function isPlaceable(location: string): boolean {
  return location.trim().toUpperCase() in CENTROIDS;
}

/** Two-letter strings that look like a country code and aren't, with what
 *  was probably meant. ISO 3166 is full of these — the code is the country's
 *  name in its own language as often as in English, and "the first two
 *  letters" is wrong more often than it's right.
 *
 *  Only mistakes whose intent is clear enough to name. Where two countries
 *  are equally likely, both are offered rather than one guessed at. */
const NEAR_MISSES: Record<string, string> = {
  EN: "GB",
  UK: "GB",
  SW: "SE for Sweden, CH for Switzerland",
  SZ: "CH for Switzerland (SZ is Eswatini)",
  SP: "ES",
  PO: "PL for Poland, PT for Portugal",
  GE: "DE for Germany (GE is Georgia)",
  NE: "NL for the Netherlands (NE is Niger)",
  DN: "DK",
  IR: "IE for Ireland (IR is Iran)",
  JA: "JP",
  CS: "CZ",
  AS: "AT for Austria, AU for Australia (AS is American Samoa)",
};

/** What to suggest for a code this map can't place, or null when there's no
 *  sensible guess. A code that is real but simply isn't in `CENTROIDS` gets
 *  no suggestion — there is nothing wrong with it to correct. */
export function suggestCode(location: string): string | null {
  return NEAR_MISSES[location.trim().toUpperCase()] ?? null;
}

/** "SW isn't a country code this map places — try SE for Sweden, …" */
export function placementProblem(location: string): string | null {
  const code = location.trim().toUpperCase();
  if (code === "" || isPlaceable(code)) return null;
  const hint = suggestCode(code);
  return `${code} isn't a country code this map places${hint ? ` — try ${hint}` : ""}`;
}

// ── grouping ─────────────────────────────────────────────────────────────

export interface Group<T> {
  /** Country code, upper case. */
  code: string;
  /** The country's point — where the pip belongs. */
  anchor: Point;
  items: T[];
}

/** Group items by the country they're in, keeping the order they came in.
 *  Anything with no code this map places comes back as `unplaced`, to be
 *  named rather than silently dropped. */
export function groupByLocation<T>(
  items: T[],
  locationOf: (item: T) => string,
): { groups: Group<T>[]; unplaced: T[] } {
  const byCode = new Map<string, T[]>();
  const unplaced: T[] = [];
  for (const item of items) {
    const code = locationOf(item).trim().toUpperCase();
    if (!isPlaceable(code)) {
      unplaced.push(item);
      continue;
    }
    const g = byCode.get(code);
    if (g) g.push(item);
    else byCode.set(code, [item]);
  }
  const groups: Group<T>[] = [];
  for (const [code, list] of byCode) groups.push({ code, anchor: locate(code)!, items: list });
  return { groups, unplaced };
}

/** Where the i-th of n pips sits relative to its country's point, on a ring
 *  of `radius`. Starts at the top and goes clockwise, so the order on screen
 *  follows the order in the list. */
export function fanOffset(i: number, n: number, radius: number): Point {
  if (n === 1) return { x: 0, y: 0 };
  const angle = (i / n) * 2 * Math.PI - Math.PI / 2;
  return { x: radius * Math.cos(angle), y: radius * Math.sin(angle) };
}

// ── the map's own settings ───────────────────────────────────────────────

/** Where this computer is, for the latency arcs. A country code you type
 *  once; it describes the machine nping runs on, so both sections share it
 *  and neither owns it.
 *
 *  It is typed rather than looked up on purpose. Every IP-geolocation
 *  service works by being sent an address, and `hosts.ts` promises your
 *  notes are "never probed or sent anywhere" — a lookup to place you on a
 *  map would break that for the sake of saving two keystrokes. */
export const HOME_STORAGE_KEY = "nping.home";

/** Whether the arcs are drawn. Separate from the code so switching them off
 *  doesn't throw away where you are. */
export const ARCS_STORAGE_KEY = "nping.mapArcs";

export function loadHome(): string {
  try {
    return (localStorage.getItem(HOME_STORAGE_KEY) ?? "").trim().toUpperCase();
  } catch {
    return "";
  }
}

export function saveHome(code: string): void {
  const c = code.trim().toUpperCase();
  try {
    if (c) localStorage.setItem(HOME_STORAGE_KEY, c);
    else localStorage.removeItem(HOME_STORAGE_KEY);
  } catch {
    /* no stored home just means the field starts empty next time */
  }
}

export function loadArcs(): boolean {
  try {
    return localStorage.getItem(ARCS_STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

export function saveArcs(on: boolean): void {
  try {
    localStorage.setItem(ARCS_STORAGE_KEY, on ? "on" : "off");
  } catch {
    /* a lost toggle is no loss */
  }
}

// ── arcs ─────────────────────────────────────────────────────────────────

/** The control point of a quadratic curve from `a` to `b`, bowed out by
 *  `bow` of the straight-line distance between them.
 *
 *  It always bows towards the top of the map, whichever way round the pair
 *  is given, so the curve depends on the two points and not on the order
 *  they arrived in.
 *
 *  An arc is a *connection*, not a route: it says these two machines talk to
 *  each other and how long the round trip takes. It is drawn on the flat map
 *  between the two country points, so where the real path goes — and which
 *  way round the world it goes, since this map splits at the Bering Strait —
 *  is not something it claims to know. */
export function arcControl(a: Point, b: Point, bow: number): Point {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return { x: a.x, y: a.y };
  // (dy, -dx) is perpendicular and already `len` long. Its y component is
  // -dx, so flipping it when the pair runs east-to-west is what keeps every
  // arc bowing up the map. A due north-south pair has no "up" to bow to and
  // bows east, which is at least the same every time.
  const sign = dx >= 0 ? 1 : -1;
  return {
    x: a.x + dx / 2 + dy * bow * sign,
    y: a.y + dy / 2 - dx * bow * sign,
  };
}
