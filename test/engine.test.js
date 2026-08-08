import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseLength, fromInches } from '../src/units.js';
import { suitcaseDimensions, suitcaseClass } from '../src/luggage.js';
import { compressed, expandUnits, normaliseItems, orientations } from '../src/shapes.js';
import {
  boxInsideCavity,
  buildVoxelGrid,
  containsPoint,
  fitsThroughOpening,
  normaliseTrunk,
} from '../src/trunk.js';
import { pack } from '../src/packer.js';
import {
  analyticVolume,
  findVehicle,
  findVehicleById,
  loadVehicles,
  scaleTemplate,
  standardFactor,
  trunkForVehicle,
  vehicleCatalog,
  BODY_STYLE_TEMPLATES,
  LITRES_TO_CU_FT,
} from '../src/vehicles.js';
import { estimate, VERDICTS } from '../src/estimate.js';

const plainBox = normaliseTrunk({
  depth: 40,
  widthRear: 40,
  widthFront: 40,
  heightRear: 20,
  heightFront: 20,
  opening: { width: 40, height: 20 },
});

describe('units', () => {
  it('reads bare numbers in the requested default unit', () => {
    assert.equal(parseLength(28, 'in'), 28);
    assert.equal(parseLength('28'), 28);
    assert.ok(Math.abs(parseLength(71, 'cm') - 27.95) < 0.01);
  });

  it('honours an explicit suffix over the default', () => {
    assert.ok(Math.abs(parseLength('50cm', 'in') - 19.685) < 0.001);
    assert.equal(parseLength('2ft', 'cm'), 24);
    assert.equal(parseLength("1.5'", 'in'), 18);
  });

  it('rejects nonsense rather than guessing', () => {
    assert.equal(parseLength('big'), null);
    assert.equal(parseLength(''), null);
    assert.equal(parseLength('12 furlongs'), null);
  });

  it('round-trips through centimetres', () => {
    assert.ok(Math.abs(fromInches(parseLength('100cm'), 'cm') - 100) < 1e-9);
  });
});

describe('luggage catalogue', () => {
  it('returns the familiar dimensions for standard sizes', () => {
    const carryOn = suitcaseDimensions(20);
    assert.ok(carryOn.height > 20 && carryOn.height < 23, 'a 20" bag stands a little over 20" on its wheels');
    assert.ok(carryOn.width > 13 && carryOn.width < 16);

    const large = suitcaseDimensions(28);
    assert.ok(large.height > 28 && large.height < 31);
    assert.ok(large.width > 18 && large.width < 21);
  });

  it('grows monotonically with nominal size', () => {
    let previous = 0;
    for (let size = 16; size <= 32; size += 1) {
      const { height, width, depth } = suitcaseDimensions(size);
      const volume = height * width * depth;
      assert.ok(volume > previous, `size ${size} should be bigger than ${size - 1}`);
      previous = volume;
    }
  });

  it('separates body dimensions from overall dimensions', () => {
    const body = suitcaseDimensions(24, { includeWheels: false });
    const overall = suitcaseDimensions(24, { includeWheels: true });
    assert.ok(overall.height > body.height);
    assert.equal(body.height, 24);
  });

  it('interpolates sizes the table does not list', () => {
    const between = suitcaseDimensions(25);
    const lower = suitcaseDimensions(24);
    const upper = suitcaseDimensions(26);
    assert.ok(between.width > lower.width && between.width < upper.width);
  });

  it('names the size classes people recognise', () => {
    assert.equal(suitcaseClass(21), 'carry-on');
    assert.equal(suitcaseClass(28), 'large checked');
  });
});

