/**
 * Packing viewer: one orbitable 3D view and three orthographic projections.
 *
 * Written against the plain 2D canvas API with no 3D library. The scene is a
 * dozen axis-aligned boxes inside a convex-ish shell, which is exactly the case
 * where a painter's-algorithm renderer is both trivial and correct — sorting
 * faces by distance from the camera cannot go wrong when nothing interpenetrates
 * and nothing is concave. Pulling in a WebGL library to draw fourteen cuboids
 * would be more code, not less, and would put a GPU context between the user
 * and the answer they came for.
 *
 * The cavity is drawn as an open shell: faces pointing towards the camera are
 * skipped so you are always looking into the trunk rather than at the outside
 * of a closed box.
 */

const PALETTE = [
  ['#2f6fed', '#1d4ed8'],
  ['#e8590c', '#c2410c'],
  ['#2f9e44', '#15803d'],
  ['#9333ea', '#7e22ce'],
  ['#0891b2', '#0e7490'],
  ['#d6336c', '#be185d'],
  ['#ca8a04', '#a16207'],
  ['#475569', '#334155'],
];

/** Stable colour per item row, so the legend, the 3D view and the plans agree. */
export function colourFor(itemId, order) {
  const index = order.indexOf(itemId);
  return PALETTE[(index < 0 ? 0 : index) % PALETTE.length];
}

/* ------------------------------------------------------------------ maths */

const subtract = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];

function normalise(a) {
  const length = Math.hypot(a[0], a[1], a[2]) || 1;
  return scale(a, 1 / length);
}

/**
 * Camera basis from spherical coordinates about a target.
 *
 * Note the axis convention: the model uses z-up, so "up" for the camera is
 * +z and the azimuth sweeps around the vertical axis.
 */
export function makeCamera({ azimuth, elevation, distance, target }) {
  const cosElevation = Math.cos(elevation);
  const eye = [
    target[0] + distance * cosElevation * Math.sin(azimuth),
    target[1] - distance * cosElevation * Math.cos(azimuth),
    target[2] + distance * Math.sin(elevation),
  ];
  const forward = normalise(subtract(target, eye));
  const worldUp = [0, 0, 1];
  const right = normalise(cross(forward, worldUp));
  const up = cross(right, forward);
  return { eye, forward, right, up };
}

export function project(point, camera, viewport) {
  const relative = subtract(point, camera.eye);
  const depth = dot(relative, camera.forward);
  const safeDepth = Math.max(depth, 0.05);
  const x = dot(relative, camera.right);
  const y = dot(relative, camera.up);
  const focal = viewport.focal;
  return {
    x: viewport.cx + (x * focal) / safeDepth,
    y: viewport.cy - (y * focal) / safeDepth,
    depth,
  };
}

/* ------------------------------------------------------------------ scene */

const CUBOID_FACES = [
  { corners: [0, 1, 2, 3], normal: [0, 0, -1] }, // bottom
  { corners: [4, 5, 6, 7], normal: [0, 0, 1] }, // top
  { corners: [0, 1, 5, 4], normal: [0, -1, 0] }, // rear (towards the opening)
  { corners: [3, 2, 6, 7], normal: [0, 1, 0] }, // front
  { corners: [0, 3, 7, 4], normal: [-1, 0, 0] }, // left
  { corners: [1, 2, 6, 5], normal: [1, 0, 0] }, // right
];

function cuboidCorners(x, y, z, w, d, h) {
  return [
    [x, y, z], [x + w, y, z], [x + w, y + d, z], [x, y + d, z],
    [x, y, z + h], [x + w, y, z + h], [x + w, y + d, z + h], [x, y + d, z + h],
  ];
}

function cuboidFaces(box, colours, options = {}) {
  const corners = cuboidCorners(box.x, box.y, box.z, box.w, box.d, box.h);
  return CUBOID_FACES.map((face) => ({
    points: face.corners.map((index) => corners[index]),
    normal: face.normal,
    fill: colours[0],
    stroke: options.stroke ?? colours[1],
    tint: options.tint ?? 1,
    alpha: options.alpha ?? 1,
  }));
}

/**
 * The cavity shell. Left and right walls are trapezoids because the trunk
 * tapers; the ceiling is a ruled surface between the rear and front lip
 * heights, which for a linear taper is just a quad.
 */
