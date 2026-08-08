# FitsThisCar

Will your suitcases fit in that car's boot? Enter the bags, pick the car, get one of three
answers — **fits**, **tight**, or **won't fit** — plus the packing arrangement it found, in 3D and
as three orthographic plans.

```
npm start          # http://localhost:3000
npm test           # 77 tests, no dependencies
```

There are no dependencies. Node 20+ and a browser is the whole toolchain.

---

## What it does

**Enter bags the way you think about them.** The primary input is the number printed on the
suitcase — "a 28 inch" — not three measurements. The catalogue in `src/luggage.js` maps a nominal
size to representative real dimensions and interpolates for sizes it does not list. Because a
20" spinner is not 20" tall once it is standing on its wheels with the handle retracted, there is
a toggle for whether to include the wheels and handle housing; it is on by default, since that is
the box the trunk actually has to swallow.

Other shapes are available where they matter — boxes, soft duffels, cylinders, spheres — along with
presets for the things that actually cause trouble: strollers, golf bags, car seats, pet crates.

**Pick the car three ways.** By make/model/year from the bundled dataset — 139 vehicles across 29
makes, covering both North American and European rental fleets — by body style plus a cargo volume
from the brochure; or by typing in your own measurements, which is always the most accurate option.

**Get a verdict with a reason.** Never a bare yes/no — every answer says which constraint decided
it, and a "won't fit" distinguishes *this bag is too big for the car* from *everything fits
individually, you are one bag over capacity*, because those call for completely different responses.

---

## How it decides

### The trunk is not a box

Modelling a boot as a cuboid is the single biggest source of error in luggage calculators, and it
fails in the direction that matters: it says yes when the answer is no. Real trunks taper, have
wheel arches intruding from both sides, have a lid that slopes down toward the back, and — the one
everybody forgets — have an **opening that is smaller than the space behind it**.

So `src/trunk.js` describes the cavity parametrically (taper, arches, sloping ceiling, aperture) and
rasterises it into a voxel grid with a 3D prefix sum over it. That answers "is this box entirely
inside the cavity?" in constant time, which is what makes an exhaustive placement search affordable
on an awkward shape.

Rounding is one-directional throughout. A voxel counts as usable only if the whole voxel is inside
the cavity, and an item's footprint is expanded outward to voxel boundaries before testing. The
engine therefore slightly under-reports capacity and will not tell you something fits when it does
not — the correct error direction when you are in a car park with a flight to catch.

The aperture is checked separately, before packing. An item that cannot present any face to the
opening is rejected outright, since no arrangement of the others can rescue it. On an MX-5 this is
what actually decides the answer, and the tool says so.

### Where the trunk dimensions come from

**This is the weakest link and the README should say so plainly.** Manufacturers publish cargo
volume in cubic feet and essentially never publish the linear dimensions of the cavity, which is
exactly what this tool needs. So for all but a handful of vehicles the dimensions are
*reconstructed*:

1. Start from a hand-authored template for the body style — a reference sedan boot, a reference
   compact-SUV load bay — complete with taper and wheel arches (`BODY_STYLE_TEMPLATES`).
2. Scale it so its volume matches the published figure.

Step 2 does not scale uniformly. Cars vary far more in cargo *depth* than in cargo *width*: every
mainstream car is about the same distance across between the rear wheels whatever its boot volume.
The scale factor is split across the axes with most of it going to depth and least to width, using
exponents that sum to 1 so volume scales exactly and a single pass hits the target.

There is also a `volumeFactor` per body style, because published cargo volume and geometric cavity
volume are **not the same quantity**. SAE J1100 measures an enclosed boot by how many standard
luggage blocks fit inside it, which necessarily comes out below the raw volume of the space — you
cannot tile a tapered cavity with rectangular blocks. Open load bays behind a hatch are measured to
the roof and come out much closer to geometric. Ignoring this makes every sedan model come out
roughly a hand's width too narrow, which is precisely the margin that decides whether two large
cases go in side by side.