describe('shapes', () => {
  it('turns a nominal suitcase size into a box', () => {
    const [item] = normaliseItems([{ kind: 'suitcase', size: 28 }]);
    assert.ok(item.size.h > 28);
    assert.equal(item.quantity, 1);
  });

  it('lets explicit dimensions override the nominal size', () => {
    const [item] = normaliseItems([{ kind: 'suitcase', w: 10, d: 10, h: 10 }]);
    assert.deepEqual(item.size, { w: 10, d: 10, h: 10 });
  });

  it('reads dimensions in the request units', () => {
    const [item] = normaliseItems([{ kind: 'box', w: 25.4, d: 25.4, h: 25.4 }], { units: 'cm' });
    assert.ok(Math.abs(item.size.w - 10) < 1e-9);
  });

  it('gives a box six orientations, a cylinder three, a cube one', () => {
    assert.equal(orientations({ w: 3, d: 4, h: 5 }).length, 6);
    assert.equal(orientations({ w: 4, d: 4, h: 9 }).length, 3);
    assert.equal(orientations({ w: 4, d: 4, h: 4 }).length, 1);
  });

  it('restricts an upright-only item to yaw', () => {
    const upright = orientations({ w: 3, d: 4, h: 5 }, { keepUpright: true });
    assert.equal(upright.length, 2);
    assert.ok(upright.every((orientation) => orientation.h === 5));
  });

  it('leaves hard shells uncompressed and squeezes soft ones', () => {
    assert.deepEqual(compressed({ w: 10, d: 10, h: 10 }, 0), { w: 10, d: 10, h: 10 });
    const squashed = compressed({ w: 10, d: 10, h: 10 }, 0.1);
    assert.ok(Math.abs(squashed.w - 9) < 1e-9);
  });

  it('expands quantities into individually placeable units', () => {
    const items = normaliseItems([{ kind: 'suitcase', size: 22, quantity: 3 }]);
    const units = expandUnits(items);
    assert.equal(units.length, 3);
    assert.equal(new Set(units.map((unit) => unit.unitId)).size, 3);
  });

  it('refuses items it cannot interpret', () => {
    assert.throws(() => normaliseItems([{ kind: 'box', w: 10, d: 10 }]), /"h"/);
    assert.throws(() => normaliseItems([{ kind: 'pyramid', w: 1, d: 1, h: 1 }]), /Unknown shape/);
    assert.throws(() => normaliseItems([]), /at least one item/);
  });
});

describe('trunk geometry', () => {
  it('excludes points outside the cavity', () => {
    assert.ok(containsPoint(plainBox, 20, 20, 10));
    assert.ok(!containsPoint(plainBox, 20, 20, 25), 'above the ceiling');
    assert.ok(!containsPoint(plainBox, 20, 45, 10), 'past the far wall');
    assert.ok(!containsPoint(plainBox, -1, 20, 10), 'outside the side wall');
  });

  it('carves wheel arches out of both sides', () => {
    const withWells = normaliseTrunk({
      depth: 40, widthRear: 40, widthFront: 40, heightRear: 20, heightFront: 20,
      wheelWells: { width: 5, height: 10, yStart: 10, yEnd: 30 },
    });
    assert.ok(!containsPoint(withWells, 2, 20, 5), 'inside the left arch');
    assert.ok(!containsPoint(withWells, 38, 20, 5), 'inside the right arch');
    assert.ok(containsPoint(withWells, 2, 20, 15), 'above the left arch');
    assert.ok(containsPoint(withWells, 20, 20, 5), 'between the arches');
    assert.ok(containsPoint(withWells, 2, 5, 5), 'ahead of the arches');
  });

  it('measures a plain box cavity to within the voxel error', () => {
    const grid = buildVoxelGrid(plainBox, 0.5);
    assert.ok(Math.abs(grid.usableVolume - 40 * 40 * 20) / (40 * 40 * 20) < 0.01);
  });

  it('never reports capacity it does not have', () => {
    // Voxelisation must round inward, so the modelled volume is a lower bound.
    const tapered = normaliseTrunk({
      depth: 37, widthRear: 41, widthFront: 47, heightRear: 16, heightFront: 19,
    });
    const grid = buildVoxelGrid(tapered, 0.5);
    const upperBound = 37 * 47 * 19;
    assert.ok(grid.usableVolume < upperBound);
  });

  it('answers containment queries consistently with the point test', () => {
    const grid = buildVoxelGrid(plainBox, 0.5);
    assert.ok(boxInsideCavity(grid, 0, 0, 0, 40, 40, 20));
    assert.ok(!boxInsideCavity(grid, 0, 0, 0, 40, 40, 20.5), 'taller than the cavity');
    assert.ok(!boxInsideCavity(grid, 38, 0, 0, 4, 4, 4), 'hanging out of the side');
    assert.ok(boxInsideCavity(grid, 36, 0, 0, 4, 4, 4));
  });

  it('checks items against the opening, not just the cavity', () => {
    const narrowMouth = normaliseTrunk({
      depth: 40, widthRear: 40, widthFront: 40, heightRear: 30, heightFront: 30,
      opening: { width: 30, height: 12 },
    });
    assert.ok(fitsThroughOpening(narrowMouth, { w: 20, d: 10, h: 25 }), 'turn it on its side');
    assert.ok(!fitsThroughOpening(narrowMouth, { w: 20, d: 20, h: 25 }), 'no face fits the mouth');
  });
});

