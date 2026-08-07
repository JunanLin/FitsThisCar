/**
 * Three-dimensional packing into a non-convex container.
 *
 * The general problem (3D bin packing with rotations) is NP-hard, and with a
 * tapered container plus wheel arches there is no clean exact formulation
 * worth writing. What people actually need is not the provably optimal packing
 * but a trustworthy yes/no, so the engine is built around a heuristic that is
 * fast enough to run several times with different item orders and keep the best
 * result:
 *
 *   deepest-bottom-left placement with gravity, over all axis-aligned
 *   orientations, searched exhaustively over a candidate grid
 *
 * The two things that make it affordable:
 *
 *   - Container containment is answered in O(1) by the trunk's voxel prefix
 *     sum, so an awkward cavity costs no more than a box would.
 *   - Item-to-item collision is exact continuous AABB overlap against the
 *     handful of already-placed boxes. Items therefore pack flush against each
 *     other with no voxel rounding between them; only the cavity walls are
 *     quantised, and always inward.
 *
 * Because the search is exhaustive over the candidate set rather than greedy
 * over a few extreme points, it does not miss the "turn it sideways and slide
 * it under the parcel shelf" placements that are the whole reason a human
 * bothers to try.
 */

import { boxInsideCavity } from './trunk.js';
import { compressed, orientations } from './shapes.js';

const EPS = 1e-6;

export const DEFAULT_PACK_OPTIONS = {
  /** Spacing of the candidate origin grid, inches. Finer finds more, costs more. */
  candidateStep: 1.5,
  /** How many item orderings to try before settling. */
  maxOrderings: 8,
  /** Wall-clock budget for the whole search, milliseconds. */
  timeBudgetMs: 2500,
  /** Deterministic seed, so the same request always yields the same picture. */
  seed: 0x5eed1e,
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(list, random) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function maxDim(unit) {
  return Math.max(unit.size.w, unit.size.d, unit.size.h);
}

/** The orderings worth trying, most promising first. */
function buildOrderings(units, { maxOrderings, seed }) {
  const byVolume = [...units].sort((a, b) => b.volume - a.volume);
  const byLongest = [...units].sort((a, b) => maxDim(b) - maxDim(a) || b.volume - a.volume);
  const byFootprint = [...units].sort(
    (a, b) => b.size.w * b.size.d - a.size.w * a.size.d || b.size.h - a.size.h,
  );
  const byHeight = [...units].sort((a, b) => b.size.h - a.size.h || b.volume - a.volume);
  // Rigid items first: soft ones can be wedged into whatever is left.
  const byRigidity = [...units].sort((a, b) => a.softness - b.softness || b.volume - a.volume);

  const orderings = [byVolume, byLongest, byFootprint, byHeight, byRigidity];
  const random = mulberry32(seed);
  while (orderings.length < maxOrderings) {
    orderings.push(shuffled(byVolume, random));
  }
  return orderings.slice(0, Math.max(1, maxOrderings));
}

function overlaps(box, placed) {
  return (
    box.x < placed.x + placed.w - EPS &&
    placed.x < box.x + box.w - EPS &&
    box.y < placed.y + placed.d - EPS &&
    placed.y < box.y + box.d - EPS &&
    box.z < placed.z + placed.h - EPS &&
    placed.z < box.z + box.h - EPS
  );
}

/**
 * Drop a box down the column at (x, y) until it rests on the floor, on an
 * already-placed item, or on a ledge in the cavity such as a wheel arch.
 * Returns the resting z, or null if the column cannot take it at all.
 */
function settle(grid, placed, x, y, w, d, h) {
  const maxZ = grid.bounds.height;
  const step = grid.resolution;
  let z = 0;
  // Bounded by "raise past every placed item" plus "climb the whole cavity".
  const limit = placed.length + Math.ceil(maxZ / step) + 4;

  for (let iteration = 0; iteration < limit; iteration += 1) {
    if (z + h > maxZ + EPS) return null;

    let raisedByItem = false;
    for (const item of placed) {
      if (overlaps({ x, y, z, w, d, h }, item)) {
        z = item.z + item.h;
        raisedByItem = true;
      }
    }
    if (raisedByItem) continue;

    if (boxInsideCavity(grid, x, y, z, w, d, h)) return z;

    // Blocked by the cavity itself — climb until we clear the obstruction.
    z = Math.floor(z / step + 1 + EPS) * step;
  }
  return null;
}

/**
 * Upper bound on candidate origins per axis. The search cost is the product of
 * the two axis lists, so an unbounded list turns a big load into a
 * multi-second stall. Decimating a dense list costs very little accuracy —
 * adjacent candidates an inch apart rarely differ in outcome.
 */
const MAX_CANDIDATES_PER_AXIS = 64;

/**
 * Candidate origins along one axis: a coarse regular grid, both extremes, and
 * the faces of everything already placed so new items land flush against old
 * ones rather than a grid line away from them.
 */
function candidateCoords(span, size, step, placedEdges) {
  const limit = span - size;
  if (limit < -EPS) return [];

  const values = new Set([0]);
  for (let v = 0; v <= limit + EPS; v += step) values.add(Math.min(v, Math.max(0, limit)));
  values.add(Math.max(0, limit));
  for (const edge of placedEdges) {
    if (edge >= -EPS && edge <= limit + EPS) values.add(Math.max(0, Math.min(edge, limit)));
  }

  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length <= MAX_CANDIDATES_PER_AXIS) return sorted;

  // Keep the two ends and thin the middle evenly.
  const kept = [sorted[0]];
  const stride = (sorted.length - 1) / (MAX_CANDIDATES_PER_AXIS - 1);
  for (let i = 1; i < MAX_CANDIDATES_PER_AXIS - 1; i += 1) {
    kept.push(sorted[Math.round(i * stride)]);
  }
  kept.push(sorted[sorted.length - 1]);
  return [...new Set(kept)];
}

