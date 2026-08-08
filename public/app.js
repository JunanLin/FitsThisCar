/**
 * UI controller.
 *
 * Plain modules, no framework. The state is small enough — a car, a list of
 * item rows, a unit preference — that a framework would be scaffolding around
 * an object literal.
 *
 * One deliberate asymmetry to note: every other length in the UI follows the
 * in/cm toggle, but a suitcase's *nominal size* does not. "A 28 inch case" is a
 * product name the whole world uses in inches, including in metric countries,
 * so converting it to 71 would be actively unhelpful.
 */

import { attachOrbit, colourFor, render3d, renderProjection } from './viewer.js';

const state = {
  units: 'in',
  mode: 'lookup',
  meta: null,
  items: [],
  result: null,
  camera: { azimuth: -0.72, elevation: 0.46, zoom: 1.8 },
  nextItemId: 1,
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

/* ------------------------------------------------------------- item rows */

const KIND_OPTIONS = [
  { value: 'suitcase-size', label: 'Suitcase (by size)' },
  { value: 'suitcase', label: 'Suitcase (own measurements)' },
  { value: 'box', label: 'Box / hard case' },
  { value: 'duffel', label: 'Duffel / soft bag' },
  { value: 'cylinder', label: 'Cylinder' },
  { value: 'sphere', label: 'Sphere' },
];

function makeItem(overrides = {}) {
  return {
    id: `item-${state.nextItemId++}`,
    kind: 'suitcase-size',
    size: 28,
    includeWheels: true,
    w: 24,
    d: 14,
    h: 16,
    diameter: 12,
    length: 30,
    quantity: 1,
    keepUpright: false,
    label: '',
    ...overrides,
  };
}

function itemRowTemplate(item, index) {
  const [colour] = colourFor(item.id, state.items.map((entry) => entry.id));
  const row = document.createElement('div');
  row.className = 'item';
  row.dataset.id = item.id;
  row.style.setProperty('--item-colour', colour);

  const kindOptions = KIND_OPTIONS.map(
    (option) => `<option value="${option.value}"${option.value === item.kind ? ' selected' : ''}>${option.label}</option>`,
  ).join('');

  row.innerHTML = `
    <div class="item__top">
      <label class="field">
        <span>Item ${index + 1}</span>
        <select data-bind="kind">${kindOptions}</select>
      </label>
      <label class="field field--narrow">
        <span>Qty</span>
        <input data-bind="quantity" type="number" min="1" max="20" step="1" value="${item.quantity}" />
      </label>
      <button type="button" class="item__remove" data-action="remove" aria-label="Remove item ${index + 1}">×</button>
    </div>
    <div class="item__dims" data-role="dims"></div>
    <div class="item__foot">
      <label class="checkbox">
        <input data-bind="keepUpright" type="checkbox"${item.keepUpright ? ' checked' : ''} />
        <span>Must stay upright</span>
      </label>
      <span class="item__derived" data-role="derived"></span>
    </div>
  `;

  row.querySelector('[data-role="dims"]').innerHTML = dimsMarkup(item);
  return row;
}

function dimsMarkup(item) {
  const unit = state.units;
  if (item.kind === 'suitcase-size') {
    return `
      <label class="field field--narrow">
        <span>Size (inches on the bag)</span>
        <input data-bind="size" type="number" min="12" max="36" step="1" value="${item.size}" list="suitcase-sizes" />
      </label>
      <label class="checkbox" style="align-self:flex-end;padding-bottom:8px">
        <input data-bind="includeWheels" type="checkbox"${item.includeWheels ? ' checked' : ''} />
        <span>Add wheels &amp; handle</span>
      </label>
    `;
  }
  if (item.kind === 'cylinder') {
    return `
      <label class="field field--narrow"><span>Diameter <em>${unit}</em></span>
        <input data-bind="diameter" type="number" min="1" step="0.5" value="${item.diameter}" /></label>
      <label class="field field--narrow"><span>Length <em>${unit}</em></span>
        <input data-bind="length" type="number" min="1" step="0.5" value="${item.length}" /></label>
    `;
  }
  if (item.kind === 'sphere') {
    return `
      <label class="field field--narrow"><span>Diameter <em>${unit}</em></span>
        <input data-bind="diameter" type="number" min="1" step="0.5" value="${item.diameter}" /></label>
    `;
  }
  return `
    <label class="field field--narrow"><span>Width <em>${unit}</em></span>
      <input data-bind="w" type="number" min="1" step="0.5" value="${item.w}" /></label>
    <label class="field field--narrow"><span>Depth <em>${unit}</em></span>
      <input data-bind="d" type="number" min="1" step="0.5" value="${item.d}" /></label>
    <label class="field field--narrow"><span>Height <em>${unit}</em></span>
      <input data-bind="h" type="number" min="1" step="0.5" value="${item.h}" /></label>
  `;
}

function renderItems() {
  const container = $('#items');
  container.innerHTML = '';
  state.items.forEach((item, index) => container.append(itemRowTemplate(item, index)));
  updateDerivedLabels();
}

/** Show the implied box dimensions for a suitcase entered only by its size. */
function updateDerivedLabels() {
  for (const item of state.items) {
    const row = $(`.item[data-id="${item.id}"]`);
    if (!row) continue;
    const target = row.querySelector('[data-role="derived"]');
    if (item.kind === 'suitcase-size') {
      const dims = suitcaseDimensionsClientSide(item.size, item.includeWheels);
      target.textContent = `≈ ${fmt(dims.height)} × ${fmt(dims.width)} × ${fmt(dims.depth)} ${state.units}`;
    } else {
      target.textContent = '';
    }
  }
}

/**
 * A copy of the server's interpolation, purely so the row can show the implied
 * dimensions as you type. The server remains the authority — this never feeds
 * back into the request, which sends the nominal size and lets the engine
 * expand it.
 */
const CATALOG = [
  [16, 17.5, 12.5, 8.0, 16, 12.0, 7.5],
  [18, 19.5, 13.5, 8.5, 18, 13.0, 8.0],
  [20, 21.5, 14.5, 9.0, 20, 14.0, 8.5],
  [21, 22.5, 15.0, 9.5, 21, 14.5, 9.0],
  [22, 23.5, 15.0, 9.5, 22, 14.5, 9.0],
  [24, 25.5, 17.0, 11.0, 24, 16.5, 10.5],
  [26, 27.5, 18.0, 11.5, 26, 17.5, 11.0],
  [28, 29.5, 19.5, 12.5, 28, 19.0, 12.0],
  [30, 31.5, 20.5, 13.0, 30, 20.0, 12.5],
  [32, 33.5, 21.5, 13.5, 32, 21.0, 13.0],
];

function suitcaseDimensionsClientSide(nominal, includeWheels) {
  const size = Number(nominal) || 20;
  const offset = includeWheels ? 1 : 4;
  let lower = CATALOG[0];
  let upper = CATALOG[1];
  for (let i = 0; i < CATALOG.length - 1; i += 1) {
    if (size >= CATALOG[i][0]) {
      lower = CATALOG[i];
      upper = CATALOG[i + 1];
    }
  }
  if (size > CATALOG[CATALOG.length - 1][0]) {
    lower = CATALOG[CATALOG.length - 2];
    upper = CATALOG[CATALOG.length - 1];
  }
  const span = upper[0] - lower[0];
  const t = span === 0 ? 0 : (size - lower[0]) / span;
  const at = (i) => lower[offset + i] + (upper[offset + i] - lower[offset + i]) * t;
  return { height: at(0), width: at(1), depth: at(2) };
}

/* ---------------------------------------------------------- unit helpers */

const toDisplay = (inches) => (state.units === 'cm' ? inches * 2.54 : inches);
const fmt = (inches, decimals = 1) => {
  const value = toDisplay(inches);
  return (Math.round(value * 10 ** decimals) / 10 ** decimals).toString();
};

/* ------------------------------------------------------- request building */

function buildVehicleBlock() {
  if (state.mode === 'manual') {
    const number = (id) => Number($(`#${id}`).value);
    const wellWidth = number('t-well-w');
    const wellHeight = number('t-well-h');
    const toInches = (value) => (state.units === 'cm' ? value / 2.54 : value);

    const trunk = {
      depth: toInches(number('t-depth')),
      widthRear: toInches(number('t-width-rear')),
      widthFront: toInches(number('t-width-front')),
      heightRear: toInches(number('t-height-rear')),
      heightFront: toInches(number('t-height-front')),
      openTop: $('#t-open-top').checked,
      opening: {
        width: toInches(number('t-open-w')),
        height: toInches(number('t-open-h')),
      },
      label: 'Your measurements',
    };
    if (wellWidth > 0 && wellHeight > 0) {
      trunk.wheelWells = {
        width: toInches(wellWidth),
        height: toInches(wellHeight),
        yStart: toInches(number('t-well-y0')),
        yEnd: toInches(number('t-well-y1')),
      };
    }
    return { trunk };
  }

  if (state.mode === 'volume') {
    return {
      bodyStyle: $('#body-style').value,
      cargoCuFt: Number($('#cargo-cuft').value),
    };
  }

  return { id: $('#model').value, year: Number($('#year').value) || undefined };
}

function buildItemsBlock() {
  return state.items.map((item) => {
    const base = {
      id: item.id,
      quantity: item.quantity,
      keepUpright: item.keepUpright,
    };
    if (item.kind === 'suitcase-size') {
      return { ...base, kind: 'suitcase', size: item.size, includeWheels: item.includeWheels };
    }
    if (item.kind === 'cylinder') {
      return { ...base, kind: 'cylinder', diameter: item.diameter, length: item.length };
    }
    if (item.kind === 'sphere') {
      return { ...base, kind: 'sphere', diameter: item.diameter };
    }
    return { ...base, kind: item.kind, w: item.w, d: item.d, h: item.h, label: item.label || undefined };
  });
}

function buildRequest() {
  return {
    units: state.units,
    vehicle: buildVehicleBlock(),
    items: buildItemsBlock(),
  };
}

/* ------------------------------------------------------------- rendering */

const VERDICT_COPY = {
  fits: { title: 'It fits', badge: 'Fits' },
  tight: { title: 'It fits, but only just', badge: 'Tight' },
  no_fit: { title: "It won't all go in", badge: "Won't fit" },
};

function renderResult(result) {
  state.result = result;
  $('#empty-state').hidden = true;
  $('#results-body').hidden = false;

  const copy = VERDICT_COPY[result.verdict];
  const verdict = $('#verdict');
  verdict.className = `verdict verdict--${result.verdict}`;
  $('#verdict-badge').textContent = copy.badge;
  $('#verdict-title').textContent = copy.title;
  $('#verdict-detail').textContent = result.reasons.join(' ');

  const notes = $('#notes');
  notes.innerHTML = '';
  for (const warning of result.warnings) {
    notes.append(noteElement(warning, 'note--warning'));
  }
  for (const suggestion of result.suggestions) {
    notes.append(noteElement(suggestion));
  }

  renderStats(result);
  renderLegend(result);
  renderUnplaced(result);
  renderTrunkFacts(result);
  redrawViews();
}

function noteElement(text, extraClass = '') {
  const element = document.createElement('p');
  element.className = `note ${extraClass}`.trim();
  element.textContent = text;
  return element;
}

function renderStats(result) {
  const { stats } = result;
  const volumeUnit = state.units === 'cm' ? 'L' : 'cu ft';
  const volume = (cuIn) => (state.units === 'cm' ? cuIn * 0.0163871 : cuIn / 1728);

  const cards = [
    {
      value: `${stats.placedCount} / ${stats.itemCount}`,
      label: 'items placed',
    },
    {
      value: `${Math.round(stats.utilisation * 100)}%`,
      label: 'of the cavity used',
      bar: stats.utilisation,
    },
    {
      value: `${volume(stats.usableVolumeCuIn).toFixed(1)} ${volumeUnit}`,
      label: 'modelled cargo space',
    },
    {
      value: stats.largestSuitcaseThatFits ? `${stats.largestSuitcaseThatFits}"` : '—',
      label: 'largest single case it takes',
    },
  ];

  $('#stats').innerHTML = cards
    .map(
      (card) => `
        <div class="stat">
          <div class="stat__value">${card.value}</div>
          <div class="stat__label">${card.label}</div>
          ${card.bar === undefined ? '' : `<div class="stat__bar"><span style="width:${Math.min(100, card.bar * 100).toFixed(0)}%"></span></div>`}
        </div>`,
    )
    .join('');
}

function renderLegend(result) {
  const order = result.items.map((item) => item.id);
  $('#legend').innerHTML = result.items
    .map((item) => {
      const [colour] = colourFor(item.id, order);
      const placed = result.placements.filter((placement) => placement.itemId === item.id).length;
      const suffix = placed === item.quantity ? '' : ` — ${placed} of ${item.quantity} placed`;
      const dims = `${fmt(item.size.w)} w × ${fmt(item.size.d)} d × ${fmt(item.size.h)} h ${state.units}`;
      return `<span class="legend__item"><span class="legend__swatch" style="background:${colour}"></span>${escapeHtml(item.label)} ×${item.quantity} · ${dims}${suffix}</span>`;
    })
    .join('');
}

function renderUnplaced(result) {
  const card = $('#unplaced-card');
  if (result.unplaced.length === 0) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  $('#unplaced').innerHTML = result.unplaced
    .map((entry) => `<li><strong>${escapeHtml(entry.label)}</strong> — ${escapeHtml(entry.detail)}</li>`)
    .join('');
}

function renderTrunkFacts(result) {
  const { trunk } = result;
  const volumeUnit = state.units === 'cm' ? 'L' : 'cu ft';
  const volume = (cuIn) => (state.units === 'cm' ? cuIn * 0.0163871 : cuIn / 1728);
  const u = state.units;

  const facts = [
    ['Depth', `${fmt(trunk.depth)} ${u}`],
    ['Width (opening → far end)', `${fmt(trunk.widthRear)} → ${fmt(trunk.widthFront)} ${u}`],
    ['Height (opening → far end)', `${fmt(trunk.heightRear)} → ${fmt(trunk.heightFront)} ${u}`],
    ['Opening', `${fmt(trunk.opening.width)} × ${fmt(trunk.opening.height)} ${u}`],
    [
      'Wheel arches',
      trunk.wheelWells
        ? `${fmt(trunk.wheelWells.width)} ${u} each side, ${fmt(trunk.wheelWells.height)} ${u} tall`
        : 'none modelled',
    ],
    ['Modelled volume', `${volume(trunk.usableVolumeCuIn).toFixed(1)} ${volumeUnit}`],
  ];

  $('#trunk-facts').innerHTML = facts
    .map(([term, value]) => `<div><dt>${term}</dt><dd>${value}</dd></div>`)
    .join('');

  const provenance = [];
  if (result.vehicle) {
    provenance.push(
      `${result.vehicle.make} ${result.vehicle.model} — published ${publishedVolume(result.vehicle)} (${result.vehicle.cargoBasis}).`,
    );
  }
  if (result.source === 'derived') {
    provenance.push(
      'Dimensions reconstructed from that published volume, not measured. The modelled volume above is the geometric volume of the cavity, which runs higher than the published figure because both measurement standards count stacked blocks rather than raw space.',
    );
  } else if (result.source === 'measured') {
    provenance.push('Dimensions are the manufacturer-published bed measurements.');
  } else {
    provenance.push('Dimensions as you entered them.');
  }
  if (trunk.notes) provenance.push(trunk.notes);
  $('#trunk-provenance').textContent = provenance.join(' ');
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (character) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]),
  );
}

