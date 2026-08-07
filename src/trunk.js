/**
 * Trunk geometry.
 *
 * A trunk is not a box. It is a tapered cavity with wheel arches poking into
 * both sides, a lid that slopes down toward the back, and — critically — an
 * opening that is smaller than the space behind it. Modelling it as a box is
 * what makes naive "will it fit" calculators wrong: they will happily tell you
 * a 50" flat-pack fits in a Camry because 50 < 42 x 46 diagonal, when in
 * reality it jams on the wheel wells.
 *
 * So the cavity is described parametrically and then rasterised into a voxel
 * occupancy grid. Voxelising costs us a little accuracy but buys the ability to
 * ask "is this box entirely inside the cavity?" in constant time via a 3D
 * prefix sum, which is what makes an exhaustive packing search affordable.
 *
 * Rounding is deliberately one-directional: a voxel counts as usable only if
 * the *whole* voxel is inside the cavity, and an item's footprint is expanded
 * outward to voxel boundaries before testing. The engine therefore
 * under-reports capacity slightly and will never claim something fits when it
 * does not, which is the error direction that matters when you are standing in
 * a parking garage with a flight to catch.
 */

import { CU_IN_PER_CU_FT } from './units.js';

export const DEFAULT_RESOLUTION = 0.5; // inches per voxel edge

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * Fill in defaults and sanity-check a trunk description.
 *
 * @param {object} spec
 * @param {number} spec.depth        front-to-back extent of the cargo floor
 * @param {number} spec.widthRear    interior width at the opening
 * @param {number} spec.widthFront   interior width at the far end
 * @param {number} spec.heightRear   floor-to-ceiling at the opening
 * @param {number} spec.heightFront  floor-to-ceiling at the far end
 * @param {object} [spec.wheelWells] {width, height, yStart, yEnd}, both sides
 * @param {object} [spec.opening]    {width, height} of the aperture
 * @param {boolean} [spec.openTop]   true for pickup beds (no ceiling)
 */
export function normaliseTrunk(spec) {
  const required = ['depth', 'widthRear', 'widthFront', 'heightRear', 'heightFront'];
  for (const key of required) {
    const value = Number(spec?.[key]);
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(`Trunk "${key}" must be a positive number of inches (got ${JSON.stringify(spec?.[key])})`);
    }
  }

  const depth = Number(spec.depth);
  const widthRear = Number(spec.widthRear);
  const widthFront = Number(spec.widthFront);
  const heightRear = Number(spec.heightRear);
  const heightFront = Number(spec.heightFront);
  const openTop = Boolean(spec.openTop);

  let wheelWells = null;
  if (spec.wheelWells && Number(spec.wheelWells.width) > 0 && Number(spec.wheelWells.height) > 0) {
    const yStart = Math.max(0, Number(spec.wheelWells.yStart) || 0);
    const yEnd = Math.min(depth, Number(spec.wheelWells.yEnd) || depth);
    if (yEnd > yStart) {
      wheelWells = {
        width: Number(spec.wheelWells.width),
        height: Number(spec.wheelWells.height),
        yStart,
        yEnd,
      };
    }
  }

  // Without an explicit aperture, assume the opening is the rear cross-section
  // shrunk a little for the surrounding bodywork.
  const opening = {
    width: Number(spec.opening?.width) > 0 ? Number(spec.opening.width) : widthRear * 0.9,
    height: Number(spec.opening?.height) > 0 ? Number(spec.opening.height) : heightRear * 0.92,
  };

  return {
    depth,
    widthRear,
    widthFront,
    heightRear,
    heightFront,
    wheelWells,
    opening,
    openTop,
    liftoverHeight: Number(spec.liftoverHeight) || null,
    notes: spec.notes || null,
  };
}

/** Bounding box of the cavity, which is also the voxel grid extent. */
export function trunkBounds(trunk) {
  return {
    width: Math.max(trunk.widthRear, trunk.widthFront),
    depth: trunk.depth,
    height: Math.max(trunk.heightRear, trunk.heightFront),
  };
}

