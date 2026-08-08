/**
 * Orchestration: request in, verdict + packing out.
 *
 * The interesting decision here is how "tight" is defined. Volume ratio alone
 * is a poor proxy — a boot can be 45% full and completely unable to take one
 * more bag, or 75% full of neatly interlocking cases with room to spare. So the
 * primary test is a margin re-pack: after finding a packing at the stated
 * sizes, we try again with every item grown by an inch in each direction. If
 * the packing survives that, the fit is real and robust to the fact that the
 * user eyeballed their suitcase dimensions and our trunk model is derived from
 * a published volume figure. If it only works at exactly the stated sizes, it
 * is "tight" — which is the honest answer, because the inputs are not accurate
 * to better than an inch anyway.
 */

import { CU_IN_PER_CU_FT } from './units.js';
import { suitcaseDimensions } from './luggage.js';
import { expandUnits, normaliseItems, orientations } from './shapes.js';
import {
  DEFAULT_RESOLUTION,
  describeTrunk,
  fitsThroughOpening,
  getVoxelGrid,
  normaliseTrunk,
} from './trunk.js';
import { pack } from './packer.js';
import {
  findVehicle,
  findVehicleById,
  trunkForVehicle,
  trunkFromCargoVolume,
} from './vehicles.js';

/**
 * Ceiling on individual items to pack. The search is superlinear in the item
 * count, so an unbounded list is a way to hang the server rather than a way to
 * get an answer; nobody is loading sixty distinct bags into one boot anyway.
 */
export const MAX_UNITS = 60;

/** Slack added to every dimension for the robustness re-pack, in inches. */
export const MARGIN_INCHES = 1.0;

/** Volume fill above which we call it tight even if the margin re-pack passes. */
export const TIGHT_UTILISATION = 0.72;

/** Stack height (as a fraction of cavity height) above which we call it tight. */
export const TIGHT_STACK_RATIO = 0.93;

export const VERDICTS = {
  FITS: 'fits',
  TIGHT: 'tight',
  NO_FIT: 'no_fit',
};

/**
 * Resolve the `vehicle` block of a request into concrete trunk geometry.
 * Accepts an id, a make/model/year triple, a body style plus cargo volume, or
 * fully manual dimensions.
 */
export function resolveTrunk(request) {
  const warnings = [];
  const spec = request?.vehicle ?? {};

  if (spec.trunk || spec.custom) {
    const raw = spec.trunk || spec.custom;
    return {
      trunk: normaliseTrunk(raw),
      source: 'manual',
      vehicle: null,
      label: raw.label || 'Custom dimensions',
      warnings,
    };
  }

  if (spec.bodyStyle && spec.cargoCuFt && !spec.id && !spec.make) {
    const { trunk, source } = trunkFromCargoVolume(spec.bodyStyle, spec.cargoCuFt);
    return {
      trunk,
      source,
      vehicle: null,
      label: `${spec.cargoCuFt} cu ft ${spec.bodyStyle}`,
      warnings,
    };
  }

  const vehicle = spec.id ? findVehicleById(spec.id) : findVehicle(spec);
  if (!vehicle) {
    throw new Error(
      'No matching vehicle. Pick one from the list, or enter the trunk dimensions manually.',
    );
  }

  const year = Number(spec.year);
  if (
    Number.isFinite(year) &&
    (year < vehicle.yearFrom || (vehicle.yearTo !== null && year > vehicle.yearTo))
  ) {
    const range = vehicle.yearTo === null ? `${vehicle.yearFrom}+` : `${vehicle.yearFrom}–${vehicle.yearTo}`;
    warnings.push(
      `${year} is outside the ${range} generation we have data for; using the nearest generation instead.`,
    );
  }

  const { trunk, source } = trunkForVehicle(vehicle);
  return {
    trunk,
    source,
    vehicle: {
      id: vehicle.id,
      make: vehicle.make,
      model: vehicle.model,
      yearFrom: vehicle.yearFrom,
      yearTo: vehicle.yearTo,
      bodyStyle: vehicle.bodyStyle,
      cargoCuFt: vehicle.cargoCuFt,
      cargoLitres: vehicle.cargoLitres,
      cargoBasis: vehicle.cargoBasis,
      volumeStandard: vehicle.volumeStandard,
    },
    label: `${vehicle.make} ${vehicle.model}`,
    warnings,
  };
}