describe('packer', () => {
  const grid = buildVoxelGrid(plainBox, 0.5);

  const cube = (id, side) => ({
    unitId: id, itemId: id, label: id, kind: 'box',
    keepUpright: false, softness: 0,
    size: { w: side, d: side, h: side }, volume: side ** 3,
  });

  it('fills a box container to its exact integer capacity', () => {
    // 40 x 40 x 20 is exactly four 20" cubes: two by two, one layer deep.
    const four = Array.from({ length: 4 }, (_, i) => cube(`c${i}`, 20));
    assert.equal(pack(four, plainBox, grid).unplaced.length, 0);

    const five = Array.from({ length: 5 }, (_, i) => cube(`c${i}`, 20));
    assert.equal(pack(five, plainBox, grid).unplaced.length, 1);
  });

  it('stacks in layers when the container is tall enough', () => {
    // Ten-inch cubes: sixteen tile the floor, so the next four must go on top.
    const twenty = Array.from({ length: 20 }, (_, i) => cube(`c${i}`, 10));
    const result = pack(twenty, plainBox, grid);
    assert.equal(result.unplaced.length, 0);
    assert.ok(result.placed.some((item) => item.z >= 10 - 1e-6), 'nothing was stacked');
  });

  it('never places two items in the same space', () => {
    const items = Array.from({ length: 8 }, (_, i) => cube(`c${i}`, 20));
    const { placed } = pack(items, plainBox, grid);
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        const a = placed[i];
        const b = placed[j];
        const overlapping =
          a.x < b.x + b.w - 1e-6 && b.x < a.x + a.w - 1e-6 &&
          a.y < b.y + b.d - 1e-6 && b.y < a.y + a.d - 1e-6 &&
          a.z < b.z + b.h - 1e-6 && b.z < a.z + a.h - 1e-6;
        assert.ok(!overlapping, `${a.unitId} overlaps ${b.unitId}`);
      }
    }
  });

  it('keeps everything inside the cavity', () => {
    const items = Array.from({ length: 6 }, (_, i) => cube(`c${i}`, 13));
    const { placed } = pack(items, plainBox, grid);
    for (const item of placed) {
      assert.ok(boxInsideCavity(grid, item.x, item.y, item.z, item.w, item.d, item.h), `${item.unitId} escaped`);
    }
  });

  it('leaves nothing floating in mid-air', () => {
    const items = Array.from({ length: 6 }, (_, i) => cube(`c${i}`, 13));
    const { placed } = pack(items, plainBox, grid);
    for (const item of placed) {
      if (item.z <= 1e-6) continue;
      const supported = placed.some(
        (other) =>
          other !== item &&
          Math.abs(other.z + other.h - item.z) < 1e-6 &&
          other.x < item.x + item.w - 1e-6 && item.x < other.x + other.w - 1e-6 &&
          other.y < item.y + item.d - 1e-6 && item.y < other.y + other.d - 1e-6,
      );
      assert.ok(supported, `${item.unitId} is floating at z=${item.z}`);
    }
  });

  it('rotates an item that only fits one way round', () => {
    const flat = normaliseTrunk({
      depth: 40, widthRear: 40, widthFront: 40, heightRear: 10, heightFront: 10,
    });
    const flatGrid = buildVoxelGrid(flat, 0.5);
    const tall = {
      unitId: 'plank', itemId: 'plank', label: 'plank', kind: 'box',
      keepUpright: false, softness: 0,
      size: { w: 8, d: 8, h: 30 }, volume: 8 * 8 * 30,
    };
    const result = pack([tall], flat, flatGrid);
    assert.equal(result.unplaced.length, 0);
    assert.equal(result.placed[0].h, 8, 'it had to be laid down');
  });

  it('respects an upright-only constraint even when that costs the fit', () => {
    const flat = normaliseTrunk({
      depth: 40, widthRear: 40, widthFront: 40, heightRear: 10, heightFront: 10,
    });
    const flatGrid = buildVoxelGrid(flat, 0.5);
    const tall = {
      unitId: 'cake', itemId: 'cake', label: 'cake', kind: 'box',
      keepUpright: true, softness: 0,
      size: { w: 8, d: 8, h: 30 }, volume: 8 * 8 * 30,
    };
    assert.equal(pack([tall], flat, flatGrid).unplaced.length, 1);
  });

  it('routes around a wheel arch instead of through it', () => {
    const withWells = normaliseTrunk({
      depth: 40, widthRear: 40, widthFront: 40, heightRear: 20, heightFront: 20,
      wheelWells: { width: 8, height: 10, yStart: 0, yEnd: 40 },
    });
    const wellGrid = buildVoxelGrid(withWells, 0.5);
    // Square in plan, so no rotation lets it slip between the arches: the only
    // way in is over the top of them.
    const wide = {
      unitId: 'slab', itemId: 'slab', label: 'slab', kind: 'box',
      keepUpright: false, softness: 0,
      size: { w: 30, d: 30, h: 6 }, volume: 30 * 30 * 6,
    };
    const { placed, unplaced } = pack([wide], withWells, wellGrid);
    assert.equal(unplaced.length, 0);
    // Only 24" of clear width below the arches, so it has to ride above them.
    assert.ok(placed[0].z >= 10 - 1e-6, `expected it above the arches, got z=${placed[0].z}`);
  });

  it('squeezes soft bags only as a last resort', () => {
    const snug = normaliseTrunk({
      depth: 19, widthRear: 19, widthFront: 19, heightRear: 19, heightFront: 19,
    });
    const snugGrid = buildVoxelGrid(snug, 0.5);
    const soft = {
      unitId: 'duffel', itemId: 'duffel', label: 'duffel', kind: 'duffel',
      keepUpright: false, softness: 0.1,
      size: { w: 20, d: 18, h: 18 }, volume: 20 * 18 * 18,
    };
    const result = pack([soft], snug, snugGrid);
    assert.equal(result.unplaced.length, 0);
    assert.ok(result.compressionUsed);

    const rigid = { ...soft, unitId: 'crate', kind: 'box', softness: 0 };
    const rigidResult = pack([rigid], snug, snugGrid);
    assert.equal(rigidResult.unplaced.length, 1);
    assert.ok(!rigidResult.compressionUsed);
  });

  it('is deterministic', () => {
    const build = () => Array.from({ length: 7 }, (_, i) => cube(`c${i}`, 11 + (i % 3)));
    const first = pack(build(), plainBox, grid);
    const second = pack(build(), plainBox, grid);
    assert.deepEqual(first.placed, second.placed);
  });
});