function redrawViews() {
  if (!state.result) return;
  const scene = {
    trunk: state.result.trunk,
    placements: state.result.placements,
    order: state.result.items.map((item) => item.id),
  };
  render3d($('#canvas-3d'), scene, state.camera);
  renderProjection($('#canvas-top'), scene, 'top');
  renderProjection($('#canvas-side'), scene, 'side');
  renderProjection($('#canvas-rear'), scene, 'rear');
}

/* ------------------------------------------------------------ car pickers */

function populateMakes() {
  const makeSelect = $('#make');
  makeSelect.innerHTML = state.meta.vehicles
    .map((entry) => `<option value="${entry.make}">${entry.make}</option>`)
    .join('');
  populateModels();
}

function populateModels() {
  const make = $('#make').value;
  const entry = state.meta.vehicles.find((candidate) => candidate.make === make);
  const modelSelect = $('#model');
  modelSelect.innerHTML = (entry?.models ?? [])
    .map((model) => {
      const range = model.yearTo === null ? `${model.yearFrom}+` : `${model.yearFrom}–${model.yearTo}`;
      return `<option value="${model.id}">${model.model} (${range})</option>`;
    })
    .join('');
  updateVehicleHint();
}

function selectedModel() {
  const make = $('#make').value;
  const id = $('#model').value;
  const entry = state.meta.vehicles.find((candidate) => candidate.make === make);
  return entry?.models.find((model) => model.id === id) ?? null;
}

