/**
 * Item shapes.
 *
 * The packer only ever reasons about axis-aligned boxes, so every shape has to
 * reduce to one. That is exact for boxes and suitcases, and deliberately
 * conservative for cylinders and spheres: a duffel laid on its side is modelled
 * by the prism that encloses it, which slightly under-reports how much you can
 * really cram in. The alternative — true curved-surface collision — buys a
 * couple of percent of accuracy in exchange for an algorithm nobody can debug,
 * and the input dimensions are only good to an inch anyway.
 *
 * Axes, consistently, everywhere in this project:
 *   x = across the car, left to right
 *   y = into the trunk, 0 at the rear opening
 *   z = up from the cargo floor
 */

import { parseLength } from './units.js';
import { suitcaseClass, suitcaseDimensions } from './luggage.js';

/**
 * How much a shape can be squeezed when the trunk is nearly full, as a
 * fraction knocked off each dimension. Hard shells do not squeeze at all; a
 * half-empty duffel squeezes a lot. Compression is only ever applied as a
 * second attempt, and using it downgrades the verdict to "tight".
 */
const SOFTNESS = {
  hard: 0,
  semi: 0.04,
  soft: 0.1,
  verySoft: 0.16,
};

export const SHAPE_KINDS = ['suitcase', 'box', 'duffel', 'cylinder', 'sphere'];

/** Ready-made items for things people actually put in trunks. */
export const ITEM_PRESETS = [
  { key: 'golf-bag', label: 'Golf travel bag', kind: 'box', w: 14, d: 14, h: 50, shell: 'soft' },
  { key: 'stroller-compact', label: 'Compact stroller (folded)', kind: 'box', w: 18, d: 12, h: 30, shell: 'hard' },
  { key: 'stroller-full', label: 'Full-size stroller (folded)', kind: 'box', w: 23, d: 17, h: 34, shell: 'hard' },
  { key: 'car-seat', label: 'Infant car seat', kind: 'box', w: 18, d: 27, h: 24, shell: 'hard' },
  { key: 'cooler-50qt', label: 'Cooler, 50 qt', kind: 'box', w: 25, d: 15, h: 15, shell: 'hard' },
  { key: 'backpack', label: 'Hiking backpack, 65 L', kind: 'duffel', w: 14, d: 11, h: 30, shell: 'verySoft' },
  { key: 'duffel-large', label: 'Large duffel', kind: 'duffel', w: 30, d: 15, h: 15, shell: 'soft' },
  { key: 'grocery-bin', label: 'Grocery crate', kind: 'box', w: 21, d: 15, h: 12, shell: 'hard' },
  { key: 'pet-crate', label: 'Medium pet crate', kind: 'box', w: 21, d: 30, h: 23, shell: 'hard' },
  { key: 'tv-55', label: '55" TV in its box', kind: 'box', w: 52, d: 7, h: 32, shell: 'hard' },
];

function requireLength(value, units, field, label) {
  const inches = parseLength(value, units);
  if (inches === null || inches <= 0) {
    throw new Error(`${label}: "${field}" must be a positive length (got ${JSON.stringify(value)})`);
  }
  return inches;
}

function softnessFor(shell, kind) {
  if (shell && SOFTNESS[shell] !== undefined) return SOFTNESS[shell];
  if (kind === 'duffel') return SOFTNESS.soft;
  if (kind === 'suitcase') return SOFTNESS.semi;
  return SOFTNESS.hard;
}

/**
 * Turn one entry from the request into a normalised item description.
 *
 * A suitcase may be given either as a nominal size (the common case — "28")
 * or as explicit w/d/h, which wins if present.
 */