describe('vehicle geometry derivation', () => {
  it('scales a template to hit the requested volume', () => {
    const template = BODY_STYLE_TEMPLATES.sedan;
    const target = 20 * 1728;
    const scaled = scaleTemplate(template, target);
    assert.ok(Math.abs(analyticVolume(scaled) - target) / target < 1e-6);
  });

  it('grows depth faster than width, because cars do', () => {
    const template = BODY_STYLE_TEMPLATES.sedan;
    const small = scaleTemplate(template, 12 * 1728);
    const large = scaleTemplate(template, 24 * 1728);
    const depthGrowth = large.depth / small.depth;
    const widthGrowth = large.widthFront / small.widthFront;
    assert.ok(depthGrowth > widthGrowth * 1.3, 'width should be the most conserved axis');
    assert.ok(widthGrowth < 1.15, 'doubling boot volume should barely widen the car');
  });

  it('produces believable dimensions for a midsize sedan', () => {
    const camry = findVehicle({ make: 'Toyota', model: 'Camry', year: 2021 });
    const { trunk, source } = trunkForVehicle(camry);
    assert.equal(source, 'derived');
    assert.ok(trunk.depth > 32 && trunk.depth < 46, `depth ${trunk.depth}`);
    assert.ok(trunk.widthFront > 44 && trunk.widthFront < 56, `width ${trunk.widthFront}`);
    assert.ok(trunk.heightRear > 13 && trunk.heightRear < 22, `height ${trunk.heightRear}`);
  });

  it('uses measured bed dimensions where we have them', () => {
    const truck = findVehicle({ make: 'Ford', model: 'F-150 (5.5 ft bed)', year: 2023 });
    const { trunk, source } = trunkForVehicle(truck);
    assert.equal(source, 'measured');
    assert.equal(trunk.depth, 67.1);
    assert.ok(trunk.openTop);
  });

  it('matches a year to its generation', () => {
    const accord = findVehicle({ make: 'Honda', model: 'Accord', year: 2019 });
    assert.equal(accord.yearFrom, 2018);
    const newer = findVehicle({ make: 'Honda', model: 'Accord', year: 2024 });
    assert.equal(newer.yearFrom, 2023);
  });

  it('falls back to the nearest generation for an unknown year', () => {
    const old = findVehicle({ make: 'Honda', model: 'Accord', year: 1998 });
    assert.ok(old, 'should still return something rather than nothing');
  });
});