/**
 * How this vehicle's maker quotes its boot. European cars are published in
 * litres to VDA and American ones in cubic feet to SAE; showing each in its
 * own currency is both what the reader will recognise from the brochure and a
 * visible cue that the two figures are not measured the same way.
 */
function publishedVolume(vehicle) {
  if (!vehicle) return '';
  return vehicle.volumeStandard === 'vda'
    ? `${vehicle.cargoLitres} L`
    : `${vehicle.cargoCuFt} cu ft`;
}

function updateVehicleHint() {
  const model = selectedModel();
  if (!model) {
    $('#vehicle-hint').textContent = '';
    return;
  }
  const yearInput = $('#year');
  const current = Number(yearInput.value);
  const upper = model.yearTo ?? new Date().getFullYear();
  if (!current || current < model.yearFrom || current > upper) {
    yearInput.value = String(Math.min(upper, Math.max(model.yearFrom, current || upper)));
  }
  $('#vehicle-hint').textContent = `Published cargo volume ${publishedVolume(model)} (${model.cargoBasis}).`;
}

/* --------------------------------------------------------- shareable link */

function encodeState() {
  const payload = {
    u: state.units,
    m: state.mode,
    v: buildVehicleBlock(),
    i: state.items,
  };
  return btoa(encodeURIComponent(JSON.stringify(payload))).replace(/=+$/, '');
}