function inflate(unit, margin) {
  return {
    ...unit,
    size: {
      w: unit.size.w + margin,
      d: unit.size.d + margin,
      h: unit.size.h + margin,
    },
  };
}

/** Would this one item fit in the empty trunk, on its own? */
function fitsAlone(unit, trunk, grid) {
  if (!trunk.openTop && !fitsThroughOpening(trunk, unit.size)) return false;
  const result = pack([unit], trunk, grid, { maxOrderings: 1, timeBudgetMs: 400 });
  return result.unplaced.length === 0;
}

function describeUnplaced(entry, trunk, grid, aloneCache) {
  const { unit, reason } = entry;
  if (reason === 'opening') {
    return {
      unitId: unit.unitId,
      itemId: unit.itemId,
      label: unit.label,
      reason: 'opening',
      detail: `Will not pass through the ${trunk.opening.width.toFixed(0)}" × ${trunk.opening.height.toFixed(0)}" trunk opening in any orientation.`,
    };
  }
  if (reason === 'timeout') {
    return {
      unitId: unit.unitId,
      itemId: unit.itemId,
      label: unit.label,
      reason: 'timeout',
      detail: 'The search ran out of time before placing this item; treat the result as inconclusive.',
    };
  }

  // Every unit from the same row has identical dimensions, so probe once.
  let alone = aloneCache.get(unit.itemId);
  if (alone === undefined) {
    alone = fitsAlone(unit, trunk, grid);
    aloneCache.set(unit.itemId, alone);
  }
  return {
    unitId: unit.unitId,
    itemId: unit.itemId,
    label: unit.label,
    reason: alone ? 'no-room-left' : 'too-large',
    detail: alone
      ? 'Fits in this trunk on its own, but not alongside the rest of the load.'
      : 'Too large for this trunk in any orientation, even empty.',
  };
}

/**
 * The biggest single suitcase this trunk will swallow, to a whole inch. Useful
 * context whichever way the verdict goes.
 */
function largestSuitcaseThatFits(trunk, grid, suitcaseDimensionsFor) {
  let best = null;
  for (let size = 32; size >= 16; size -= 1) {
    const dims = suitcaseDimensionsFor(size);
    const unit = {
      unitId: 'probe',
      itemId: 'probe',
      label: 'probe',
      kind: 'suitcase',
      keepUpright: false,
      softness: 0,
      size: { w: dims.width, d: dims.depth, h: dims.height },
      volume: dims.width * dims.depth * dims.height,
    };
    if (fitsAlone(unit, trunk, grid)) {
      best = size;
      break;
    }
  }
  return best;
}

/**
 * The packer only considers axis-aligned arrangements. That is the right
 * trade-off for the algorithm — rotated boxes turn every containment test into
 * a separating-axis problem and the search stops being exhaustive — but it does
 * mean we will say "no" to the long thin things people genuinely do slot in
 * corner-to-corner, golf bags and skis above all. Rather than quietly being
 * wrong, detect the case and say so.
 */
function diagonalHint(unit, trunk) {
  const dims = [unit.size.w, unit.size.d, unit.size.h].sort((a, b) => b - a);
  const longest = dims[0];
  const floorDiagonal = Math.hypot(trunk.depth, Math.max(trunk.widthRear, trunk.widthFront));
  const straightMax = Math.max(trunk.depth, trunk.widthFront, trunk.heightFront);

  if (longest <= straightMax || longest > floorDiagonal) return null;
  // Only plausible if the cross-section is slim enough to swing across corners.
  if (dims[1] > Math.min(trunk.heightRear, trunk.heightFront)) return null;

  return `${unit.label}: its ${longest.toFixed(0)}" length beats every straight run in this trunk, but the floor diagonal is about ${floorDiagonal.toFixed(0)}". A corner-to-corner placement may well work — this tool only evaluates axis-aligned arrangements, so it cannot confirm it.`;
}