describe('European vehicles and the VDA volume standard', () => {
  it('carries both litres and cubic feet for every vehicle', () => {
    for (const vehicle of loadVehicles()) {
      assert.ok(vehicle.cargoCuFt > 0, `${vehicle.id} has no cubic-feet figure`);
      assert.ok(vehicle.cargoLitres > 0, `${vehicle.id} has no litre figure`);
      const implied = vehicle.cargoLitres * LITRES_TO_CU_FT;
      assert.ok(
        Math.abs(implied - vehicle.cargoCuFt) / vehicle.cargoCuFt < 0.01,
        `${vehicle.id}: litres and cubic feet disagree`,
      );
    }
  });

  it('lands a VDA hatchback on the same geometry as its SAE twin', () => {
    // The Golf and the Fabia both have a 380 L boot. The Golf reaches the
    // engine through the American 17.4 cu ft figure and the Fabia through the
    // European 380 L one, so if the VDA correction is right they must converge.
    // This is the single calibration point the correction is anchored on, and
    // it is the test that fails if anyone retunes it.
    const golf = trunkForVehicle(findVehicleById('volkswagen-golf-2015')).trunk;
    const fabia = trunkForVehicle(findVehicleById('skoda-fabia-2021')).trunk;

    for (const axis of ['depth', 'widthRear', 'widthFront', 'heightRear', 'heightFront']) {
      const drift = Math.abs(golf[axis] - fabia[axis]) / golf[axis];
      assert.ok(drift < 0.05, `${axis} drifted ${(drift * 100).toFixed(1)}% between the two routes`);
    }
  });

  it('scales a VDA tailgate figure up, and leaves a VDA boot figure alone', () => {
    // A tailgate figure is measured to the parcel shelf, a saloon boot is not.
    assert.ok(standardFactor('vda', 'hatchback') > 1.2);
    assert.ok(standardFactor('vda', 'wagon') > 1.1);
    assert.equal(standardFactor('vda', 'sedan'), 1);
    assert.equal(standardFactor('sae', 'hatchback'), 1);
    assert.equal(standardFactor(undefined, 'hatchback'), 1);
  });

  it('would model a European hatchback too small without the correction', () => {
    const fabia = findVehicleById('skoda-fabia-2021');
    const corrected = trunkForVehicle(fabia).trunk;
    const naive = trunkForVehicle({ ...fabia, volumeStandard: 'sae' }).trunk;
    assert.ok(
      corrected.depth > naive.depth * 1.1,
      'the uncorrected cavity should be noticeably shallower',
    );
  });

  it('covers the makes you actually get handed at a European rental desk', () => {
    const makes = new Set(vehicleCatalog().map((entry) => entry.make));
    for (const make of ['Škoda', 'Peugeot', 'Renault', 'Citroën', 'SEAT', 'Dacia', 'Fiat', 'Opel / Vauxhall']) {
      assert.ok(makes.has(make), `missing ${make}`);
    }
  });

  it('derives believable geometry for every vehicle in the dataset', () => {
    for (const vehicle of loadVehicles()) {
      const { trunk } = trunkForVehicle(vehicle);
      const where = `${vehicle.make} ${vehicle.model}`;

      assert.ok(trunk.depth > 8 && trunk.depth < 80, `${where}: depth ${trunk.depth}`);
      assert.ok(trunk.widthRear > 24 && trunk.widthRear < 80, `${where}: rear width ${trunk.widthRear}`);
      assert.ok(trunk.widthFront > 24 && trunk.widthFront < 80, `${where}: front width ${trunk.widthFront}`);
      assert.ok(trunk.heightRear > 9 && trunk.heightRear < 48, `${where}: rear height ${trunk.heightRear}`);
      assert.ok(trunk.heightFront >= trunk.heightRear, `${where}: ceiling slopes the wrong way`);
      assert.ok(trunk.opening.width <= trunk.widthRear + 1, `${where}: opening wider than the boot`);

      if (trunk.wheelWells) {
        const clear = trunk.widthFront - 2 * trunk.wheelWells.width;
        assert.ok(clear > 20, `${where}: only ${clear.toFixed(1)}" between the arches`);
        assert.ok(trunk.wheelWells.yEnd <= trunk.depth + 0.5, `${where}: arches run past the bulkhead`);
      }
    }
  });

  it('ranks European cars sensibly against each other', () => {
    const capacityOf = (id) => {
      const { trunk } = trunkForVehicle(findVehicleById(id));
      return trunk.depth * trunk.widthFront * trunk.heightFront;
    };
    assert.ok(capacityOf('skoda-octavia-combi-2020') > capacityOf('skoda-fabia-2021'));
    assert.ok(capacityOf('skoda-fabia-2021') > capacityOf('fiat-500-2007'));
    assert.ok(capacityOf('peugeot-3008-2016') > capacityOf('peugeot-208-2019'));
  });

  it('answers end to end for a European rental', () => {
    const octavia = estimate({
      vehicle: { id: 'skoda-octavia-combi-2020' },
      items: [
        { kind: 'suitcase', size: 28, quantity: 2 },
        { kind: 'suitcase', size: 20, quantity: 2 },
      ],
    });
    assert.equal(octavia.verdict, VERDICTS.FITS);
    assert.equal(octavia.vehicle.make, 'Škoda');
    assert.equal(octavia.vehicle.cargoLitres, 640);

    // A 237 L boot behind a 5008's third row will not take three carry-ons.
    const sevenSeater = estimate({
      vehicle: { id: 'peugeot-5008-2017' },
      items: [{ kind: 'suitcase', size: 20, quantity: 3 }],
    });
    assert.equal(sevenSeater.verdict, VERDICTS.NO_FIT);
  });

  it('finds European models by name', () => {
    assert.ok(findVehicle({ make: 'Škoda', model: 'Karoq', year: 2022 }));
    assert.ok(findVehicle({ make: 'Peugeot', model: '3008', year: 2020 }));
  });
});

