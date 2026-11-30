// The live session page (viewer/app.mjs followSession, mcp/viewer-server.mjs sessionUrl): one link per MCP
// session that shows the design before any run, follows each run live, and switches to the next run on its
// own. This is what the Claude Code plugin opens for the person.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tryLaunchChromium } from './helpers/browser.mjs';
import { createServer, parseLaunchArgs } from '../mcp/server.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let browser = null, skipReason = null, dir = null, srv = null;
let next = 1;
const call = async (name, args = {}) => {
  const r = await srv.handle({ jsonrpc: '2.0', id: next++, method: 'tools/call', params: { name, arguments: args } });
  assert.ok(!r.isError, JSON.stringify(r));
  return r.structuredContent;
};
const waitDone = async id => { for (let i = 0; i < 20; i++) { const s = await call('kinux_wait_for_run', { run_id: id, seconds: 30 }); if (s.state !== 'running') return s.state; } return 'timeout'; };

before(async () => {
  ({ browser, skipReason } = await tryLaunchChromium());
  if (!browser) return;
  dir = mkdtempSync(join(tmpdir(), 'kinux-session-'));
  cpSync(join(ROOT, 'examples/phase-leg-support'), dir, { recursive: true });
  srv = createServer(parseLaunchArgs(['--design', join(dir, 'phase-leg-support.cir'), '--checks', join(dir, 'checks-weak.md'), '--runs-dir', join(dir, 'runs')]));
});

after(async () => {
  if (browser) await browser.close();
  await srv?.shutdown?.();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test('browser: the session page shows the design before a run, follows the run, then switches to the next', async t => {
  if (!browser) { t.skip(skipReason); return; }
  const before = await call('kinux_open_viewer');
  assert.equal(before.state, 'no_run');
  assert.match(before.session_viewer_url, /^http:\/\/127\.0\.0\.1:\d+\/t\/[^/]+\/viewer\/index\.html\?follow=latest&layout=studio$/);

  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(before.session_viewer_url);
  await page.waitForFunction(() => /No run yet/.test(document.querySelector('[data-testid=session-banner]')?.textContent ?? ''));
  assert.match(await page.textContent('[data-testid=session-banner]'), /Watching .*phase-leg-support\.cir with .*checks-weak\.md/);

  const first = await call('kinux_start_run');
  assert.equal(first.session_viewer_url, before.session_viewer_url, 'one link for the whole session');
  assert.equal(await waitDone(first.run_id), 'done');
  await page.waitForFunction(id => new RegExp(`Run ${id} is done`).test(document.querySelector('[data-testid=session-banner]')?.textContent ?? ''), first.run_id, { timeout: 15000 });
  await page.waitForFunction(() => /Score 25\.0%/.test(document.body.textContent));

  const second = await call('kinux_start_run');
  assert.notEqual(second.run_id, first.run_id);
  await page.waitForFunction(id => new RegExp(`Run ${id} `).test(document.querySelector('[data-testid=session-banner]')?.textContent ?? ''), second.run_id, { timeout: 15000 });
  assert.equal(await waitDone(second.run_id), 'done');
  await page.waitForFunction(id => new RegExp(`Run ${id} is done`).test(document.querySelector('[data-testid=session-banner]')?.textContent ?? ''), second.run_id, { timeout: 15000 });
  await page.waitForFunction(() => /Score 25\.0%/.test(document.body.textContent));
  assert.deepEqual(errors, []);
  await page.close();
});

test('browser: designing a part, the session page shows each version in 3D with its verdicts and history', async t => {
  if (!browser) { t.skip(skipReason); return; }
  const { spawnSync } = await import('node:child_process');
  const { partPython } = await import('../engine/part.mjs');
  if (spawnSync(partPython(), ['-I', '-c', 'import build123d']).status !== 0) { t.skip('build123d is not installed'); return; }
  const pdir = mkdtempSync(join(tmpdir(), 'kinux-session-part-'));
  const psrv = createServer(parseLaunchArgs(['--role', 'part', '--runs-dir', join(pdir, 'runs')]));
  let k = 1;
  const pcall = async (name, args = {}) => { const r = await psrv.handle({ jsonrpc: '2.0', id: k++, method: 'tools/call', params: { name, arguments: args } }); assert.ok(!r.isError, JSON.stringify(r)); return r.structuredContent; };
  try {
    const ov = await pcall('kinux_open_viewer');
    const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto(ov.session_viewer_url);
    await page.waitForFunction(() => /Waiting for the agent to start a part/.test(document.querySelector('[data-testid=session-banner]')?.textContent ?? ''));
    const part = await pcall('kinux_start_part', { name: 'Test plate', purpose: 'a plate', material: 'al6061_t6', requirements: [{ id: 'weight', quantity: 'mass_kg', op: '<=', value: 0.02 }] });
    await pcall('kinux_propose_part', { part_id: part.part_id, geometry: { base: { type: 'plate', size: [60, 40, 5] } }, note: 'solid plate' });
    await page.waitForSelector('[data-testid=part-verdicts]');
    await page.waitForFunction(() => /FAIL/.test(document.querySelector('[data-testid=part-verdicts]')?.textContent ?? ''));
    await pcall('kinux_propose_part', { part_id: part.part_id, note: 'pocketed',
      geometry: { base: { type: 'plate', size: [60, 40, 5] }, features: [{ type: 'pocket', face: 'top', size: [44, 26], depth: 'through' }] } });
    await page.waitForFunction(() => /Version 2 meets every requirement/.test(document.querySelector('[data-testid=session-banner]')?.textContent ?? ''), null, { timeout: 15000 });
    await page.waitForFunction(() => /PASS/.test(document.querySelector('[data-testid=part-verdicts]')?.textContent ?? ''));
    assert.equal(await page.locator('[data-testid=part-versions] li').count(), 2);
    assert.match(await page.textContent('[data-testid=part-requirements]'), /weight: mass_kg <= 0\.02/);
    await page.click('[data-testid=part-versions] li[data-version="1"]');
    await page.waitForFunction(() => /FAIL/.test(document.querySelector('[data-testid=part-verdicts]')?.textContent ?? ''));
    assert.deepEqual(errors, []);
    await page.close();
  } finally { psrv.shutdown(); rmSync(pdir, { recursive: true, force: true }); }
});