function halfWidthAt(trunk, y) {
  const t = trunk.depth === 0 ? 0 : Math.min(1, Math.max(0, y / trunk.depth));
  return lerp(trunk.widthRear, trunk.widthFront, t) / 2;
}

function ceilingAt(trunk, y) {
  const t = trunk.depth === 0 ? 0 : Math.min(1, Math.max(0, y / trunk.depth));
  return lerp(trunk.heightRear, trunk.heightFront, t);
}

/**
 * Continuous membership test for a single point. Used by the rasteriser and by
 * the tests; the packer goes through the prefix sum instead.
 */
export function containsPoint(trunk, x, y, z) {
  const bounds = trunkBounds(trunk);
  if (y < 0 || y > trunk.depth || z < 0) return false;
  if (!trunk.openTop && z > ceilingAt(trunk, y)) return false;

  const centreX = bounds.width / 2;
  const half = halfWidthAt(trunk, y);
  if (Math.abs(x - centreX) > half) return false;

  const wells = trunk.wheelWells;
  if (wells && y >= wells.yStart && y <= wells.yEnd && z <= wells.height) {
    const fromLeftWall = x - (centreX - half);
    const fromRightWall = centreX + half - x;
    if (fromLeftWall < wells.width || fromRightWall < wells.width) return false;
  }
  return true;
}

/**
 * Rasterise the cavity and build the prefix sum used for O(1) containment
 * queries.
 *
 * `blocked` marks voxels that are NOT fully inside the cavity. `prefix` is an
 * inclusive-exclusive 3D summed-area table over `blocked`, so a box of voxels
 * is entirely inside the cavity exactly when its prefix-sum total is zero.
 */
export function buildVoxelGrid(trunk, resolution = DEFAULT_RESOLUTION) {
  const bounds = trunkBounds(trunk);
  const nx = Math.max(1, Math.ceil(bounds.width / resolution));
  const ny = Math.max(1, Math.ceil(bounds.depth / resolution));
  const nz = Math.max(1, Math.ceil(bounds.height / resolution));

  const blocked = new Uint8Array(nx * ny * nz);
  let freeVoxels = 0;

  // A voxel counts as free only if all eight of its corners are inside. The
  // cavity is built from planes and a linear taper, so corner-testing is exact
  // for everything except the taper's diagonal, where it errs inward.
  for (let k = 0; k < nz; k += 1) {
    const z0 = k * resolution;
    const z1 = z0 + resolution;
    for (let j = 0; j < ny; j += 1) {
      const y0 = j * resolution;
      const y1 = y0 + resolution;
      for (let i = 0; i < nx; i += 1) {
        const x0 = i * resolution;
        const x1 = x0 + resolution;
        const inside =
          containsPoint(trunk, x0, y0, z1) &&
          containsPoint(trunk, x1, y0, z1) &&
          containsPoint(trunk, x0, y1, z1) &&
          containsPoint(trunk, x1, y1, z1) &&
          containsPoint(trunk, x0, y0, z0) &&
          containsPoint(trunk, x1, y0, z0) &&
          containsPoint(trunk, x0, y1, z0) &&
          containsPoint(trunk, x1, y1, z0);
        if (inside) {
          freeVoxels += 1;
        } else {
          blocked[(k * ny + j) * nx + i] = 1;
        }
      }
    }
  }

  const px = nx + 1;
  const py = ny + 1;
  const pz = nz + 1;
  const prefix = new Int32Array(px * py * pz);
  const at = (i, j, k) => prefix[(k * py + j) * px + i];

  for (let k = 1; k <= nz; k += 1) {
    for (let j = 1; j <= ny; j += 1) {
      for (let i = 1; i <= nx; i += 1) {
        const value =
          blocked[((k - 1) * ny + (j - 1)) * nx + (i - 1)] +
          at(i - 1, j, k) + at(i, j - 1, k) + at(i, j, k - 1) -
          at(i - 1, j - 1, k) - at(i - 1, j, k - 1) - at(i, j - 1, k - 1) +
          at(i - 1, j - 1, k - 1);
        prefix[(k * py + j) * px + i] = value;
      }
    }
  }

  const voxelVolume = resolution ** 3;
  return {
    resolution,
    nx,
    ny,
    nz,
    prefix,
    bounds,
    freeVoxels,
    usableVolume: freeVoxels * voxelVolume,
  };
}