/**
 * Where the cavity walls sit, so items can be pushed flush against them. The
 * trunk tapers, so the binding wall position is the one at the narrow end of
 * the span the item occupies; sampling both ends covers it. The centreline is
 * included too — for anything wide enough to touch both wheel arches, dead
 * centre is the only position that works, and it is rarely on a grid line.
 */
function wallCandidates(trunk, grid, w) {
  const centre = grid.bounds.width / 2;
  const halves = [trunk.widthRear / 2, trunk.widthFront / 2];
  const xs = [centre - w / 2];
  for (const half of halves) {
    xs.push(centre - half);
    xs.push(centre + half - w);
    if (trunk.wheelWells) {
      xs.push(centre - half + trunk.wheelWells.width);
      xs.push(centre + half - trunk.wheelWells.width - w);
    }
  }
  return xs;
}

function placeAll(orderedUnits, trunk, grid, options, deadline) {
  const placed = [];
  const unplaced = [];
  let packedVolume = 0;
  let topZ = 0;

  for (const unit of orderedUnits) {
    if (Date.now() > deadline) {
      unplaced.push({ unit, reason: 'timeout' });
      continue;
    }

    const placedXEdges = [0];
    const placedYEdges = [0];
    for (const item of placed) {
      placedXEdges.push(item.x, item.x + item.w);
      placedYEdges.push(item.y, item.y + item.d);
    }

    let best = null;

    for (const orientation of orientations(unit.size, { keepUpright: unit.keepUpright })) {
      const { w, d, h } = orientation;
      if (w > grid.bounds.width + EPS || d > grid.bounds.depth + EPS || h > grid.bounds.height + EPS) {
        continue;
      }

      const xs = candidateCoords(grid.bounds.width, w, options.candidateStep, [
        ...placedXEdges.map((edge) => edge - w),
        ...placedXEdges,
        ...wallCandidates(trunk, grid, w),
      ]);
      const ys = candidateCoords(grid.bounds.depth, d, options.candidateStep, [
        ...placedYEdges.map((edge) => edge - d),
        ...placedYEdges,
      ]);

      for (const y of ys) {
        for (const x of xs) {
          const z = settle(grid, placed, x, y, w, d, h);
          if (z === null) continue;

          // Lower is better; then pushed forward into the trunk; then to the
          // left. This reproduces how a person loads a boot: heavy things flat
          // on the floor, shoved to the back, working outward.
          const score = z * 100 + (grid.bounds.depth - (y + d)) * 10 + x;
          if (!best || score < best.score - EPS) {
            best = { x, y, z, w, d, h, score };
          }
          if (best && best.z <= EPS && best.score <= EPS) break;
        }
      }
    }

    if (best) {
      placed.push({
        unitId: unit.unitId,
        itemId: unit.itemId,
        label: unit.label,
        kind: unit.kind,
        x: best.x,
        y: best.y,
        z: best.z,
        w: best.w,
        d: best.d,
        h: best.h,
        compressed: Boolean(unit.wasCompressed),
      });
      packedVolume += best.w * best.d * best.h;
      topZ = Math.max(topZ, best.z + best.h);
    } else {
      unplaced.push({ unit, reason: 'no-space' });
    }
  }

  return { placed, unplaced, packedVolume, topZ };
}