function restoreState() {
  const hash = location.hash.replace(/^#s=/, '');
  if (!hash) return false;
  try {
    const payload = JSON.parse(decodeURIComponent(atob(hash)));
    state.units = payload.u === 'cm' ? 'cm' : 'in';
    state.mode = payload.m || 'lookup';
    state.items = (payload.i || []).map((item) => makeItem(item));
    if (state.mode === 'lookup' && payload.v?.id) {
      const owner = state.meta.vehicles.find((entry) =>
        entry.models.some((model) => model.id === payload.v.id),
      );
      if (owner) {
        $('#make').value = owner.make;
        populateModels();
        $('#model').value = payload.v.id;
        if (payload.v.year) $('#year').value = payload.v.year;
      }
    }
    if (state.mode === 'volume' && payload.v?.bodyStyle) {
      $('#body-style').value = payload.v.bodyStyle;
      $('#cargo-cuft').value = payload.v.cargoCuFt;
    }
    return state.items.length > 0;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ wiring */

function setMode(mode) {
  state.mode = mode;
  $$('.mode-switch__option').forEach((button) =>
    button.classList.toggle('is-active', button.dataset.mode === mode),
  );
  $$('.mode-panel').forEach((panel) =>
    panel.classList.toggle('is-hidden', panel.dataset.panel !== mode),
  );
}

function setUnits(units) {
  state.units = units;
  $$('.unit-toggle').forEach((button) =>
    button.classList.toggle('is-active', button.dataset.units === units),
  );
  $$('.unit-label').forEach((label) => {
    label.textContent = units;
  });
  renderItems();
  if (state.result) renderResult(state.result);
}

function setView(view) {
  $$('.view-switch__option').forEach((button) =>
    button.classList.toggle('is-active', button.dataset.view === view),
  );
  $$('[data-view-panel]').forEach((panel) =>
    panel.classList.toggle('is-hidden', panel.dataset.viewPanel !== view),
  );
  redrawViews();
}

function bindItemEvents() {
  const container = $('#items');

  container.addEventListener('input', (event) => {
    const row = event.target.closest('.item');
    if (!row) return;
    const item = state.items.find((candidate) => candidate.id === row.dataset.id);
    const bind = event.target.dataset.bind;
    if (!item || !bind) return;

    if (event.target.type === 'checkbox') item[bind] = event.target.checked;
    else if (event.target.type === 'number') item[bind] = Number(event.target.value);
    else item[bind] = event.target.value;

    if (bind === 'kind') {
      row.querySelector('[data-role="dims"]').innerHTML = dimsMarkup(item);
    }
    updateDerivedLabels();
  });

  container.addEventListener('change', (event) => {
    if (event.target.dataset.bind === 'kind') {
      const row = event.target.closest('.item');
      const item = state.items.find((candidate) => candidate.id === row.dataset.id);
      item.kind = event.target.value;
      row.querySelector('[data-role="dims"]').innerHTML = dimsMarkup(item);
      updateDerivedLabels();
    }
  });

  container.addEventListener('click', (event) => {
    if (event.target.dataset.action !== 'remove') return;
    const row = event.target.closest('.item');
    state.items = state.items.filter((candidate) => candidate.id !== row.dataset.id);
    if (state.items.length === 0) state.items.push(makeItem());
    renderItems();
  });
}

async function submit(event) {
  event.preventDefault();
  const button = $('#submit');
  const error = $('#form-error');
  error.hidden = true;
  button.disabled = true;
  button.textContent = 'Working…';

  try {
    const response = await fetch('/api/estimate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(buildRequest()),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Something went wrong.');
    renderResult(payload);
    history.replaceState(null, '', `#s=${encodeState()}`);
  } catch (problem) {
    error.textContent = problem.message;
    error.hidden = false;
  } finally {
    button.disabled = false;
    button.textContent = 'Check it fits';
  }
}

async function init() {
  state.meta = await (await fetch('/api/meta')).json();

  $('#body-style').innerHTML = state.meta.bodyStyles
    .map((style) => `<option value="${style.key}">${style.label}</option>`)
    .join('');
  $('#body-style').value = 'sedan';

  $('#preset-picker').innerHTML =
    '<option value="">Add something else…</option>' +
    state.meta.itemPresets
      .map((preset) => `<option value="${preset.key}">${preset.label}</option>`)
      .join('');

  const sizes = document.createElement('datalist');
  sizes.id = 'suitcase-sizes';
  sizes.innerHTML = state.meta.luggageSizes
    .map((size) => `<option value="${size.nominal}">${size.label}</option>`)
    .join('');
  document.body.append(sizes);

  populateMakes();
  $('#make').value = 'Toyota';
  populateModels();

  const restored = restoreState();
  if (!restored) {
    state.items = [makeItem({ size: 28, quantity: 2 }), makeItem({ size: 20, quantity: 2 })];
  }
  setUnits(state.units);
  setMode(state.mode);
  renderItems();

  $('#make').addEventListener('change', populateModels);
  $('#model').addEventListener('change', updateVehicleHint);
  $('#estimate-form').addEventListener('submit', submit);
  $('#add-item').addEventListener('click', () => {
    state.items.push(makeItem());
    renderItems();
  });

  $('#preset-picker').addEventListener('change', (event) => {
    const preset = state.meta.itemPresets.find((candidate) => candidate.key === event.target.value);
    if (!preset) return;
    // Presets are authored in inches; convert if the user is working in cm.
    const convert = (value) => (state.units === 'cm' ? Math.round(value * 2.54 * 10) / 10 : value);
    state.items.push(
      makeItem({
        kind: preset.kind === 'duffel' ? 'duffel' : 'box',
        w: convert(preset.w),
        d: convert(preset.d),
        h: convert(preset.h),
        label: preset.label,
      }),
    );
    event.target.value = '';
    renderItems();
  });

  $$('.quick-add button').forEach((button) =>
    button.addEventListener('click', () => {
      state.items.push(makeItem({ kind: 'suitcase-size', size: Number(button.dataset.quick) }));
      renderItems();
    }),
  );

  $$('.mode-switch__option').forEach((button) =>
    button.addEventListener('click', () => setMode(button.dataset.mode)),
  );
  $$('.unit-toggle').forEach((button) =>
    button.addEventListener('click', () => setUnits(button.dataset.units)),
  );
  $$('.view-switch__option').forEach((button) =>
    button.addEventListener('click', () => setView(button.dataset.view)),
  );

  $('#share').addEventListener('click', async () => {
    const url = `${location.origin}${location.pathname}#s=${encodeState()}`;
    try {
      await navigator.clipboard.writeText(url);
      $('#share').textContent = 'Copied';
      setTimeout(() => {
        $('#share').textContent = 'Copy link';
      }, 1400);
    } catch {
      history.replaceState(null, '', `#s=${encodeState()}`);
      $('#share').textContent = 'Link in address bar';
    }
  });

  bindItemEvents();
  attachOrbit($('#canvas-3d'), state.camera, redrawViews);
  window.addEventListener('resize', redrawViews);
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', redrawViews);
}

init().catch((error) => {
  const banner = document.querySelector('#form-error');
  banner.textContent = `Could not start: ${error.message}`;
  banner.hidden = false;
});