export function normaliseItem(raw, { units = 'in', index = 0 } = {}) {
  const kind = String(raw.kind || 'suitcase').toLowerCase();
  if (!SHAPE_KINDS.includes(kind)) {
    throw new Error(`Unknown shape "${raw.kind}". Expected one of: ${SHAPE_KINDS.join(', ')}`);
  }

  const id = raw.id || `item-${index + 1}`;
  const quantity = Math.max(1, Math.min(40, Math.floor(Number(raw.quantity) || 1)));
  const keepUpright = Boolean(raw.keepUpright);
  const label = raw.label ? String(raw.label) : null;

  let size;
  let derivedLabel;

  if (kind === 'suitcase' && raw.size !== undefined && raw.size !== null && raw.size !== '') {
    const nominal = Number(raw.size);
    if (!Number.isFinite(nominal) || nominal <= 0) {
      throw new Error(`Suitcase size must be a positive number of inches (got ${JSON.stringify(raw.size)})`);
    }
    const includeWheels = raw.includeWheels === undefined ? true : Boolean(raw.includeWheels);
    const dims = suitcaseDimensions(nominal, { includeWheels });
    size = { w: dims.width, d: dims.depth, h: dims.height };
    derivedLabel = `${nominal}" ${suitcaseClass(nominal)}`;
  } else if (kind === 'cylinder') {
    const diameter = requireLength(raw.diameter ?? raw.w, units, 'diameter', label || id);
    const length = requireLength(raw.length ?? raw.h, units, 'length', label || id);
    size = { w: diameter, d: diameter, h: length };
    derivedLabel = 'cylinder';
  } else if (kind === 'sphere') {
    const diameter = requireLength(raw.diameter ?? raw.w, units, 'diameter', label || id);
    size = { w: diameter, d: diameter, h: diameter };
    derivedLabel = 'sphere';
  } else {
    size = {
      w: requireLength(raw.w ?? raw.width, units, 'w', label || id),
      d: requireLength(raw.d ?? raw.depth, units, 'd', label || id),
      h: requireLength(raw.h ?? raw.height, units, 'h', label || id),
    };
    derivedLabel = kind;
  }

  for (const axis of ['w', 'd', 'h']) {
    if (size[axis] > 200) {
      throw new Error(`${label || id}: ${axis} of ${size[axis].toFixed(1)}" is out of range`);
    }
  }

  return {
    id,
    label: label || derivedLabel,
    kind,
    quantity,
    keepUpright,
    softness: softnessFor(raw.shell, kind),
    size,
    volume: size.w * size.d * size.h,
  };
}

export function normaliseItems(rawItems, { units = 'in' } = {}) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new Error('Add at least one item to pack.');
  }
  if (rawItems.length > 40) {
    throw new Error('Too many item rows (limit 40).');
  }
  return rawItems.map((raw, index) => normaliseItem(raw, { units, index }));
}

/**
 * The distinct axis-aligned orientations of a box, as [w, d, h] triples.
 * Duplicates are dropped, so a cylinder's square cross-section yields three
 * orientations rather than six and a cube yields one.
 */
export function orientations({ w, d, h }, { keepUpright = false } = {}) {
  const permutations = keepUpright
    ? [
        [w, d, h],
        [d, w, h],
      ]
    : [
        [w, d, h],
        [d, w, h],
        [w, h, d],
        [h, w, d],
        [d, h, w],
        [h, d, w],
      ];

  const seen = new Set();
  const unique = [];
  for (const [pw, pd, ph] of permutations) {
    const key = `${pw.toFixed(3)}|${pd.toFixed(3)}|${ph.toFixed(3)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({ w: pw, d: pd, h: ph });
  }
  return unique;
}

/** Apply the shape's squeeze factor uniformly. */
export function compressed(size, softness) {
  if (!softness) return { ...size };
  const factor = 1 - softness;
  return { w: size.w * factor, d: size.d * factor, h: size.h * factor };
}

/**
 * Expand quantities into individual units, since the packer places one box at
 * a time. Each unit keeps a back-reference to the row it came from.
 */
export function expandUnits(items) {
  const units = [];
  for (const item of items) {
    for (let n = 0; n < item.quantity; n += 1) {
      units.push({
        unitId: item.quantity > 1 ? `${item.id}#${n + 1}` : item.id,
        itemId: item.id,
        label: item.quantity > 1 ? `${item.label} (${n + 1}/${item.quantity})` : item.label,
        kind: item.kind,
        keepUpright: item.keepUpright,
        softness: item.softness,
        size: { ...item.size },
        volume: item.volume,
      });
    }
  }
  return units;
}