function cavityFaces(trunk) {
  const width = Math.max(trunk.widthRear, trunk.widthFront);
  const centre = width / 2;
  const halfRear = trunk.widthRear / 2;
  const halfFront = trunk.widthFront / 2;
  const depth = trunk.depth;
  const hRear = trunk.heightRear;
  const hFront = trunk.heightFront;

  const rearLeft = centre - halfRear;
  const rearRight = centre + halfRear;
  const frontLeft = centre - halfFront;
  const frontRight = centre + halfFront;

  const faces = [
    {
      name: 'floor',
      points: [
        [rearLeft, 0, 0], [rearRight, 0, 0], [frontRight, depth, 0], [frontLeft, depth, 0],
      ],
      normal: [0, 0, -1],
    },
    {
      name: 'left wall',
      points: [
        [rearLeft, 0, 0], [frontLeft, depth, 0], [frontLeft, depth, hFront], [rearLeft, 0, hRear],
      ],
      normal: [-1, 0, 0],
    },
    {
      name: 'right wall',
      points: [
        [rearRight, 0, 0], [rearRight, 0, hRear], [frontRight, depth, hFront], [frontRight, depth, 0],
      ],
      normal: [1, 0, 0],
    },
    {
      name: 'front bulkhead',
      points: [
        [frontLeft, depth, 0], [frontRight, depth, 0], [frontRight, depth, hFront], [frontLeft, depth, hFront],
      ],
      normal: [0, 1, 0],
    },
  ];

  if (!trunk.openTop) {
    faces.push({
      name: 'parcel shelf',
      points: [
        [rearLeft, 0, hRear], [rearRight, 0, hRear], [frontRight, depth, hFront], [frontLeft, depth, hFront],
      ],
      normal: [0, 0, 1],
    });
  }

  return faces;
}

function wheelWellBoxes(trunk) {
  if (!trunk.wheelWells) return [];
  const width = Math.max(trunk.widthRear, trunk.widthFront);
  const centre = width / 2;
  const wells = trunk.wheelWells;
  // Follow the taper: sample the wall position at the middle of the arch.
  const midY = (wells.yStart + wells.yEnd) / 2;
  const t = trunk.depth === 0 ? 0 : midY / trunk.depth;
  const half = (trunk.widthRear + (trunk.widthFront - trunk.widthRear) * t) / 2;
  const depth = wells.yEnd - wells.yStart;

  return [
    { x: centre - half, y: wells.yStart, z: 0, w: wells.width, d: depth, h: wells.height },
    { x: centre + half - wells.width, y: wells.yStart, z: 0, w: wells.width, d: depth, h: wells.height },
  ];
}

/* --------------------------------------------------------------- 3D view */

function fitViewport(canvas) {
  const ratio = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width));
  const height = Math.max(1, Math.round(rect.height));
  if (canvas.width !== width * ratio || canvas.height !== height * ratio) {
    canvas.width = width * ratio;
    canvas.height = height * ratio;
  }
  const context = canvas.getContext('2d');
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { context, width, height };
}

function themeColours() {
  const styles = getComputedStyle(document.documentElement);
  const read = (name, fallback) => (styles.getPropertyValue(name) || fallback).trim();
  return {
    shell: read('--viewer-shell', '#dfe5ee'),
    shellEdge: read('--viewer-shell-edge', '#8a97ab'),
    well: read('--viewer-well', '#b6c0cf'),
    ink: read('--viewer-ink', '#1f2937'),
    faint: read('--viewer-faint', '#94a3b8'),
    background: read('--viewer-bg', '#f6f8fb'),
  };
}

