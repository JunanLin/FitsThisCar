/**
 * HTTP server: static frontend plus a small JSON API.
 *
 * Deliberately dependency-free. The whole point of this tool is that you can
 * clone it and run `node server/index.js`, and a calculator that needs a
 * lockfile refresh before it will tell you whether your suitcase fits has
 * missed the point.
 */

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';

import { estimate, resolveTrunk } from '../src/estimate.js';
import { describeTrunk, getVoxelGrid } from '../src/trunk.js';
import { ITEM_PRESETS, SHAPE_KINDS } from '../src/shapes.js';
import { LUGGAGE_PRESETS } from '../src/luggage.js';
import { bodyStyleOptions, findVehicleById, vehicleCatalog } from '../src/vehicles.js';

const here = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = resolve(here, '..', 'public');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const MAX_BODY_BYTES = 256 * 1024;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  response.end(body);
}

function readBody(request) {
  return new Promise((fulfil, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large.'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) {
        fulfil({});
        return;
      }
      try {
        fulfil(JSON.parse(text));
      } catch {
        reject(new Error('Request body is not valid JSON.'));
      }
    });
    request.on('error', reject);
  });
}

async function serveStatic(request, response, pathname) {
  const relative = pathname === '/' ? 'index.html' : normalize(pathname).replace(/^([/\\])+/, '');
  const target = resolve(PUBLIC_DIR, relative);

  // Never serve anything outside public/.
  if (target !== PUBLIC_DIR && !target.startsWith(PUBLIC_DIR + sep)) {
    sendJson(response, 403, { error: 'Forbidden' });
    return;
  }

  try {
    const info = await stat(target);
    if (info.isDirectory()) {
      await serveStatic(request, response, join(pathname, 'index.html'));
      return;
    }
    const body = await readFile(target);
    response.writeHead(200, {
      'content-type': MIME_TYPES[extname(target)] || 'application/octet-stream',
      'content-length': body.length,
      'cache-control': 'no-cache',
    });
    response.end(request.method === 'HEAD' ? undefined : body);
  } catch {
    sendJson(response, 404, { error: 'Not found' });
  }
}

async function handleApi(request, response, url) {
  const { pathname } = url;

  if (request.method === 'GET' && pathname === '/api/meta') {
    sendJson(response, 200, {
      vehicles: vehicleCatalog(),
      bodyStyles: bodyStyleOptions(),
      luggageSizes: LUGGAGE_PRESETS,
      itemPresets: ITEM_PRESETS,
      shapeKinds: SHAPE_KINDS,
    });
    return true;
  }

  if (request.method === 'GET' && pathname === '/api/vehicles') {
    sendJson(response, 200, { makes: vehicleCatalog() });
    return true;
  }

  const vehicleMatch = pathname.match(/^\/api\/vehicles\/([A-Za-z0-9_-]+)$/);
  if (request.method === 'GET' && vehicleMatch) {
    const vehicle = findVehicleById(vehicleMatch[1]);
    if (!vehicle) {
      sendJson(response, 404, { error: 'Unknown vehicle id.' });
      return true;
    }
    const resolved = resolveTrunk({ vehicle: { id: vehicle.id } });
    const grid = getVoxelGrid(resolved.trunk);
    sendJson(response, 200, {
      vehicle,
      source: resolved.source,
      trunk: describeTrunk(resolved.trunk, grid),
    });
    return true;
  }

  if (request.method === 'POST' && pathname === '/api/estimate') {
    let payload;
    try {
      payload = await readBody(request);
    } catch (error) {
      sendJson(response, 400, { error: error.message });
      return true;
    }
    try {
      sendJson(response, 200, estimate(payload));
    } catch (error) {
      // Input problems are the overwhelmingly common failure here, so report
      // them as 400 with the message the engine produced rather than a 500.
      sendJson(response, 400, { error: error.message });
    }
    return true;
  }

  return false;
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);

  try {
    if (url.pathname.startsWith('/api/')) {
      const handled = await handleApi(request, response, url);
      if (!handled) sendJson(response, 404, { error: 'Unknown endpoint.' });
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      sendJson(response, 405, { error: 'Method not allowed.' });
      return;
    }
    await serveStatic(request, response, url.pathname);
  } catch (error) {
    sendJson(response, 500, { error: error.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`FitsThisCar listening on http://localhost:${PORT}`);
});
