/**
 * Vehicle lookup and trunk-geometry derivation.
 *
 * Manufacturers publish cargo volume in cubic feet and essentially never
 * publish the linear dimensions of the cavity, which is exactly the number this
 * tool needs. So for all but a handful of vehicles (pickup beds, where bed
 * length/width/depth *are* published) we reconstruct plausible dimensions from
 * the volume:
 *
 *   1. Start from a hand-authored template for the body style — a reference
 *      sedan trunk, a reference compact-SUV load bay, and so on, complete with
 *      taper and wheel arches.
 *   2. Scale the template so its geometric volume matches the published figure.
 *
 * Step 2 does NOT scale uniformly. Cars vary far more in cargo *depth* than in
 * cargo width: every mainstream car is about the same distance across between
 * the rear wheels, whatever its boot volume. So the scale factor is split
 * across the axes with most of it going to depth and the least to width. The
 * exponents sum to 1, which makes volume scale exactly with the ratio and lets
 * a single pass hit the target.
 *
 * Every derived trunk is flagged `source: "derived"` and the UI says so. If you
 * have a tape measure, the manual override is more accurate than anything here.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { CU_IN_PER_CU_FT } from './units.js';
import { normaliseTrunk } from './trunk.js';

const here = dirname(fileURLToPath(import.meta.url));
const DATA_PATH = join(here, '..', 'data', 'vehicles.json');

/**
 * Reference cavities, in inches, for a representative vehicle of each class.
 * These are the shapes; the volume scaling supplies the size.
 *
 * `volumeFactor` converts the published cargo figure into the geometric volume
 * of the cavity. They are not the same thing. SAE J1100 measures an enclosed
 * boot by how many standard luggage blocks fit inside it, which necessarily
 * comes out below the raw volume of the space — you cannot tile a tapered
 * cavity with rectangular blocks. Open load bays behind a hatch or tailgate are
 * measured to the roof and come out much closer to geometric. Ignoring this
 * makes every sedan model come out roughly a hand's width too narrow, which is
 * exactly the margin that decides whether two large cases go in side by side.
 */
export const BODY_STYLE_TEMPLATES = {
  sedan: {
    label: 'Sedan (separate boot)',
    depth: 42, widthRear: 46, widthFront: 51, heightRear: 17, heightFront: 19,
    wheelWells: { width: 3.5, height: 10, yStart: 8, yEnd: 28 },
    opening: { width: 40, height: 16 },
    liftoverHeight: 29,
    volumeFactor: 1.2,
  },
  coupe: {
    label: 'Coupe',
    depth: 34, widthRear: 40, widthFront: 45, heightRear: 14, heightFront: 16,
    wheelWells: { width: 3.5, height: 9, yStart: 6, yEnd: 22 },
    opening: { width: 34, height: 13 },
    liftoverHeight: 30,
    volumeFactor: 1.2,
  },
  sports: {
    label: 'Sports car / frunk',
    depth: 24, widthRear: 30, widthFront: 33, heightRear: 12, heightFront: 13,
    wheelWells: null,
    opening: { width: 28, height: 11 },
    liftoverHeight: 28,
    volumeFactor: 1.15,
  },
  hatchback: {
    label: 'Hatchback (behind rear seats)',
    depth: 30, widthRear: 42, widthFront: 46, heightRear: 24, heightFront: 29,
    wheelWells: { width: 3.5, height: 9, yStart: 3, yEnd: 22 },
    opening: { width: 40, height: 25 },
    liftoverHeight: 26,
    volumeFactor: 1.0,
  },
  wagon: {
    label: 'Estate / wagon (behind rear seats)',
    depth: 40, widthRear: 44, widthFront: 47, heightRear: 26, heightFront: 30,
    wheelWells: { width: 3.5, height: 10, yStart: 5, yEnd: 28 },
    opening: { width: 42, height: 27 },
    liftoverHeight: 26,
    volumeFactor: 1.0,
  },
  'suv-compact': {
    label: 'Compact / mid SUV (behind rear seats)',
    depth: 38, widthRear: 44, widthFront: 48, heightRear: 30, heightFront: 34,
    wheelWells: { width: 3.5, height: 11, yStart: 3, yEnd: 26 },
    opening: { width: 42, height: 31 },
    liftoverHeight: 28,
    volumeFactor: 1.0,
  },
  'suv-3row': {
    label: 'Three-row SUV (behind third row)',
    depth: 17, widthRear: 44, widthFront: 47, heightRear: 29, heightFront: 32,
    wheelWells: { width: 3.5, height: 10, yStart: 1, yEnd: 14 },
    opening: { width: 42, height: 30 },
    liftoverHeight: 30,
    volumeFactor: 1.0,
  },
  'suv-large': {
    label: 'Full-size SUV (behind third row)',
    depth: 22, widthRear: 47, widthFront: 50, heightRear: 31, heightFront: 34,
    wheelWells: { width: 3.5, height: 11, yStart: 1, yEnd: 17 },
    opening: { width: 45, height: 32 },
    liftoverHeight: 33,
    volumeFactor: 1.0,
  },
  minivan: {
    label: 'Minivan (behind third row well)',
    depth: 22, widthRear: 44, widthFront: 47, heightRear: 32, heightFront: 36,
    wheelWells: { width: 3.5, height: 10, yStart: 2, yEnd: 17 },
    opening: { width: 42, height: 33 },
    liftoverHeight: 25,
    volumeFactor: 1.0,
  },
  pickup: {
    label: 'Pickup bed',
    depth: 60, widthRear: 55, widthFront: 55, heightRear: 21, heightFront: 21,
    wheelWells: { width: 6.5, height: 12, yStart: 18, yEnd: 42 },
    opening: { width: 55, height: 21 },
    openTop: true,
    liftoverHeight: 34,
    volumeFactor: 1.0,
  },
};