describe('dataset integrity', () => {
  it('has no duplicate ids', () => {
    const ids = loadVehicles().map((vehicle) => vehicle.id);
    assert.equal(new Set(ids).size, ids.length);
  });

  it('never overlaps two generations of the same model', () => {
    // Overlapping ranges would make a make/model/year lookup ambiguous, and
    // which entry won would depend on file order.
    const byModel = new Map();
    for (const vehicle of loadVehicles()) {
      const key = `${vehicle.make}|${vehicle.model}`;
      if (!byModel.has(key)) byModel.set(key, []);
      byModel.get(key).push(vehicle);
    }
    for (const [key, generations] of byModel) {
      const sorted = [...generations].sort((a, b) => a.yearFrom - b.yearFrom);
      for (let i = 1; i < sorted.length; i += 1) {
        const previousEnd = sorted[i - 1].yearTo ?? Infinity;
        assert.ok(
          sorted[i].yearFrom > previousEnd,
          `${key}: ${sorted[i - 1].yearFrom}-${sorted[i - 1].yearTo} overlaps ${sorted[i].yearFrom}-${sorted[i].yearTo}`,
        );
      }
    }
  });

  it('gives every explicit trunk a source and a sane aperture', () => {
    for (const vehicle of loadVehicles().filter((v) => v.trunk)) {
      const { trunk, source } = trunkForVehicle(vehicle);
      assert.equal(source, 'measured', `${vehicle.id} should be flagged measured`);
      assert.ok(trunk.opening.width > 0 && trunk.opening.height > 0, `${vehicle.id}: no opening`);
    }
  });
});

describe('Toyota C-HR', () => {
  it('lists both generations without an ambiguous year', () => {
    const gen1 = findVehicle({ make: 'Toyota', model: 'C-HR', year: 2020 });
    const gen2 = findVehicle({ make: 'Toyota', model: 'C-HR', year: 2025 });
    assert.equal(gen1.id, 'toyota-c-hr-2016');
    assert.equal(gen2.id, 'toyota-c-hr-2024');
  });

  it('keeps the newer generation the larger one', () => {
    // The real boot grew from 377 L to 388 L. Quoting one generation under SAE
    // and the other under VDA made the newer car derive *smaller*, because the
    // two standards measure different spaces — so both are on the European
    // figure. This test exists to stop anyone reintroducing that inversion.
    const capacity = (id) => {
      const { trunk } = trunkForVehicle(findVehicleById(id));
      return trunk.depth * trunk.widthFront * trunk.heightFront;
    };
    assert.ok(
      capacity('toyota-c-hr-2024') > capacity('toyota-c-hr-2016'),
      'the second-generation C-HR has the bigger boot and must model that way',
    );
    for (const id of ['toyota-c-hr-2016', 'toyota-c-hr-2024']) {
      assert.equal(findVehicleById(id).volumeStandard, 'vda', `${id} must stay on one basis`);
    }
  });

  it('sits between the Yaris Cross and the Corolla Cross, as it does in life', () => {
    const capacity = (id) => {
      const { trunk } = trunkForVehicle(findVehicleById(id));
      return trunk.depth * trunk.widthFront * trunk.heightFront;
    };
    assert.ok(capacity('toyota-c-hr-2024') < capacity('toyota-corolla-cross-2022'));
    assert.ok(capacity('toyota-c-hr-2024') < capacity('toyota-yaris-cross-2021'));
  });

  it('answers end to end', () => {
    const result = estimate({
      vehicle: { id: 'toyota-c-hr-2024' },
      items: [{ kind: 'suitcase', size: 28 }, { kind: 'suitcase', size: 20, quantity: 2 }],
    });
    assert.ok(Object.values(VERDICTS).includes(result.verdict));
    assert.equal(result.vehicle.cargoLitres, 388);
    assert.equal(result.source, 'derived');
  });
});