Every derived trunk is flagged `source: "derived"` and the UI says so on every result. Pickup beds
are the exception: bed length, width, wheelhouse spacing and depth *are* published, so those entries
carry measured dimensions and are flagged `source: "measured"`.

If the answer matters, measure your own car and use the manual mode. Fifteen minutes with a tape
measure beats any reconstruction.

### Litres are not cubic feet, and the difference is not just arithmetic

European makers quote boot capacity in **litres to VDA 200-001**; North American makers quote **cubic
feet to SAE J1100**. Converting between the units is trivial and converting between the *standards*
is not, because for anything with a tailgate they measure different spaces: the VDA figure is taken
with the seats up and the load **to the parcel shelf**, while the American figure for the same class
of car usually goes to the roof.

Feed a VDA litre figure straight into a template calibrated on the American basis and every European
hatchback comes out about a third too small — silently. So each vehicle carries a `volumeStandard`,
and `STANDARD_FACTORS` corrects for the basis before the geometry is derived.

The hatchback correction is anchored on the one car that appears in both datasets: the VW Golf is
380 L under VDA and 17.4 cu ft under SAE, a ratio of 1.30. The estate and SUV factors are scaled
down from that by geometry — a tall, square load bay has proportionally less space above the load
cover than a hatchback's sloping tail. Behind the third row of a seven-seater there is usually no
cover in play, so the figure is already close to the whole cavity. A saloon needs no correction at
all: its boot is a sealed box and both standards block-measure the same space.

There is a test for this that is worth knowing about. The Škoda Fabia also has a 380 L boot, and it
reaches the engine through the European route while the Golf reaches it through the American one.
The two must land on the same geometry, and `engine.test.js` asserts they agree to within 5% on
every axis. That is the test that fails if anyone retunes the factors.

The UI shows each car's volume in the units its maker published — litres for a Peugeot, cubic feet
for a Chevrolet — which is both what you will recognise from the brochure and a visible cue that the
two figures are not measured alike.

### The packing algorithm

3D bin packing with rotations is NP-hard, and with a tapered container plus wheel arches there is no
clean exact formulation worth writing. What people need is not the provably optimal packing but a
trustworthy yes/no, so `src/packer.js` uses:

> deepest-bottom-left placement with gravity, over all axis-aligned orientations, searched
> exhaustively over a candidate grid, repeated across several item orderings

Two things make it affordable:

- **Container containment** is O(1) via the voxel prefix sum, so an awkward cavity costs no more
  than a box would.
- **Item-to-item collision** is exact continuous AABB overlap against the handful of already-placed
  boxes. Items pack flush against each other with no voxel rounding between them; only the cavity
  walls are quantised, and always inward.

Candidate origins come from a coarse regular grid, the faces of everything already placed (so new
items land flush against old ones), and the cavity walls including the inboard face of each wheel
arch and the centreline — for anything wide enough to touch both arches, dead centre is the only
position that works and it is rarely on a grid line.

Each candidate is then dropped down its column until it rests on the floor, on another item, or on a
ledge such as a wheel arch. Nothing floats; there is a test for it.

Several item orderings are tried (largest first, longest first, largest footprint, tallest, rigid
first, then seeded shuffles) and the best result kept. The RNG is seeded, so the same request always
produces the same picture.

Soft-sided bags get a second pass: if something did not fit at its stated size, duffels and
backpacks are squeezed by up to 10–16% and the search runs again. Needing that pass is itself a
signal, and it downgrades the verdict to "tight".

### fits / tight / won't fit

"Won't fit" is easy: something could not be placed.

The interesting question is where the line between *fits* and *tight* goes, and volume ratio is a
poor proxy — a boot can be 45% full and unable to take one more bag, or 75% full of neatly
interlocking cases with room to spare. So the primary test is a **margin re-pack**: after finding a
packing at the stated sizes, try again with every item grown by an inch in each direction.

- Survives the margin re-pack → **fits**.
- Only works at exactly the stated sizes → **tight**.