// How the cube-root of the volume ratio is distributed across the axes. Depth
// carries most of the variation, width the least. They sum to 1 so that the
// analytic volume scales exactly linearly with the ratio.
const SCALE_EXPONENTS = { width: 0.15, height: 0.25, depth: 0.6 };

export const LITRES_TO_CU_FT = 0.0353147;

/**
 * Correction from a published figure to the basis the templates are calibrated
 * on, per measurement standard and body style.
 *
 * European makers quote boot capacity in litres to VDA 200-001, and for
 * anything with a tailgate that figure is measured **to the parcel shelf with
 * the seats up** — not to the roof. North American figures for the same class
 * of car are usually quoted to the roof. Feeding a VDA litre figure straight
 * into a template calibrated on the American basis would model every European
 * hatchback about a third too small, and it would do it silently.
 *
 * The hatchback factor is anchored on the one car that appears in both
 * datasets: the VW Golf is 380 L (13.4 cu ft) under VDA and 17.4 cu ft under
 * SAE, a ratio of 1.30. The estate and SUV factors are scaled down from that by
 * geometry — a tall, square load bay has proportionally less space above the
 * load cover than a hatchback's sloping tail does. Behind the third row of a
 * seven-seater there is usually no cover in play at all, so the figure is
 * already close to the whole cavity.
 *
 * A saloon needs no correction: its boot is fully enclosed, and both standards
 * block-measure the same sealed box. The body style's own `volumeFactor`
 * already handles block-measured versus geometric volume.
 *
 * These are estimates with one calibration point behind them. They are the
 * largest single source of error for European vehicles, and the UI says so.
 */
export const STANDARD_FACTORS = {
  sae: {},
  vda: {
    sedan: 1.0,
    coupe: 1.0,
    sports: 1.0,
    hatchback: 1.3,
    wagon: 1.25,
    'suv-compact': 1.25,
    'suv-3row': 1.1,
    'suv-large': 1.1,
    minivan: 1.15,
    pickup: 1.0,
  },
};

export function standardFactor(volumeStandard, bodyStyle) {
  return STANDARD_FACTORS[volumeStandard]?.[bodyStyle] ?? 1;
}

/**
 * Closed-form volume of the parametric cavity. Width and ceiling height both
 * vary linearly with depth, so their product integrates exactly; the wheel
 * arches are subtracted as prisms.
 *
 * This is used only to calibrate the scaling, not to report capacity — the
 * reported figure comes from the voxel grid, which also accounts for the
 * corners the analytic form idealises away.
 */
export function analyticVolume(spec) {
  const { depth, widthRear: a, widthFront: b, heightRear: c, heightFront: d } = spec;
  // integral over t in [0,1] of (a + (b-a)t)(c + (d-c)t), times depth
  const integral = a * c + (a * (d - c) + c * (b - a)) / 2 + ((b - a) * (d - c)) / 3;
  let volume = depth * integral;
  if (spec.wheelWells) {
    const w = spec.wheelWells;
    volume -= 2 * w.width * w.height * Math.max(0, w.yEnd - w.yStart);
  }
  return volume;
}