export function render3d(canvas, scene, camera3d) {
  const { context, width, height } = fitViewport(canvas);
  const theme = themeColours();
  context.clearRect(0, 0, width, height);
  context.fillStyle = theme.background;
  context.fillRect(0, 0, width, height);

  const { trunk, placements, order } = scene;
  const bounds = {
    width: Math.max(trunk.widthRear, trunk.widthFront),
    depth: trunk.depth,
    height: Math.max(trunk.heightRear, trunk.heightFront),
  };
  const target = [bounds.width / 2, bounds.depth / 2, bounds.height / 2];
  const span = Math.max(bounds.width, bounds.depth, bounds.height);

  const camera = makeCamera({
    azimuth: camera3d.azimuth,
    elevation: camera3d.elevation,
    distance: span * camera3d.zoom,
    target,
  });
  const viewport = {
    cx: width / 2,
    cy: height / 2,
    // Scale the focal length with the wider axis too, so a letterboxed canvas
    // still fills sensibly instead of leaving the trunk marooned in the middle.
    focal: (Math.min(width, height) * 0.65 + Math.max(width, height) * 0.35) * 1.05,
  };

  const drawables = [];

  // Shell: keep only the faces looking away from the camera, so we see inside.
  for (const face of cavityFaces(trunk)) {
    const centroid = face.points.reduce(
      (sum, point) => [sum[0] + point[0] / 4, sum[1] + point[1] / 4, sum[2] + point[2] / 4],
      [0, 0, 0],
    );
    if (dot(face.normal, subtract(centroid, camera.eye)) <= 0) continue;
    drawables.push({
      points: face.points,
      fill: theme.shell,
      stroke: theme.shellEdge,
      alpha: 1,
      shade: 1,
      sortKey: Number.POSITIVE_INFINITY,
    });
  }

  for (const well of wheelWellBoxes(trunk)) {
    for (const face of cuboidFaces(well, [theme.well, theme.shellEdge])) {
      drawables.push({ ...face, shade: null, sortKey: null });
    }
  }

  // Two identical cases packed flush against each other would otherwise read as
  // one large slab, so successive units of the same row are tinted apart a
  // little and every box gets a light edge.
  const seenPerItem = new Map();
  for (const placement of placements) {
    const colours = colourFor(placement.itemId, order);
    const seen = seenPerItem.get(placement.itemId) ?? 0;
    seenPerItem.set(placement.itemId, seen + 1);
    const faces = cuboidFaces(placement, colours, {
      tint: 1 - 0.11 * (seen % 3),
      stroke: 'rgba(255, 255, 255, 0.62)',
    });
    for (const face of faces) drawables.push({ ...face, shade: null, sortKey: null });
  }

  const light = normalise([0.4, -0.7, 0.9]);
  const projected = [];

  for (const drawable of drawables) {
    const points = drawable.points.map((point) => project(point, camera, viewport));
    if (points.some((point) => point.depth <= 0.05)) continue;

    if (drawable.sortKey !== Number.POSITIVE_INFINITY) {
      const centroid = drawable.points.reduce(
        (sum, point) => [sum[0] + point[0] / 4, sum[1] + point[1] / 4, sum[2] + point[2] / 4],
        [0, 0, 0],
      );
      // Cull the faces of solid boxes that point away from the camera.
      if (dot(drawable.normal, subtract(centroid, camera.eye)) >= 0) continue;
      drawable.sortKey = -Math.hypot(
        centroid[0] - camera.eye[0],
        centroid[1] - camera.eye[1],
        centroid[2] - camera.eye[2],
      );
      drawable.shade =
        (0.64 + 0.36 * Math.max(0, dot(drawable.normal, light))) * (drawable.tint ?? 1);
    }

    projected.push({ ...drawable, points });
  }

  // Painter's algorithm: furthest first. The shell is pinned behind everything.
  projected.sort((a, b) => {
    const ka = a.sortKey === Number.POSITIVE_INFINITY ? -Infinity : a.sortKey;
    const kb = b.sortKey === Number.POSITIVE_INFINITY ? -Infinity : b.sortKey;
    return ka - kb;
  });

  for (const face of projected) {
    context.beginPath();
    face.points.forEach((point, index) => {
      if (index === 0) context.moveTo(point.x, point.y);
      else context.lineTo(point.x, point.y);
    });
    context.closePath();
    context.globalAlpha = face.alpha ?? 1;
    context.fillStyle = face.shade === null || face.shade === undefined
      ? face.fill
      : shadeColour(face.fill, face.shade);
    context.fill();
    context.globalAlpha = 1;
    context.lineWidth = 1.1;
    context.strokeStyle = face.stroke;
    context.stroke();
  }

  drawAxisHint(context, width, height, theme);
}

/** Multiply a hex colour towards black/white by a lighting factor. */
function shadeColour(hex, factor) {
  const value = hex.replace('#', '');
  const full = value.length === 3 ? value.split('').map((c) => c + c).join('') : value;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
  return `rgb(${clamp(r * factor)}, ${clamp(g * factor)}, ${clamp(b * factor)})`;
}

function drawAxisHint(context, width, height, theme) {
  context.save();
  context.fillStyle = theme.faint;
  context.font = '11px system-ui, sans-serif';
  context.textAlign = 'right';
  context.fillText('drag to orbit · scroll to zoom', width - 10, height - 10);
  context.restore();
}