function buildSuggestions({
  verdict,
  unplaced,
  unplacedEntries,
  placements,
  utilisation,
  trunk,
  compressionUsed,
}) {
  const suggestions = [];

  if (verdict === VERDICTS.NO_FIT) {
    const blockedByOpening = unplaced.filter((entry) => entry.reason === 'opening');
    if (blockedByOpening.length > 0) {
      suggestions.push(
        'Some items cannot get through the opening at all. On a hatchback or SUV, folding one rear seat usually gives a much larger aperture.',
      );
    }
    const noRoom = unplaced.filter((entry) => entry.reason === 'no-room-left');
    if (noRoom.length > 0) {
      suggestions.push(
        `Everything fits individually — you are ${noRoom.length} item${noRoom.length === 1 ? '' : 's'} over capacity. Dropping the largest, or swapping one large case for two carry-ons, is usually enough.`,
      );
    }
    if (unplaced.some((entry) => entry.reason === 'too-large')) {
      suggestions.push('At least one item is simply larger than this cargo area. It will have to travel on a seat or a roof rack.');
    }
    for (const entry of unplacedEntries) {
      const hint = diagonalHint(entry.unit, trunk);
      if (hint && !suggestions.includes(hint)) suggestions.push(hint);
    }
  }

  if (verdict === VERDICTS.TIGHT) {
    suggestions.push(
      'This works, but with no margin for error. Measure your bags before you rely on it, and expect to load in a specific order.',
    );
    if (compressionUsed) {
      suggestions.push('It only fits with the soft bags squashed down, so pack those loosely and squeeze them in last.');
    }
  }

  const laidFlat = placements.filter((placement) => placement.h < Math.max(placement.w, placement.d) - 1);
  if (laidFlat.length > 0 && verdict !== VERDICTS.NO_FIT) {
    suggestions.push(
      `${laidFlat.length} item${laidFlat.length === 1 ? ' has' : 's have'} to go in flat rather than upright — check the packing view before you start loading.`,
    );
  }

  if (verdict === VERDICTS.FITS && utilisation < 0.45) {
    suggestions.push('Plenty of room left over; you could add another large case.');
  }

  if (trunk.wheelWells && placements.some((placement) => placement.z > trunk.wheelWells.height - 1)) {
    suggestions.push('Part of the load sits on top of the wheel arches — make sure nothing can slide off them in a corner.');
  }

  return suggestions;
}

/**
 * Run a full estimate.
 *
 * @param {object} request
 * @param {string} [request.units='in']  unit system for bare numbers in the request
 * @param {object} request.vehicle       id | make/model/year | bodyStyle+cargoCuFt | trunk
 * @param {Array}  request.items         item rows
 * @param {object} [request.options]     {resolution, timeBudgetMs, candidateStep}
 */
