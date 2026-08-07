/**
 * Suitcase size catalogue.
 *
 * The dominant use case is a user who knows their bag as "a 20 inch" or "a 28
 * inch" and nothing else. In the luggage trade that number is the nominal
 * height of the *body* of the case; the height you actually have to fit in a
 * trunk includes the spinner wheels and the retracted handle housing, which add
 * roughly another 1.5". Width and depth are not quoted at all, so we carry a
 * table of representative real-world dimensions and interpolate between them.
 *
 * All values are inches, ordered [height, width, depth]:
 *   height - the quoted dimension, standing upright on its wheels
 *   width  - side to side across the front face
 *   depth  - front to back, i.e. the thin dimension
 *
 * These are typical, not universal. Hard-shell spinners in particular run
 * wider and deeper than soft-sided uprights of the same nominal size, so the
 * catalogue leans slightly generous: it is better to predict "tight" for a bag
 * that turns out to slide in than the reverse.
 */

const CATALOG = [
  { nominal: 16, body: [16, 12.0, 7.5], overall: [17.5, 12.5, 8.0] },
  { nominal: 18, body: [18, 13.0, 8.0], overall: [19.5, 13.5, 8.5] },
  { nominal: 20, body: [20, 14.0, 8.5], overall: [21.5, 14.5, 9.0] },
  { nominal: 21, body: [21, 14.5, 9.0], overall: [22.5, 15.0, 9.5] },
  { nominal: 22, body: [22, 14.5, 9.0], overall: [23.5, 15.0, 9.5] },
  { nominal: 24, body: [24, 16.5, 10.5], overall: [25.5, 17.0, 11.0] },
  { nominal: 26, body: [26, 17.5, 11.0], overall: [27.5, 18.0, 11.5] },
  { nominal: 28, body: [28, 19.0, 12.0], overall: [29.5, 19.5, 12.5] },
  { nominal: 30, body: [30, 20.0, 12.5], overall: [31.5, 20.5, 13.0] },
  { nominal: 32, body: [32, 21.0, 13.0], overall: [33.5, 21.5, 13.5] },
];

export const CATALOG_SIZES = CATALOG.map((entry) => entry.nominal);
export const MIN_SIZE = CATALOG[0].nominal;
export const MAX_SIZE = CATALOG[CATALOG.length - 1].nominal;

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function interpolateTriple(lower, upper, t) {
  return [0, 1, 2].map((i) => Math.round(lerp(lower[i], upper[i], t) * 100) / 100);
}

/**
 * Dimensions for an arbitrary nominal size, interpolating between catalogue
 * entries and extrapolating along the slope of the end segment for sizes the
 * table does not cover.
 *
 * @param {number} nominalSize   the number on the bag, in inches
 * @param {object} [options]
 * @param {boolean} [options.includeWheels=true]  add wheels + handle housing
 * @returns {{height:number,width:number,depth:number}} inches
 */
export function suitcaseDimensions(nominalSize, { includeWheels = true } = {}) {
  const size = Number(nominalSize);
  if (!Number.isFinite(size) || size <= 0) {
    throw new Error(`Invalid suitcase size: ${nominalSize}`);
  }
  const key = includeWheels ? 'overall' : 'body';

  let lower = CATALOG[0];
  let upper = CATALOG[1];
  for (let i = 0; i < CATALOG.length - 1; i += 1) {
    if (size >= CATALOG[i].nominal) {
      lower = CATALOG[i];
      upper = CATALOG[i + 1];
    }
  }
  // Beyond the top of the table, extrapolate off the final segment.
  if (size > MAX_SIZE) {
    lower = CATALOG[CATALOG.length - 2];
    upper = CATALOG[CATALOG.length - 1];
  }

  const span = upper.nominal - lower.nominal;
  const t = span === 0 ? 0 : (size - lower.nominal) / span;
  const [height, width, depth] = interpolateTriple(lower[key], upper[key], t);
  return {
    height: Math.max(height, 4),
    width: Math.max(width, 4),
    depth: Math.max(depth, 3),
  };
}

/** Nearest catalogue size, used to label free-form entries in the UI. */
export function nearestCatalogSize(nominalSize) {
  return CATALOG_SIZES.reduce((best, size) =>
    Math.abs(size - nominalSize) < Math.abs(best - nominalSize) ? size : best,
  );
}

/** Human-friendly class name for a nominal size. */
export function suitcaseClass(nominalSize) {
  if (nominalSize <= 19) return 'underseat / international carry-on';
  if (nominalSize <= 23) return 'carry-on';
  if (nominalSize <= 26) return 'medium checked';
  if (nominalSize <= 29) return 'large checked';
  return 'extra-large checked';
}

export const LUGGAGE_PRESETS = CATALOG.map((entry) => ({
  nominal: entry.nominal,
  label: `${entry.nominal}" — ${suitcaseClass(entry.nominal)}`,
  overall: { height: entry.overall[0], width: entry.overall[1], depth: entry.overall[2] },
}));