/* ------------------------------------------------------- 2D projections */

const PLANES = {
  top: {
    title: 'Plan (from above)',
    across: 'x', up: 'y',
    acrossSize: 'w', upSize: 'd',
    acrossLabel: 'width across the car', upLabel: 'depth into the trunk',
    stackAxis: 'z',
  },
  side: {
    title: 'Side (from the kerb)',
    across: 'y', up: 'z',
    acrossSize: 'd', upSize: 'h',
    acrossLabel: 'depth into the trunk', upLabel: 'height',
    stackAxis: 'x',
  },
  rear: {
    title: 'Rear (through the opening)',
    across: 'x', up: 'z',
    acrossSize: 'w', upSize: 'h',
    acrossLabel: 'width across the car', upLabel: 'height',
    stackAxis: 'y',
  },
};

function cavityOutline(trunk, plane) {
  const width = Math.max(trunk.widthRear, trunk.widthFront);
  const centre = width / 2;
  const halfRear = trunk.widthRear / 2;
  const halfFront = trunk.widthFront / 2;

  if (plane === 'top') {
    return [
      [centre - halfRear, 0], [centre + halfRear, 0],
      [centre + halfFront, trunk.depth], [centre - halfFront, trunk.depth],
    ];
  }
  if (plane === 'side') {
    return [
      [0, 0], [trunk.depth, 0], [trunk.depth, trunk.heightFront], [0, trunk.heightRear],
    ];
  }
  // Rear elevation: the aperture you actually load through, with the widest
  // section behind it shown dashed by the caller.
  return [
    [centre - halfRear, 0], [centre + halfRear, 0],
    [centre + halfRear, trunk.heightRear], [centre - halfRear, trunk.heightRear],
  ];
}

function wellOutlines(trunk, plane) {
  if (!trunk.wheelWells) return [];
  return wheelWellBoxes(trunk).map((box) => {
    if (plane === 'top') return [box.x, box.y, box.w, box.d];
    if (plane === 'side') return [box.y, box.z, box.d, box.h];
    return [box.x, box.z, box.w, box.h];
  });
}

export function renderProjection(canvas, scene, planeKey) {
  const plane = PLANES[planeKey];
  const { context, width, height } = fitViewport(canvas);
  const theme = themeColours();
  const { trunk, placements, order } = scene;

  context.clearRect(0, 0, width, height);
  context.fillStyle = theme.background;
  context.fillRect(0, 0, width, height);

  const bounds = {
    x: Math.max(trunk.widthRear, trunk.widthFront),
    y: trunk.depth,
    z: Math.max(trunk.heightRear, trunk.heightFront),
  };
  const spanAcross = bounds[plane.across];
  const spanUp = bounds[plane.up];

  const padding = { left: 12, right: 12, top: 26, bottom: 20 };
  const usableWidth = width - padding.left - padding.right;
  const usableHeight = height - padding.top - padding.bottom;
  const scaleFactor = Math.min(usableWidth / spanAcross, usableHeight / spanUp);
  const originX = padding.left + (usableWidth - spanAcross * scaleFactor) / 2;
  const originY = padding.top + (usableHeight - spanUp * scaleFactor) / 2 + spanUp * scaleFactor;

  const px = (value) => originX + value * scaleFactor;
  const py = (value) => originY - value * scaleFactor;

  context.font = '11px system-ui, sans-serif';
  context.fillStyle = theme.ink;
  context.textAlign = 'left';
  context.fillText(plane.title, padding.left, 14);

  // Cavity outline.
  const outline = cavityOutline(trunk, planeKey);
  context.beginPath();
  outline.forEach(([across, up], index) => {
    if (index === 0) context.moveTo(px(across), py(up));
    else context.lineTo(px(across), py(up));
  });
  context.closePath();
  context.fillStyle = theme.shell;
  context.fill();
  context.strokeStyle = theme.shellEdge;
  context.lineWidth = 1.5;
  context.stroke();

  // Widest section, for the rear elevation where the outline is the aperture.
  if (planeKey === 'rear' && trunk.widthFront > trunk.widthRear) {
    const centre = bounds.x / 2;
    context.save();
    context.setLineDash([4, 3]);
    context.strokeStyle = theme.faint;
    context.strokeRect(
      px(centre - trunk.widthFront / 2),
      py(trunk.heightFront),
      trunk.widthFront * scaleFactor,
      trunk.heightFront * scaleFactor,
    );
    context.restore();
  }

  // Wheel arches.
  context.fillStyle = theme.well;
  context.strokeStyle = theme.shellEdge;
  for (const [across, up, sizeAcross, sizeUp] of wellOutlines(trunk, planeKey)) {
    context.fillRect(px(across), py(up + sizeUp), sizeAcross * scaleFactor, sizeUp * scaleFactor);
    context.strokeRect(px(across), py(up + sizeUp), sizeAcross * scaleFactor, sizeUp * scaleFactor);
  }

  // Items, drawn far-to-near along the axis we are looking down, so the
  // topmost / nearest item ends up on top as it would in a photograph.
  const sorted = [...placements].sort(
    (a, b) => a[plane.stackAxis] - b[plane.stackAxis],
  );
  context.font = '10px system-ui, sans-serif';
  for (const placement of sorted) {
    const colours = colourFor(placement.itemId, order);
    const across = placement[plane.across];
    const up = placement[plane.up];
    const sizeAcross = placement[plane.acrossSize];
    const sizeUp = placement[plane.upSize];

    const left = px(across);
    const top = py(up + sizeUp);
    const boxWidth = sizeAcross * scaleFactor;
    const boxHeight = sizeUp * scaleFactor;

    context.globalAlpha = 0.88;
    context.fillStyle = colours[0];
    context.fillRect(left, top, boxWidth, boxHeight);
    context.globalAlpha = 1;
    context.strokeStyle = colours[1];
    context.lineWidth = 1;
    context.strokeRect(left, top, boxWidth, boxHeight);

    if (boxWidth > 26 && boxHeight > 14) {
      context.fillStyle = '#ffffff';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      const short = shortLabel(placement.label);
      context.fillText(short, left + boxWidth / 2, top + boxHeight / 2, boxWidth - 4);
    }
  }
  context.textBaseline = 'alphabetic';

  context.textAlign = 'center';
  context.fillStyle = theme.faint;
  context.font = '10px system-ui, sans-serif';
  context.fillText(plane.acrossLabel, width / 2, height - 6);
}

