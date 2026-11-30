#!/usr/bin/env node
// Smoke test for the Kinux MCP Docker image, from the outside, the way a person's coding agent uses it:
//   1. `--doctor` inside the image reports every solver;
//   2. the MCP server answers initialize and tools/list over stdio;
//   3. a real mutation run on the phase-leg example finishes with a score;
//   4. the viewer link it hands out opens from this machine through the published port.
//
//   node scripts/docker-smoke.mjs [image]      (default image: kinux-mcp)
//
// Needs Docker. Uses a temporary copy of examples/phase-leg-support, so nothing in the repo is written.

import { spawn, execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IMAGE = process.argv[2] ?? 'kinux-mcp';
const PORT = 7799;
const user = `${process.getuid()}:${process.getgid()}`;
const ok = msg => console.log(`ok   ${msg}`);

// 1. doctor
const doctor = execFileSync('docker', ['run', '--rm', IMAGE, '--doctor'], { encoding: 'utf8' });
for (const tool of ['ngspice', 'ccx', 'gmsh', 'kicad-cli']) {
  assert.match(doctor, new RegExp(`^ok\\s+${tool}\\b`, 'm'), `${tool} missing in image:\n${doctor}`);
}
ok('doctor: ngspice, ccx, gmsh and kicad-cli present');

// 2-4. MCP over stdio
const work = mkdtempSync(join(tmpdir(), 'kinux-smoke-'));
cpSync(join(ROOT, 'examples/phase-leg-support'), work, { recursive: true });
// The project's kinux.json, launched with the same fixed arguments the Claude Code plugin uses.
writeFileSync(join(work, 'kinux.json'), JSON.stringify({ design: 'phase-leg-support.cir', checks: 'checks-weak.md' }));
const child = spawn('docker', ['run', '-i', '--rm', '--user', user, '-v', `${work}:/work`,
  '-e', `KINUX_VIEWER_PORT=${PORT}`, '-p', `127.0.0.1:${PORT}:${PORT}`,
  IMAGE, '--config', 'kinux.json', '--runs-dir', '.kinux/runs'],
  { stdio: ['pipe', 'pipe', 'inherit'] });

let next = 1; let buf = '';
const waiters = new Map();
child.stdout.on('data', d => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && waiters.has(msg.id)) { waiters.get(msg.id)(msg); waiters.delete(msg.id); }
  }
});
const rpc = (method, params) => new Promise(res => {
  const id = next++; waiters.set(id, res);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
});
const call = async (name, args = {}) => {
  const m = await rpc('tools/call', { name, arguments: args });
  assert.ok(!m.error, `${name}: ${JSON.stringify(m.error)}`);
  const text = m.result?.content?.[0]?.text;
  assert.ok(!m.result?.isError, `${name}: ${text}`);
  return JSON.parse(text);
};

try {
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'docker-smoke', version: '0' } });
  assert.ok(init.result?.serverInfo, 'no serverInfo');
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const tools = (await rpc('tools/list', {})).result.tools.map(t => t.name);
  for (const t of ['kinux_start_run', 'kinux_wait_for_run', 'kinux_get_findings', 'kinux_open_viewer']) assert.ok(tools.includes(t), `missing tool ${t}`);
  ok(`MCP: initialize and tools/list (${tools.length} tools)`);

  const { run_id } = await call('kinux_start_run');
  let state = 'running';
  for (let i = 0; i < 20 && state === 'running'; i++) state = (await call('kinux_wait_for_run', { run_id, seconds: 30 })).state;
  if (state !== 'done') {
    const st = await rpc('tools/call', { name: 'kinux_get_status', arguments: { run_id } });
    const fi = await rpc('tools/call', { name: 'kinux_get_findings', arguments: { run_id } });
    console.error('status:', st.result?.content?.[0]?.text);
    console.error('findings:', fi.result?.content?.[0]?.text);
    try { console.error('events tail:\n' + execFileSync('tail', ['-5', join(work, '.kinux/runs', run_id, 'events.jsonl')], { encoding: 'utf8' })); } catch (e) { console.error('no events file:', e.message); }
  }
  assert.equal(state, 'done', `run ended ${state}`);
  const f = await call('kinux_get_findings', { run_id });
  assert.ok(f.score !== undefined && f.score !== null, `no score: ${JSON.stringify(f).slice(0, 400)}`);
  ok(`run ${run_id} on phase-leg-support (weak suite): done, score ${JSON.stringify(f.score?.value ?? f.score)}`);

  const v = await call('kinux_open_viewer', { run_id });
  const url = v.viewer_url ?? v.url;
  assert.match(url, /^http:\/\/127\.0\.0\.1:7799\/t\//, `unexpected viewer url ${url}`);
  const res = await fetch(url);
  assert.equal(res.status, 200, `viewer returned ${res.status}`);
  const ev = await fetch(new URL(`../runs/${run_id}/events.jsonl`, url.split('?')[0]));
  assert.equal(ev.status, 200, `events.jsonl returned ${ev.status}`);
  const bare = await fetch(`http://127.0.0.1:${PORT}/viewer/index.html`);
  assert.equal(bare.status, 404, 'viewer reachable without its token');
  ok('viewer: opens from the host through 127.0.0.1, run files served, 404 without the token');
  await partSmoke();
  console.log('\nsmoke test passed');
} finally {
  child.stdin.end(); child.kill();
  rmSync(work, { recursive: true, force: true });
}