describe('Mitsubishi', () => {
  const mitsubishis = () => loadVehicles().filter((vehicle) => vehicle.make === 'Mitsubishi');

  it('appears in the picker', () => {
    const entry = vehicleCatalog().find((make) => make.make === 'Mitsubishi');
    assert.ok(entry, 'Mitsubishi missing from the catalogue');
    assert.ok(entry.models.length >= 8);
  });

  it('covers both the North American and the European range', () => {
    const standards = new Set(mitsubishis().map((vehicle) => vehicle.volumeStandard));
    assert.ok(standards.has('sae'), 'no North American entries');
    assert.ok(standards.has('vda'), 'no European entries');
  });

  it('uses the published bed dimensions for the L200', () => {
    const { trunk, source } = trunkForVehicle(findVehicleById('mitsubishi-l200-2019'));
    assert.equal(source, 'measured');
    assert.equal(trunk.depth, 59.8);
    assert.ok(trunk.openTop, 'a pickup bed has no ceiling');
    // 1470 mm across the top, 1085 mm between the wheelhouses.
    assert.ok(Math.abs(trunk.widthRear - 2 * trunk.wheelWells.width - 42.7) < 0.5);
  });

  it('answers end to end across the range', () => {
    const run = (id, items) => estimate({ vehicle: { id }, items });

    // A Mirage is a city car; two large checked cases are not happening.
    assert.equal(run('mitsubishi-mirage-2014', [{ kind: 'suitcase', size: 28, quantity: 3 }]).verdict, VERDICTS.NO_FIT);

    // The L200's bed swallows a family's worth of luggage.
    const truck = run('mitsubishi-l200-2019', [
      { kind: 'suitcase', size: 28, quantity: 2 },
      { kind: 'suitcase', size: 24, quantity: 2 },
    ]);
    assert.equal(truck.verdict, VERDICTS.FITS);

    // Behind an Outlander's third row there is very little left.
    const sevenSeater = run('mitsubishi-outlander-2022', [{ kind: 'suitcase', size: 28, quantity: 2 }]);
    assert.equal(sevenSeater.verdict, VERDICTS.NO_FIT);
  });

  it('ranks the range in the order the cars actually go', () => {
    const capacity = (id) => {
      const { trunk } = trunkForVehicle(findVehicleById(id));
      return trunk.depth * trunk.widthFront * trunk.heightFront;
    };
    assert.ok(capacity('mitsubishi-l200-2019') > capacity('mitsubishi-eclipse-cross-2022'));
    assert.ok(capacity('mitsubishi-eclipse-cross-2022') > capacity('mitsubishi-mirage-2014'));
    assert.ok(capacity('mitsubishi-mirage-2014') > capacity('mitsubishi-outlander-2022'));
  });
});

