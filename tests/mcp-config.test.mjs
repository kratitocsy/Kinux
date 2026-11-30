// `--config kinux.json` (mcp/server.mjs configToArgs): a project's settings in one file, so the Claude Code
// plugin can launch every role with fixed arguments. Paths resolve against the file, flags override it,
// and the role can never come from the project.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseLaunchArgs } from '../mcp/server.mjs';

function project(cfg) {
  const dir = mkdtempSync(join(tmpdir(), 'kinux-cfg-'));
  mkdirSync(join(dir, 'hw'));
  for (const f of ['hw/a.cir', 'checks.md', 'other-checks.md', 'SPEC.md', 'BOM.md']) writeFileSync(join(dir, f), '');
  writeFileSync(join(dir, 'kinux.json'), typeof cfg === 'string' ? cfg : JSON.stringify(cfg));
  return dir;
}

test('paths in the file resolve against the file, not the working directory', () => {
  const dir = project({ design: 'hw/a.cir', checks: 'checks.md', 'runs-dir': '.kinux/runs', jobs: 2 });
  try {
    const o = parseLaunchArgs(['--config', join(dir, 'kinux.json')]);
    assert.equal(o.design, join(dir, 'hw/a.cir'));
    assert.equal(o.checks, join(dir, 'checks.md'));
    assert.equal(o['runs-dir'], join(dir, '.kinux/runs'));
    assert.equal(o.jobs, '2');
    assert.equal(o.role, 'builder');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('flags on the command line override the file; the role comes only from the launch', () => {
  const dir = project({ design: 'hw/a.cir', checks: 'checks.md', doc: ['SPEC.md', 'BOM.md'] });
  try {
    const o = parseLaunchArgs(['--role', 'team', '--config', join(dir, 'kinux.json'), '--checks', join(dir, 'other-checks.md')]);
    assert.equal(o.role, 'team');
    assert.equal(o.checks, join(dir, 'other-checks.md'));
    assert.deepEqual(o.doc, [join(dir, 'SPEC.md'), join(dir, 'BOM.md')]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a project file cannot set the role, the call log or another config, and bad files are refused', () => {
  for (const [cfg, msg] of [
    [{ design: 'hw/a.cir', checks: 'checks.md', role: 'designer' }, /not allowed key "role"/],
    [{ design: 'hw/a.cir', checks: 'checks.md', 'call-log': 'x.jsonl' }, /not allowed key "call-log"/],
    [{ design: 'hw/a.cir', checks: 'checks.md', config: 'other.json' }, /not allowed key "config"/],
    [{ design: 'hw/a.cir', checks: { x: 1 } }, /"checks" must be a string/],
    ['[1,2]', /must be a JSON object/],
    ['{not json', /--config .*kinux\.json/],
    [{ design: 'hw/missing.cir', checks: 'checks.md' }, /--design .* does not exist/],
  ]) {
    const dir = project(cfg);
    try { assert.throws(() => parseLaunchArgs(['--config', join(dir, 'kinux.json')]), msg); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  }
  assert.throws(() => parseLaunchArgs(['--config']), /incomplete argument "--config"/);
});

test('"$schema" and "comment" keys are ignored, so the file can document itself', () => {
  const dir = project({ $schema: 'x', comment: 'my board', design: 'hw/a.cir', checks: 'checks.md' });
  try { assert.equal(parseLaunchArgs(['--config', join(dir, 'kinux.json')]).design, join(dir, 'hw/a.cir')); }
  finally { rmSync(dir, { recursive: true, force: true }); }
});