/**
 * Is the axis-aligned box [x, x+w] x [y, y+d] x [z, z+h] entirely inside the
 * cavity? The box is expanded outward to voxel boundaries first, so the answer
 * is conservative.
 */
export function boxInsideCavity(grid, x, y, z, w, d, h) {
  const { resolution, nx, ny, nz, prefix } = grid;
  const i0 = Math.floor(x / resolution + 1e-9);
  const j0 = Math.floor(y / resolution + 1e-9);
  const k0 = Math.floor(z / resolution + 1e-9);
  const i1 = Math.ceil((x + w) / resolution - 1e-9);
  const j1 = Math.ceil((y + d) / resolution - 1e-9);
  const k1 = Math.ceil((z + h) / resolution - 1e-9);

  if (i0 < 0 || j0 < 0 || k0 < 0 || i1 > nx || j1 > ny || k1 > nz) return false;
  if (i1 <= i0 || j1 <= j0 || k1 <= k0) return false;

  const px = nx + 1;
  const py = ny + 1;
  const at = (i, j, k) => prefix[(k * py + j) * px + i];

  const blockedCount =
    at(i1, j1, k1) - at(i0, j1, k1) - at(i1, j0, k1) - at(i1, j1, k0) +
    at(i0, j0, k1) + at(i0, j1, k0) + at(i1, j0, k0) -
    at(i0, j0, k0);

  return blockedCount === 0;
}

/**
 * Can this box be manoeuvred through the trunk aperture at all? We check
 * whether any face of the box fits inside the opening rectangle. This is a
 * necessary condition rather than a sufficient one — real loading also has to
 * clear the bumper and the lid hinges — but it catches the case that trips up
 * volume-only calculators, where the item is smaller than the cavity yet
 * cannot be got into it.
 */
export function fitsThroughOpening(trunk, size) {
  const { width, height } = trunk.opening;
  const dims = [size.w, size.d, size.h];
  const faces = [
    [dims[0], dims[1]],
    [dims[0], dims[2]],
    [dims[1], dims[2]],
  ];
  return faces.some(([a, b]) => (a <= width && b <= height) || (b <= width && a <= height));
}

export function describeTrunk(trunk, grid) {
  return {
    depth: trunk.depth,
    widthRear: trunk.widthRear,
    widthFront: trunk.widthFront,
    heightRear: trunk.heightRear,
    heightFront: trunk.heightFront,
    wheelWells: trunk.wheelWells,
    opening: trunk.opening,
    openTop: trunk.openTop,
    liftoverHeight: trunk.liftoverHeight,
    bounds: grid.bounds,
    usableVolumeCuIn: grid.usableVolume,
    usableVolumeCuFt: grid.usableVolume / CU_IN_PER_CU_FT,
    notes: trunk.notes,
  };
}

// Rasterising a large SUV takes a few million point tests, which is fast but
// not free, and the same handful of vehicles get requested over and over.
const gridCache = new Map();
const GRID_CACHE_LIMIT = 32;

export function getVoxelGrid(trunk, resolution = DEFAULT_RESOLUTION) {
  const key = JSON.stringify([trunk, resolution]);
  const cached = gridCache.get(key);
  if (cached) return cached;

  const grid = buildVoxelGrid(trunk, resolution);
  if (gridCache.size >= GRID_CACHE_LIMIT) {
    gridCache.delete(gridCache.keys().next().value);
  }
  gridCache.set(key, grid);
  return grid;
}