That is the honest line, because neither the inputs nor the trunk model are accurate to better than
an inch. Compression having been needed, filling over 72% of the cavity, or stacking to within an
inch of the parcel shelf also force "tight".

---

## Known limits

These are deliberate, and the UI states each one where it applies rather than quietly being wrong:

- **Axis-aligned only.** The packer will not find the corner-to-corner placements that rescue long
  thin items. When an item's longest dimension beats every straight run in the trunk but is shorter
  than the floor diagonal, the result says so explicitly instead of a flat "won't fit" — this is the
  golf-bag case, and it is common.
- **Curved shapes are bounded by prisms.** A cylinder is packed as the box that encloses it, which
  slightly under-reports how much you can really cram in.
- **Most trunk dimensions are reconstructed, not measured.** See above.
- **City cars are the least reliable class.** The width scaling deliberately holds cargo width nearly
  constant, which is true from the C-segment upward but overstates it for A-segment cars like the
  Fiat 500 and Kia Picanto. Their derived boots may be an inch or two wide.
- **VDA corrections rest on a single calibration point**, and the true ratio varies more than that
  point suggests. The Golf anchors it at 1.30, but the same comparison on a subcompact runs nearer
  1.5–2.0: the space above the parcel shelf is proportionally larger in a small tall car, and the
  American figure for those is quoted generously. Expect European superminis to be modelled on the
  conservative side. Where one car is sold under different names in the two regions it is listed
  once, under both names, rather than twice with figures that would disagree.
- **Rear seats are assumed up**, in whatever configuration the published cargo figure assumes. Each
  vehicle carries a `cargoBasis` string saying which.
- **The engine is synchronous**, with a hard time budget per request. Fine for the intended use;
  a busy deployment would want it in a worker.

---

## Layout

```
src/units.js      length parsing and unit conversion; everything internal is inches
src/luggage.js    nominal suitcase size -> real dimensions
src/shapes.js     item normalisation, orientations, compressibility
src/trunk.js      parametric cavity, voxel grid, prefix sum, aperture test
src/vehicles.js   vehicle lookup and geometry reconstruction
src/packer.js     the placement search
src/estimate.js   orchestration, verdict, suggestions
data/vehicles.json  the whole database, 139 vehicles — corrections welcome
server/index.js   dependency-free HTTP server, static files + JSON API
public/           the interface; viewer.js is a from-scratch canvas renderer
test/engine.test.js  the estimator, the dataset and the geometry derivation
test/viewer.test.js  orbit-control direction, projected through the real camera
```

## API

```http
POST /api/estimate
{
  "units": "in",
  "vehicle": { "id": "toyota-camry-2018", "year": 2021 },
  "items": [
    { "kind": "suitcase", "size": 28, "quantity": 2 },
    { "kind": "suitcase", "size": 20, "quantity": 2 }
  ]
}
```

`vehicle` also accepts `{make, model, year}`, `{bodyStyle, cargoCuFt}`, or `{trunk: {...}}` with
explicit dimensions. Items accept `kind` of `suitcase`, `box`, `duffel`, `cylinder` or `sphere`;
suitcases take either a nominal `size` or explicit `w`/`d`/`h`. Set `units: "cm"` and every bare
number is read as centimetres — except a suitcase's nominal `size`, which stays in inches because
that is a product name, not a measurement.

The response carries the verdict, the reasons behind it, every placement with its position and
orientation, per-item explanations for anything that did not fit, and the trunk geometry used.

`GET /api/meta` returns the vehicle catalogue, body styles, luggage sizes and item presets.
`GET /api/vehicles/:id` returns one vehicle's resolved trunk geometry.

## Adding vehicles

`data/vehicles.json` is the entire database. A new entry needs a make, model, generation year range,
body style and published cargo volume; the geometry follows.

Give the volume in whatever unit its maker publishes: `cargoCuFt` for a North American figure, or
`cargoLitres` plus `"volumeStandard": "vda"` for a European one. Getting that flag right matters more
than it looks — see the section above.

If you have measured a car, add a `trunk` block with the real dimensions and `"source": "measured"`.
That always wins over the reconstruction.