/** Scale a template so its analytic volume equals `targetCuIn`. */
export function scaleTemplate(template, targetCuIn) {
  const base = analyticVolume(template);
  const ratio = targetCuIn / base;
  const sw = ratio ** SCALE_EXPONENTS.width;
  const sh = ratio ** SCALE_EXPONENTS.height;
  const sd = ratio ** SCALE_EXPONENTS.depth;

  const scaled = {
    depth: template.depth * sd,
    widthRear: template.widthRear * sw,
    widthFront: template.widthFront * sw,
    heightRear: template.heightRear * sh,
    heightFront: template.heightFront * sh,
    openTop: Boolean(template.openTop),
    opening: {
      width: template.opening.width * sw,
      height: template.opening.height * sh,
    },
    liftoverHeight: template.liftoverHeight || null,
  };
  if (template.wheelWells) {
    scaled.wheelWells = {
      width: template.wheelWells.width * sw,
      height: template.wheelWells.height * sh,
      yStart: template.wheelWells.yStart * sd,
      yEnd: template.wheelWells.yEnd * sd,
    };
  }
  return scaled;
}

/** Round derived dimensions to a tenth of an inch — the precision is fictional past that. */
function tidy(spec) {
  const r = (v) => Math.round(v * 10) / 10;
  const out = {
    depth: r(spec.depth),
    widthRear: r(spec.widthRear),
    widthFront: r(spec.widthFront),
    heightRear: r(spec.heightRear),
    heightFront: r(spec.heightFront),
    openTop: spec.openTop,
    opening: { width: r(spec.opening.width), height: r(spec.opening.height) },
    liftoverHeight: spec.liftoverHeight ? r(spec.liftoverHeight) : null,
  };
  if (spec.wheelWells) {
    out.wheelWells = {
      width: r(spec.wheelWells.width),
      height: r(spec.wheelWells.height),
      yStart: r(spec.wheelWells.yStart),
      yEnd: r(spec.wheelWells.yEnd),
    };
  }
  if (spec.notes) out.notes = spec.notes;
  return out;
}

let cachedDatabase = null;

export function loadVehicles() {
  if (!cachedDatabase) {
    const parsed = JSON.parse(readFileSync(DATA_PATH, 'utf8'));
    cachedDatabase = parsed.vehicles.map((vehicle) => {
      const volumeStandard = vehicle.volumeStandard || 'sae';
      // European entries are authored in litres, which is how their makers
      // publish them; keep both so the UI can show whichever the reader expects.
      const cargoCuFt =
        vehicle.cargoCuFt ??
        (vehicle.cargoLitres ? vehicle.cargoLitres * LITRES_TO_CU_FT : undefined);
      if (!cargoCuFt && !vehicle.trunk) {
        throw new Error(`Vehicle "${vehicle.id}" has neither a cargo volume nor explicit dimensions.`);
      }
      return {
        ...vehicle,
        volumeStandard,
        cargoCuFt: cargoCuFt === undefined ? undefined : Math.round(cargoCuFt * 100) / 100,
        cargoLitres:
          vehicle.cargoLitres ?? (cargoCuFt ? Math.round(cargoCuFt / LITRES_TO_CU_FT) : undefined),
        cargoBasis: vehicle.cargoBasis || defaultCargoBasis(vehicle.bodyStyle, volumeStandard),
      };
    });
  }
  return cachedDatabase;
}

function defaultCargoBasis(bodyStyle, volumeStandard) {
  if (bodyStyle === 'pickup') return 'open bed';
  if (bodyStyle === 'sedan' || bodyStyle === 'coupe' || bodyStyle === 'sports') {
    return volumeStandard === 'vda' ? 'boot, VDA' : 'boot / trunk';
  }
  return volumeStandard === 'vda'
    ? 'seats up, to the parcel shelf (VDA)'
    : 'behind the rearmost seats in use';
}

/** Catalogue for the make/model/year pickers, grouped and sorted for the UI. */
export function vehicleCatalog() {
  const byMake = new Map();
  for (const vehicle of loadVehicles()) {
    if (!byMake.has(vehicle.make)) byMake.set(vehicle.make, []);
    byMake.get(vehicle.make).push({
      id: vehicle.id,
      model: vehicle.model,
      yearFrom: vehicle.yearFrom,
      yearTo: vehicle.yearTo,
      bodyStyle: vehicle.bodyStyle,
      cargoCuFt: vehicle.cargoCuFt,
      cargoLitres: vehicle.cargoLitres,
      cargoBasis: vehicle.cargoBasis,
      volumeStandard: vehicle.volumeStandard,
    });
  }
  return [...byMake.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([make, models]) => ({
      make,
      models: models.sort(
        (a, b) => a.model.localeCompare(b.model) || a.yearFrom - b.yearFrom,
      ),
    }));
}

