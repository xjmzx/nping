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

// ── fanning out ──────────────────────────────────────────────────────────

/** Radius of the ring markers are fanned onto, in map units. */
const FAN_RADIUS = 13;

export interface Placed<T> {
  item: T;
  at: Point;
  /** The country's own point, before fanning — where the leader line ends. */
  anchor: Point;
}

/** Place items on the map, fanning any that share a country around its
 *  centroid so one never hides another. Two servers in Amsterdam and Rotterdam
 *  are the same point otherwise, and the second would simply not be there. */
export function spread<T>(items: T[], locationOf: (item: T) => string): {
  placed: Placed<T>[];
  unplaced: T[];
} {
  const groups = new Map<string, T[]>();
  const unplaced: T[] = [];
  for (const item of items) {
    const key = locationOf(item).trim().toUpperCase();
    if (!(key in CENTROIDS)) {
      unplaced.push(item);
      continue;
    }
    const g = groups.get(key);
    if (g) g.push(item);
    else groups.set(key, [item]);
  }

  const placed: Placed<T>[] = [];
  for (const [code, group] of groups) {
    const anchor = locate(code)!;
    if (group.length === 1) {
      placed.push({ item: group[0], at: anchor, anchor });
      continue;
    }
    // Start at the top and go clockwise, so the order on screen matches the
    // order in the list rather than looking shuffled.
    for (let i = 0; i < group.length; i++) {
      const angle = (i / group.length) * 2 * Math.PI - Math.PI / 2;
      placed.push({
        item: group[i],
        at: {
          x: anchor.x + FAN_RADIUS * Math.cos(angle),
          y: anchor.y + FAN_RADIUS * Math.sin(angle),
        },
        anchor,
      });
    }
  }
  return { placed, unplaced };
}