// 5. The part role: describe -> build in the container's CAD kernel -> judged -> files served to the host.
async function partSmoke() {
  const pwork = mkdtempSync(join(tmpdir(), 'kinux-smoke-part-'));
  const pc = spawn('docker', ['run', '-i', '--rm', '--user', user, '-v', `${pwork}:/work`,
    '-e', 'KINUX_VIEWER_PORT=7798', '-p', '127.0.0.1:7798:7798', IMAGE, '--role', 'part', '--runs-dir', '.kinux/runs-part'],
  { stdio: ['pipe', 'pipe', 'inherit'] });
  let pbuf = ''; let pn = 1; const pw = new Map();
  pc.stdout.on('data', d => { pbuf += d; let i; while ((i = pbuf.indexOf('\n')) >= 0) { const l = pbuf.slice(0, i); pbuf = pbuf.slice(i + 1); if (!l.trim()) continue; const m = JSON.parse(l); if (pw.has(m.id)) { pw.get(m.id)(m); pw.delete(m.id); } } });
  const prpc = (method, params) => new Promise(r => { const id = pn++; pw.set(id, r); pc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
  const pcall = async (name, args = {}) => { const m = await prpc('tools/call', { name, arguments: args }); assert.ok(!m.result?.isError, `${name}: ${m.result?.content?.[0]?.text}`); return m.result.structuredContent; };
  try {
    await prpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'docker-smoke', version: '0' } });
    const brief = await pcall('kinux_part_brief');
    const part = await pcall('kinux_start_part', { name: 'smoke bracket', material: 'al6061_t6', requirements: [{ id: 'weight', quantity: 'mass_kg', op: '<=', value: 0.08 }] });
    const v = await pcall('kinux_propose_part', { part_id: part.part_id, geometry: brief.example, note: 'smoke' });
    assert.equal(v.state, 'built', JSON.stringify(v.error));
    assert.equal(v.verdicts[0].verdict, 'PASS');
    ok(`part role: built the brief's example in the container (${(v.mass_kg * 1000).toFixed(1)} g, ${v.size_mm.map(x => x.toFixed(1)).join(' x ')} mm), weight PASS`);
    const ov = await pcall('kinux_open_viewer');
    const base = ov.session_viewer_url.replace(/\/viewer\/.*/, '');
    for (const f of ['part.glb', 'part.step']) {
      const r = await fetch(`${base}/parts/${part.part_id}/v1/${f}`);
      assert.equal(r.status, 200, `${f} returned ${r.status}`);
    }
    const sess = await (await fetch(`${base}/session.json`)).json();
    assert.equal(sess.part?.history?.length, 1);
    ok('part role: session shows the part; GLB and STEP served to the host');
    const cant = await pcall('kinux_start_part', { name: 'smoke cantilever', material: 'al6061_t6', requirements: [{ id: 'd', quantity: 'max_deflection_mm', op: '<=', value: 2 }],
      load_case: { fixed: ['left'], loads: [{ face: 'right', force_n: [0, 0, -50] }] } });
    const cv = await pcall('kinux_propose_part', { part_id: cant.part_id, geometry: { base: { type: 'plate', size: [100, 20, 5] } } });
    const beam = 50 * 100 ** 3 / (3 * 68900 * (20 * 125 / 12));
    assert.ok(cv.strength && !cv.strength.error, JSON.stringify(cv.strength));
    assert.ok(Math.abs(cv.strength.max_deflection_mm - beam) / beam < 0.03, `deflection ${cv.strength.max_deflection_mm} vs beam ${beam}`);
    ok(`part role: strength in the container (Gmsh + CalculiX): cantilever tip ${cv.strength.max_deflection_mm.toFixed(3)} mm vs beam theory ${beam.toFixed(3)} mm`);
  } finally { pc.stdin.end(); pc.kill(); rmSync(pwork, { recursive: true, force: true }); }
}