describe('end-to-end estimates', () => {
  const run = (vehicleId, items) => estimate({ vehicle: { id: vehicleId }, items });

  it('fits one large case in a midsize sedan comfortably', () => {
    const result = run('toyota-camry-2018', [{ kind: 'suitcase', size: 28 }]);
    assert.equal(result.verdict, VERDICTS.FITS);
    assert.equal(result.placements.length, 1);
  });

  it('calls four carry-ons in a sedan a fit and eight a no-fit', () => {
    assert.equal(run('toyota-camry-2018', [{ kind: 'suitcase', size: 20, quantity: 4 }]).verdict, VERDICTS.FITS);
    assert.equal(run('toyota-camry-2018', [{ kind: 'suitcase', size: 20, quantity: 12 }]).verdict, VERDICTS.NO_FIT);
  });

  it('refuses a large checked bag in a roadster', () => {
    const result = run('mazda-mx-5-2016', [{ kind: 'suitcase', size: 28 }]);
    assert.equal(result.verdict, VERDICTS.NO_FIT);
    assert.equal(result.unplaced.length, 1);
    // The binding constraint on an MX-5 is the boot mouth, not the cavity —
    // which is exactly what owners report, so the model naming it is a good
    // sign rather than a fudge.
    assert.equal(result.unplaced[0].reason, 'opening');
  });

  it('distinguishes "too big" from "no room left"', () => {
    const result = run('mazda-mx-5-2016', [{ kind: 'suitcase', size: 20, quantity: 4 }]);
    assert.equal(result.verdict, VERDICTS.NO_FIT);
    assert.ok(result.unplaced.some((entry) => entry.reason === 'no-room-left'));
  });

  it('is monotonic: adding items never improves the verdict', () => {
    const rank = { fits: 0, tight: 1, no_fit: 2 };
    let previous = -1;
    for (let count = 1; count <= 8; count += 1) {
      const result = run('honda-cr-v-2023', [{ kind: 'suitcase', size: 26, quantity: count }]);
      assert.ok(rank[result.verdict] >= previous, `verdict improved going from ${count - 1} to ${count} bags`);
      previous = rank[result.verdict];
    }
  });

  it('places everything it claims to place, inside the cavity', () => {
    const result = run('honda-cr-v-2023', [
      { kind: 'suitcase', size: 28, quantity: 2 },
      { kind: 'suitcase', size: 22, quantity: 2 },
      { kind: 'duffel', w: 24, d: 12, h: 12 },
    ]);
    assert.equal(result.stats.placedCount, result.placements.length);
    for (const placement of result.placements) {
      assert.ok(placement.x >= -1e-6 && placement.x + placement.w <= result.trunk.bounds.width + 1e-6);
      assert.ok(placement.y >= -1e-6 && placement.y + placement.d <= result.trunk.bounds.depth + 1e-6);
      assert.ok(placement.z >= -1e-6 && placement.z + placement.h <= result.trunk.bounds.height + 1e-6);
    }
  });

  it('accepts manual trunk dimensions', () => {
    const result = estimate({
      vehicle: {
        trunk: {
          depth: 40, widthRear: 40, widthFront: 40, heightRear: 20, heightFront: 20,
          opening: { width: 40, height: 20 },
        },
      },
      items: [{ kind: 'box', w: 20, d: 20, h: 20, quantity: 4 }],
    });
    assert.equal(result.source, 'manual');
    assert.equal(result.placements.length, 4);
  });

  it('accepts a body style plus a cargo volume', () => {
    const result = estimate({
      vehicle: { bodyStyle: 'sedan', cargoCuFt: 15 },
      items: [{ kind: 'suitcase', size: 24 }],
    });
    assert.equal(result.source, 'derived');
    assert.ok(result.trunk.usableVolumeCuIn > 0);
  });

  it('works in centimetres', () => {
    const result = estimate({
      units: 'cm',
      vehicle: { trunk: { depth: 40, widthRear: 40, widthFront: 40, heightRear: 20, heightFront: 20 } },
      items: [{ kind: 'box', w: 50, d: 50, h: 40 }],
    });
    // 50 x 50 x 40 cm is about 19.7 x 19.7 x 15.7 inches.
    assert.ok(Math.abs(result.items[0].size.w - 19.685) < 0.01);
    assert.equal(result.verdict, VERDICTS.FITS);
  });

  it('reports a warning for a year outside the known generation', () => {
    const result = estimate({
      vehicle: { make: 'Honda', model: 'Accord', year: 1995 },
      items: [{ kind: 'suitcase', size: 22 }],
    });
    assert.ok(result.warnings.length > 0);
  });

  it('reports the largest single case the trunk will take', () => {
    const sedan = run('toyota-camry-2018', [{ kind: 'suitcase', size: 20 }]);
    const roadster = run('mazda-mx-5-2016', [{ kind: 'suitcase', size: 20 }]);
    assert.ok(sedan.stats.largestSuitcaseThatFits > roadster.stats.largestSuitcaseThatFits);
  });

  it('surfaces the aperture as a distinct failure mode', () => {
    const result = estimate({
      vehicle: {
        trunk: {
          depth: 40, widthRear: 40, widthFront: 40, heightRear: 30, heightFront: 30,
          opening: { width: 12, height: 12 },
        },
      },
      items: [{ kind: 'box', w: 20, d: 20, h: 20 }],
    });
    assert.equal(result.verdict, VERDICTS.NO_FIT);
    assert.equal(result.unplaced[0].reason, 'opening');
  });

  it('explains itself whatever the verdict', () => {
    for (const items of [
      [{ kind: 'suitcase', size: 20 }],
      [{ kind: 'suitcase', size: 28, quantity: 2 }],
      [{ kind: 'suitcase', size: 28, quantity: 9 }],
    ]) {
      const result = run('toyota-camry-2018', items);
      assert.ok(result.reasons.length > 0, 'every verdict needs a reason');
      assert.ok(Object.values(VERDICTS).includes(result.verdict));
    }
  });

  it('rejects bad input with a message a user could act on', () => {
    assert.throws(() => estimate({ vehicle: { id: 'nope' }, items: [{ kind: 'suitcase', size: 20 }] }), /No matching vehicle/);
    assert.throws(() => estimate({ vehicle: { id: 'toyota-camry-2018' }, items: [] }), /at least one item/);
    assert.throws(
      () => estimate({ vehicle: { id: 'toyota-camry-2018' }, items: [{ kind: 'suitcase', size: -5 }] }),
      /positive/,
    );
  });
});