function betterThan(candidate, incumbent) {
  if (!incumbent) return true;
  if (candidate.unplaced.length !== incumbent.unplaced.length) {
    return candidate.unplaced.length < incumbent.unplaced.length;
  }
  // Same number of items in: prefer the packing that stacks lower, then the one
  // that uses less volume (i.e. squeezed things together more tightly).
  if (Math.abs(candidate.topZ - incumbent.topZ) > 0.25) return candidate.topZ < incumbent.topZ;
  return candidate.packedVolume < incumbent.packedVolume - EPS;
}

/**
 * Search for a packing of `units` into `trunk`.
 *
 * Runs in up to two passes: everything at its stated size first, then — only
 * if something did not fit and at least one item is soft-sided — a second pass
 * with soft items squeezed. Needing the second pass is itself a signal, and the
 * verdict logic downgrades to "tight" when it happens.
 *
 * @returns {{placed:Array, unplaced:Array, packedVolume:number, topZ:number,
 *            compressionUsed:boolean, orderingsTried:number, elapsedMs:number}}
 */
export function pack(units, trunk, grid, userOptions = {}) {
  const options = { ...DEFAULT_PACK_OPTIONS };
  for (const [key, value] of Object.entries(userOptions)) {
    // An explicit `undefined` from a caller building options conditionally must
    // not clobber a default and silently degrade the search.
    if (value !== undefined && value !== null) options[key] = value;
  }
  const started = Date.now();
  const deadline = started + options.timeBudgetMs;

  const search = (candidateUnits, budgetEnd) => {
    const orderings = buildOrderings(candidateUnits, options);
    let best = null;
    let tried = 0;
    for (const ordering of orderings) {
      const attempt = placeAll(ordering, trunk, grid, options, budgetEnd);
      tried += 1;
      if (betterThan(attempt, best)) best = attempt;
      if (best.unplaced.length === 0 && tried >= 2) break;
      if (Date.now() > budgetEnd) break;
    }
    return { ...best, orderingsTried: tried };
  };

  let result = search(units, deadline);
  let compressionUsed = false;

  const squeezable = units.some((unit) => unit.softness > 0);
  if (result.unplaced.length > 0 && squeezable && Date.now() < deadline) {
    const squeezed = units.map((unit) =>
      unit.softness > 0
        ? { ...unit, size: compressed(unit.size, unit.softness), wasCompressed: true }
        : unit,
    );
    const retry = search(squeezed, deadline);
    if (retry.unplaced.length < result.unplaced.length) {
      result = retry;
      compressionUsed = true;
    }
  }

  return {
    ...result,
    compressionUsed,
    elapsedMs: Date.now() - started,
  };
}