export function findVehicleById(id) {
  return loadVehicles().find((vehicle) => vehicle.id === id) || null;
}

/**
 * Match on make + model + year. `model` matching is case-insensitive and
 * tolerant of the parenthetical qualifiers in the dataset ("Civic" matches
 * "Civic (sedan)" when nothing better is available).
 */
export function findVehicle({ make, model, year }) {
  const vehicles = loadVehicles();
  const wantedMake = String(make || '').trim().toLowerCase();
  const wantedModel = String(model || '').trim().toLowerCase();
  const wantedYear = Number(year);

  const candidates = vehicles.filter((vehicle) => {
    if (wantedMake && vehicle.make.toLowerCase() !== wantedMake) return false;
    const vehicleModel = vehicle.model.toLowerCase();
    if (wantedModel && vehicleModel !== wantedModel && !vehicleModel.startsWith(`${wantedModel} `)) {
      return false;
    }
    return true;
  });

  if (candidates.length === 0) return null;
  if (!Number.isFinite(wantedYear)) return candidates[0];

  const inRange = candidates.find(
    (vehicle) => wantedYear >= vehicle.yearFrom && (vehicle.yearTo === null || wantedYear <= vehicle.yearTo),
  );
  if (inRange) return inRange;

  // Out of range: fall back to the nearest generation rather than failing, and
  // let the caller warn about it.
  return candidates.reduce((best, vehicle) => {
    const distance = (v) =>
      wantedYear < v.yearFrom ? v.yearFrom - wantedYear : wantedYear - (v.yearTo ?? v.yearFrom);
    return distance(vehicle) < distance(best) ? vehicle : best;
  });
}

/**
 * Produce the trunk geometry for a vehicle, either straight from the dataset
 * (`measured`) or derived from its published cargo volume (`derived`).
 */
export function trunkForVehicle(vehicle) {
  if (vehicle.trunk) {
    return {
      trunk: normaliseTrunk(vehicle.trunk),
      source: vehicle.trunk.source || 'measured',
    };
  }

  const template = BODY_STYLE_TEMPLATES[vehicle.bodyStyle];
  if (!template) {
    throw new Error(`No geometry template for body style "${vehicle.bodyStyle}"`);
  }
  const correction = standardFactor(vehicle.volumeStandard, vehicle.bodyStyle);
  const target = vehicle.cargoCuFt * correction * (template.volumeFactor ?? 1) * CU_IN_PER_CU_FT;
  const spec = tidy(scaleTemplate(template, target));

  const published =
    vehicle.volumeStandard === 'vda'
      ? `${vehicle.cargoLitres} L`
      : `${vehicle.cargoCuFt} cu ft`;
  spec.notes =
    `Shape derived from the ${template.label.toLowerCase()} template, scaled to the published ${published} (${vehicle.cargoBasis}).` +
    (correction === 1
      ? ''
      : ` The VDA figure is measured to the parcel shelf, so it is scaled up by ${correction}x to cover the cavity with the load cover out.`);
  return { trunk: normaliseTrunk(spec), source: 'derived' };
}

/** Geometry for a body style at an arbitrary volume — used by the "I only know the cu ft" path. */
export function trunkFromCargoVolume(bodyStyle, cargoCuFt) {
  const template = BODY_STYLE_TEMPLATES[bodyStyle];
  if (!template) throw new Error(`Unknown body style "${bodyStyle}"`);
  const volume = Number(cargoCuFt);
  if (!Number.isFinite(volume) || volume <= 0) {
    throw new Error('Cargo volume must be a positive number of cubic feet.');
  }
  const spec = tidy(scaleTemplate(template, volume * (template.volumeFactor ?? 1) * CU_IN_PER_CU_FT));
  spec.notes = `Shape derived from the ${template.label.toLowerCase()} template, scaled to ${volume} cu ft.`;
  return { trunk: normaliseTrunk(spec), source: 'derived' };
}

export function bodyStyleOptions() {
  return Object.entries(BODY_STYLE_TEMPLATES).map(([key, template]) => ({
    key,
    label: template.label,
  }));
}