function shortLabel(label) {
  const sizeMatch = label.match(/^(\d+)"/);
  if (sizeMatch) return `${sizeMatch[1]}"`;
  return label.length > 12 ? `${label.slice(0, 11)}…` : label;
}

/* -------------------------------------------------------- orbit controls */

export const ORBIT_SENSITIVITY = 0.01;
export const MAX_ELEVATION = 1.45;

/**
 * Map a pointer drag onto the camera, in place.
 *
 * Both axes follow grab-and-drag: the near face of the load goes where the
 * cursor goes. That is what makes the horizontal term negative. Increasing
 * azimuth slides the eye towards screen-right — at azimuth 0 the eye sits on
 * -y and the camera's right vector is +x — and moving the camera right pushes
 * the scene left. So dragging right has to *decrease* azimuth for the scene to
 * follow the cursor.
 *
 * The vertical term is positive for the mirror-image reason: increasing
 * elevation raises the eye, which drops the scene down the screen, which is
 * what dragging downwards should do.
 */
export function applyOrbitDrag(camera, deltaX, deltaY, sensitivity = ORBIT_SENSITIVITY) {
  camera.azimuth -= deltaX * sensitivity;
  camera.elevation = Math.max(
    -MAX_ELEVATION,
    Math.min(MAX_ELEVATION, camera.elevation + deltaY * sensitivity),
  );
  return camera;
}

export function attachOrbit(canvas, state, onChange) {
  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  const pointerDown = (event) => {
    dragging = true;
    lastX = event.clientX;
    lastY = event.clientY;
    canvas.setPointerCapture(event.pointerId);
  };
  const pointerMove = (event) => {
    if (!dragging) return;
    applyOrbitDrag(state, event.clientX - lastX, event.clientY - lastY);
    lastX = event.clientX;
    lastY = event.clientY;
    onChange();
  };
  const pointerUp = (event) => {
    dragging = false;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  };

  canvas.addEventListener('pointerdown', pointerDown);
  canvas.addEventListener('pointermove', pointerMove);
  canvas.addEventListener('pointerup', pointerUp);
  canvas.addEventListener('pointercancel', pointerUp);
  canvas.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      state.zoom = Math.max(0.9, Math.min(4, state.zoom * (1 + event.deltaY * 0.0012)));
      onChange();
    },
    { passive: false },
  );
}
