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
    assert.equal(a[a.indexOf('--config') + 1], 'kinux.json', `${name}: reads kinux.json`);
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
