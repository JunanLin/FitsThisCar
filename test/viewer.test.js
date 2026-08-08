/**
 * Orbit-control direction.
 *
 * The interesting property is not "does azimuth change" but "does the scene
 * follow the cursor", so these tests project a real world point through the
 * real camera before and after a drag and check which way it actually moved on
 * screen. A sign test would have passed just as happily with the axis
 * inverted — which is exactly the bug this file exists to catch.
 *
 * viewer.js touches the DOM only inside the functions that draw, so importing
 * it under Node is fine.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { applyOrbitDrag, makeCamera, project, MAX_ELEVATION } from '../public/viewer.js';

const TARGET = [22, 20, 9];
const SPAN = 44;
const VIEWPORT = { cx: 400, cy: 220, focal: 600 };

function screenPosition(camera) {
  const built = makeCamera({
    azimuth: camera.azimuth,
    elevation: camera.elevation,
    distance: SPAN * camera.zoom,
    target: TARGET,
  });
  // A point on the near side of the load, level with the target: the bit of the
  // scene directly under the cursor when you start dragging.
  const nearPoint = [
    TARGET[0] + (built.eye[0] - TARGET[0]) * 0.5,
    TARGET[1] + (built.eye[1] - TARGET[1]) * 0.5,
    TARGET[2],
  ];
  return { point: nearPoint, built };
}

/** Where a fixed world point lands on screen for a given camera. */
function projectFixed(worldPoint, camera) {
  const built = makeCamera({
    azimuth: camera.azimuth,
    elevation: camera.elevation,
    distance: SPAN * camera.zoom,
    target: TARGET,
  });
  return project(worldPoint, built, VIEWPORT);
}

const startCamera = () => ({ azimuth: -0.72, elevation: 0.46, zoom: 1.8 });

describe('orbit controls', () => {
  it('moves the scene right when you drag right', () => {
    const camera = startCamera();
    const { point } = screenPosition(camera);
    const before = projectFixed(point, camera);

    applyOrbitDrag(camera, 60, 0);
    const after = projectFixed(point, camera);

    assert.ok(
      after.x > before.x + 1,
      `dragging right should carry the scene right, but x went ${before.x.toFixed(1)} -> ${after.x.toFixed(1)}`,
    );
  });

  it('moves the scene left when you drag left', () => {
    const camera = startCamera();
    const { point } = screenPosition(camera);
    const before = projectFixed(point, camera);

    applyOrbitDrag(camera, -60, 0);
    const after = projectFixed(point, camera);

    assert.ok(
      after.x < before.x - 1,
      `dragging left should carry the scene left, but x went ${before.x.toFixed(1)} -> ${after.x.toFixed(1)}`,
    );
  });

  it('moves the scene up when you drag up', () => {
    const camera = startCamera();
    const { point } = screenPosition(camera);
    const before = projectFixed(point, camera);

    applyOrbitDrag(camera, 0, -60);
    const after = projectFixed(point, camera);

    // Canvas y grows downwards, so "up the screen" is a smaller y.
    assert.ok(
      after.y < before.y - 1,
      `dragging up should carry the scene up, but y went ${before.y.toFixed(1)} -> ${after.y.toFixed(1)}`,
    );
  });

  it('moves the scene down when you drag down', () => {
    const camera = startCamera();
    const { point } = screenPosition(camera);
    const before = projectFixed(point, camera);

    applyOrbitDrag(camera, 0, 60);
    const after = projectFixed(point, camera);

    assert.ok(
      after.y > before.y + 1,
      `dragging down should carry the scene down, but y went ${before.y.toFixed(1)} -> ${after.y.toFixed(1)}`,
    );
  });

  it('behaves the same whichever way the camera is already facing', () => {
    // A sign error can hide at one azimuth and show at another, so sweep.
    for (let azimuth = -Math.PI; azimuth <= Math.PI; azimuth += Math.PI / 6) {
      const camera = { azimuth, elevation: 0.4, zoom: 1.8 };
      const { point } = screenPosition(camera);
      const before = projectFixed(point, camera);
      applyOrbitDrag(camera, 40, 0);
      const after = projectFixed(point, camera);
      assert.ok(
        after.x > before.x,
        `at azimuth ${azimuth.toFixed(2)} dragging right moved the scene left`,
      );
    }
  });

  it('clamps elevation so the camera never tumbles over the top', () => {
    const camera = startCamera();
    applyOrbitDrag(camera, 0, 100000);
    assert.equal(camera.elevation, MAX_ELEVATION);
    applyOrbitDrag(camera, 0, -100000);
    assert.equal(camera.elevation, -MAX_ELEVATION);
  });

  it('leaves azimuth unclamped so it can spin freely', () => {
    const camera = startCamera();
    const start = camera.azimuth;
    applyOrbitDrag(camera, 5000, 0);
    assert.ok(Math.abs(camera.azimuth - start) > 6, 'horizontal orbit should wrap without limit');
  });
});