export function estimate(request) {
  const units = request?.units || 'in';
  const resolved = resolveTrunk(request);
  const { trunk } = resolved;

  const items = normaliseItems(request?.items, { units });
  const allUnits = expandUnits(items);
  if (allUnits.length > MAX_UNITS) {
    throw new Error(
      `That is ${allUnits.length} individual items once quantities are expanded; the limit is ${MAX_UNITS}.`,
    );
  }

  const resolution = Number(request?.options?.resolution) || DEFAULT_RESOLUTION;
  const grid = getVoxelGrid(trunk, resolution);
  const trunkInfo = describeTrunk(trunk, grid);

  const packOptions = {
    // The engine is synchronous, so this is also how long a request can block
    // the server's event loop. Keep it short enough to stay interactive.
    timeBudgetMs: Math.min(4000, Number(request?.options?.timeBudgetMs) || 2500),
    candidateStep: Number(request?.options?.candidateStep) || undefined,
  };

  // Items that cannot physically get through the aperture never reach the
  // packer — no arrangement of the others can rescue them.
  const rejectedAtOpening = [];
  const packable = [];
  for (const unit of allUnits) {
    const canEnter =
      trunk.openTop ||
      orientations(unit.size, { keepUpright: unit.keepUpright }).some((orientation) =>
        fitsThroughOpening(trunk, orientation),
      );
    if (canEnter) packable.push(unit);
    else rejectedAtOpening.push({ unit, reason: 'opening' });
  }

  const requestedVolume = allUnits.reduce((sum, unit) => sum + unit.volume, 0);

  let result = { placed: [], unplaced: [], packedVolume: 0, topZ: 0, compressionUsed: false, elapsedMs: 0, orderingsTried: 0 };
  if (packable.length > 0) {
    result = pack(packable, trunk, grid, packOptions);
  }

  const unplacedEntries = [...rejectedAtOpening, ...result.unplaced];
  const aloneCache = new Map();
  const unplaced = unplacedEntries.map((entry) => describeUnplaced(entry, trunk, grid, aloneCache));

  const utilisation = grid.usableVolume > 0 ? result.packedVolume / grid.usableVolume : 1;
  const stackRatio = grid.bounds.height > 0 ? result.topZ / grid.bounds.height : 0;

  let verdict;
  const reasons = [];
  let marginPassed = null;

  if (unplaced.length > 0) {
    verdict = VERDICTS.NO_FIT;
    reasons.push(
      `${unplaced.length} of ${allUnits.length} item${allUnits.length === 1 ? '' : 's'} could not be placed.`,
    );
  } else {
    // Everything is in. Now decide whether it is comfortable or borderline by
    // repacking with a margin on every dimension.
    const inflated = packable.map((unit) => inflate(unit, MARGIN_INCHES));
    const marginResult = pack(inflated, trunk, grid, {
      ...packOptions,
      maxOrderings: 4,
      timeBudgetMs: Math.round((packOptions.timeBudgetMs || 2500) * 0.6),
    });
    marginPassed = marginResult.unplaced.length === 0;

    if (!marginPassed) {
      verdict = VERDICTS.TIGHT;
      reasons.push(`Everything fits at the stated sizes, but not with ${MARGIN_INCHES}" of slack on each dimension.`);
    } else if (result.compressionUsed) {
      verdict = VERDICTS.TIGHT;
      reasons.push('It only fits once the soft-sided bags are compressed.');
    } else if (utilisation >= TIGHT_UTILISATION) {
      verdict = VERDICTS.TIGHT;
      reasons.push(`The load fills ${Math.round(utilisation * 100)}% of the usable cavity.`);
    } else if (stackRatio >= TIGHT_STACK_RATIO) {
      verdict = VERDICTS.TIGHT;
      reasons.push('The load is stacked to within an inch of the parcel shelf or roof.');
    } else {
      verdict = VERDICTS.FITS;
      reasons.push(
        `Everything fits with ${MARGIN_INCHES}" to spare on every dimension, filling ${Math.round(utilisation * 100)}% of the cavity.`,
      );
    }
  }

  const suggestions = buildSuggestions({
    verdict,
    unplaced,
    unplacedEntries,
    placements: result.placed,
    utilisation,
    trunk,
    compressionUsed: result.compressionUsed,
  });

  const largestSuitcase = largestSuitcaseThatFits(trunk, grid, (size) => suitcaseDimensions(size));

  return {
    verdict,
    reasons,
    warnings: resolved.warnings,
    vehicle: resolved.vehicle,
    source: resolved.source,
    label: resolved.label,
    trunk: trunkInfo,
    items: items.map((item) => ({
      id: item.id,
      label: item.label,
      kind: item.kind,
      quantity: item.quantity,
      size: item.size,
    })),
    placements: result.placed,
    unplaced,
    suggestions,
    stats: {
      itemCount: allUnits.length,
      placedCount: result.placed.length,
      requestedVolumeCuIn: requestedVolume,
      requestedVolumeCuFt: requestedVolume / CU_IN_PER_CU_FT,
      packedVolumeCuIn: result.packedVolume,
      usableVolumeCuIn: grid.usableVolume,
      usableVolumeCuFt: grid.usableVolume / CU_IN_PER_CU_FT,
      utilisation,
      stackRatio,
      topZ: result.topZ,
      marginInches: MARGIN_INCHES,
      marginPassed,
      compressionUsed: result.compressionUsed,
      largestSuitcaseThatFits: largestSuitcase,
      orderingsTried: result.orderingsTried,
      elapsedMs: result.elapsedMs,
      voxelResolution: grid.resolution,
    },
  };
}
