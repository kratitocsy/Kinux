// The MCP viewer server's binding (mcp/viewer-server.mjs). By default it listens on 127.0.0.1 only;
// KINUX_VIEWER_HOST / KINUX_VIEWER_PORT exist for the Docker image, where it must listen on all interfaces
// at a known port, while the link it hands out still says 127.0.0.1 (what the person's browser uses).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startViewerServer } from '../mcp/viewer-server.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function withServer(env, fn) {
  const saved = { host: process.env.KINUX_VIEWER_HOST, port: process.env.KINUX_VIEWER_PORT };
  const dir = mkdtempSync(join(tmpdir(), 'kinux-viewer-srv-'));
  mkdirSync(join(dir, 'runs'));
  for (const [k, v] of Object.entries(env)) process.env[k] = v;
  let srv;
  try {
    srv = await startViewerServer({ runsDir: join(dir, 'runs'), viewerRoot: join(ROOT, 'viewer') });
    await fn(srv);
  } finally {
    await srv?.close();
    for (const [k, v] of [['KINUX_VIEWER_HOST', saved.host], ['KINUX_VIEWER_PORT', saved.port]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

test('unset: a random port on 127.0.0.1, and the page needs its token', async () => {
  await withServer({}, async srv => {
    assert.match(srv.base, /^http:\/\/127\.0\.0\.1:\d+\/t\/[A-Za-z0-9_-]+$/);
    assert.equal((await fetch(`${srv.base}/viewer/index.html`)).status, 200);
    const port = new URL(srv.base).port;
    assert.equal((await fetch(`http://127.0.0.1:${port}/viewer/index.html`)).status, 404);
  });
});

test('KINUX_VIEWER_HOST and KINUX_VIEWER_PORT: listens where told, still links to 127.0.0.1', async () => {
  const port = 30000 + Math.floor(Math.random() * 20000);
  await withServer({ KINUX_VIEWER_HOST: '0.0.0.0', KINUX_VIEWER_PORT: String(port) }, async srv => {
    assert.equal(new URL(srv.base).hostname, '127.0.0.1');
    assert.equal(Number(new URL(srv.base).port), port);
    assert.equal((await fetch(`${srv.base}/viewer/index.html`)).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/viewer/index.html`)).status, 404, 'token still required');
  });
});
