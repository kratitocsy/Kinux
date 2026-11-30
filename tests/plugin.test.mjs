// The Claude Code plugin (plugin/, .claude-plugin/marketplace.json): generated files up to date with mcp/,
// every tool an agent or command names exists on the server role it is routed to, and the servers launch
// the image the way scripts/docker-smoke.mjs tests it (--config kinux.json, one role each, one port each).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const P = join(ROOT, 'plugin');
const json = f => JSON.parse(readFileSync(f, 'utf8'));

test('plugin/ agents and commands are up to date with mcp/', () => {
  execFileSync(process.execPath, [join(ROOT, 'scripts/build-plugin.mjs'), '--check'], { stdio: 'pipe' });
});

test('manifest, marketplace and servers agree', () => {
  const plugin = json(join(P, '.claude-plugin/plugin.json'));
  const market = json(join(ROOT, '.claude-plugin/marketplace.json'));
  assert.equal(plugin.name, 'kinux');
  assert.equal(market.plugins.length, 1);
  assert.equal(market.plugins[0].name, plugin.name, 'marketplace entry name must equal plugin.json name');
  assert.equal(market.plugins[0].source, './plugin');
  assert.equal(plugin.license, 'Apache-2.0');
  const servers = json(join(P, '.mcp.json')).mcpServers;
  const ports = new Set();
  for (const [name, s] of Object.entries(servers)) {
    assert.equal(s.command, 'docker', name);
    const a = s.args;
    assert.deepEqual(a.slice(0, 3), ['run', '-i', '--rm'], `${name}: stdio needs -i`);
    assert.ok(a.includes('${CLAUDE_PROJECT_DIR}:/work'), `${name}: mounts the project at /work`);
    if (name !== 'part') assert.equal(a[a.indexOf('--config') + 1], 'kinux.json', `${name}: reads kinux.json`);
    else assert.ok(!a.includes('--config'), 'the part server needs no kinux.json');
    const role = a.includes('--role') ? a[a.indexOf('--role') + 1] : 'builder';
    assert.equal(role, name, `server "${name}" must launch --role ${name}`);
    const port = /KINUX_VIEWER_PORT=(\d+)/.exec(a.join(' '))[1];
    assert.ok(a.includes(`127.0.0.1:${port}:${port}`), `${name}: publishes its viewer port on 127.0.0.1 only`);
    assert.ok(!ports.has(port), `${name}: port ${port} reused`); ports.add(port);
  }
});

test('every MCP tool named in the plugin exists, on the server it is routed to', () => {
  const src = readFileSync(join(ROOT, 'mcp/server.mjs'), 'utf8');
  const tools = new Set([...src.matchAll(/name: '(kinux_[a-z_]+)'/g)].map(m => m[1]));
  const servers = Object.keys(json(join(P, '.mcp.json')).mcpServers);
  const files = ['agents', 'commands'].flatMap(d => readdirSync(join(P, d)).filter(f => f.endsWith('.md')).map(f => join(P, d, f)));
  let seen = 0;
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    assert.doesNotMatch(text, /mcp__kinux-/, `${f}: stand-alone server name left in the plugin`);
    for (const [, server, tool] of text.matchAll(/mcp__plugin_kinux_([a-z]+)__(kinux_[a-z_]+)/g)) {
      assert.ok(servers.includes(server), `${f}: no plugin server "${server}"`);
      assert.ok(tools.has(tool), `${f}: no tool ${tool}`);
      seen++;
    }
  }
  assert.ok(seen > 10, `expected many tool references, saw ${seen}`);
});

test('open-viewer hook: opens the session page once per session and port, honours the off switch, ignores other URLs', async () => {
  const { mkdtempSync, writeFileSync, readFileSync: rd, existsSync, chmodSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const tmp = mkdtempSync(join(tmpdir(), 'kinux-hook-'));
  try {
    const bin = join(tmp, 'bin'); const log = join(tmp, 'opened.log');
    (await import('node:fs')).mkdirSync(bin);
    for (const name of ['xdg-open']) { writeFileSync(join(bin, name), `#!/bin/sh\necho "$1" >> "${log}"\n`); chmodSync(join(bin, name), 0o755); }
    const url = 'http://127.0.0.1:7777/t/AbC_d-9/viewer/index.html?follow=latest&layout=studio';
    const input = (session, u = url) => JSON.stringify({ session_id: session, tool_name: 'mcp__plugin_kinux_builder__kinux_start_run',
      tool_response: [{ type: 'text', text: JSON.stringify({ run_id: 'r00000001', session_viewer_url: u }, null, 2) }] });
    const run = (stdin, env = {}) => execFileSync('sh', [join(P, 'hooks/open-viewer.sh')], { input: stdin,
      env: { PATH: `${bin}:/usr/bin:/bin`, CLAUDE_PLUGIN_DATA: join(tmp, 'data'), ...env } });
    const opened = () => (existsSync(log) ? rd(log, 'utf8').trim().split('\n').filter(Boolean) : []);
    run(input('s1'));
    await new Promise(r => setTimeout(r, 300));
    assert.deepEqual(opened(), [url]);
    run(input('s1'));
    await new Promise(r => setTimeout(r, 300));
    assert.equal(opened().length, 1, 'opened again in the same session');
    run(input('s2', url.replace(':7777/', ':7778/')));
    run(input('s3'), { CLAUDE_PLUGIN_OPTION_OPEN_VIEWER: 'false' });
    run(input('s4', 'http://example.com/t/x/viewer/index.html?follow=latest'));
    run('{"session_id":"s5","tool_response":"no url here"}');
    await new Promise(r => setTimeout(r, 300));
    assert.deepEqual(opened(), [url, url.replace(':7777/', ':7778/')]);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});
