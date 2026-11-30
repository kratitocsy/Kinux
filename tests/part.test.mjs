// Parts from a description (engine/part.mjs, workers/cad/build_part.py). The grammar is closed, the
// requirements are fixed per part, every number comes from the geometry kernel or the material table,
// and nothing that did not build or was not measured ever passes. Kernel tests skip without build123d.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPartStudio, judge, partBrief, partPython, validateGeometry, validateRequirements, MATERIALS } from '../engine/part.mjs';

const kernel = spawnSync(partPython(), ['-I', '-c', 'import build123d'], { encoding: 'utf8' }).status === 0;
const SKIP = kernel ? false : 'build123d is not installed for the part worker (set KINUX_PYTHON or create .venv)';

const BRACKET = {
  base: { type: 'l_bracket', width: 60, base_depth: 50, wall_height: 55, thickness: 5 },
  features: [
    { type: 'hole', face: 'wall', diameter: 23, at: [[0, 2]] },
    { type: 'hole_grid', face: 'wall', diameter: 3.4, count: [2, 2], pitch: [31, 31], center: [0, 2] },
    { type: 'slot', face: 'base', width: 5.5, length: 10, at: [-20, 0], angle: 90 },
    { type: 'slot', face: 'base', width: 5.5, length: 10, at: [20, 0], angle: 90 },
    { type: 'fillet', edges: 'outer_vertical', radius: 3 },
  ],
};
// By hand: floor 60x50x5 + wall 60x5x50 = 30000 mm3, minus the 23 mm pilot, four 3.4 mm holes and two
// slots through 5 mm, minus four outer-corner fillets ((r^2 - pi r^2 / 4) per mm of edge: 2 x 5 mm + 2 x 55 mm).
const HAND = 30000 - Math.PI * 11.5 ** 2 * 5 - 4 * Math.PI * 1.7 ** 2 * 5 - 2 * (10 * 5.5 + Math.PI * 2.75 ** 2) * 5
  - (9 - Math.PI * 9 / 4) * (2 * 5 + 2 * 55);

test('the grammar is closed: unknown shapes, features, keys and malformed requirements are refused before anything runs', () => {
  assert.deepEqual(validateGeometry(BRACKET), []);
  assert.match(validateGeometry({ base: { type: 'sphere' } }).join(), /base\.type must be one of/);
  assert.match(validateGeometry({ base: BRACKET.base, features: [{ type: 'weld' }] }).join(), /features\[0\]\.type must be one of/);
  assert.match(validateGeometry({ ...BRACKET, requirements: [] }).join(), /unknown key "requirements"/, 'a proposal cannot carry requirements');
  assert.match(validateGeometry({ ...BRACKET, script: 'import os' }).join(), /unknown key "script"/);
  assert.match(validateGeometry({ base: { type: 'l_bracket', width: 60 } }).join(), /base\.base_depth is required/);
  assert.deepEqual(validateRequirements([{ id: 'w', quantity: 'mass_kg', op: '<=', value: 0.1 }]), []);
  assert.match(validateRequirements([]).join(), /at least one/);
  assert.match(validateRequirements([{ id: 'w', quantity: 'strength', op: '<=', value: 1 }]).join(), /quantity must be one of/);
  assert.match(validateRequirements([{ id: 'w', quantity: 'mass_kg', op: 'between', value: [2, 1] }]).join(), /low is above high/);
  assert.match(validateRequirements([{ id: 'w', quantity: 'mass_kg', op: '<=', value: 1 }, { id: 'w', quantity: 'size_x_mm', op: '<=', value: 1 }]).join(), /used twice/);
});

test('verdicts: PASS and FAIL only from a measurement; not built is ERROR, not measured is NOT_CHECKED, neither passes', () => {
  const req = { id: 'w', quantity: 'mass_kg', op: '<=', value: 0.06 };
  assert.equal(judge(req, { state: 'built', mass_kg: 0.05 }).verdict, 'PASS');
  assert.equal(judge(req, { state: 'built', mass_kg: 0.0721 }).verdict, 'FAIL');
  assert.equal(judge(req, { state: 'error' }).verdict, 'ERROR');
  assert.equal(judge(req, { state: 'built', mass_kg: undefined }).verdict, 'NOT_CHECKED');
  const between = { id: 'h', quantity: 'size_z_mm', op: 'between', value: [45, 60] };
  assert.equal(judge(between, { state: 'built', props: { bbox_mm: { size: [0, 0, 55] } } }).verdict, 'PASS');
  assert.equal(judge(between, { state: 'built', props: { bbox_mm: { size: [0, 0, 61] } } }).verdict, 'FAIL');
  for (const m of Object.values(MATERIALS)) assert.ok(m.source && m.density_kg_m3 > 0, `${m.name} carries a density and its source`);
  assert.ok(partBrief().not_checked_yet.length > 0, 'the brief says what is not checked');
});

test('kernel: the NEMA 17 bracket builds to the hand-calculated volume, and builds identically twice', { skip: SKIP }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kinux-part-'));
  try {
    const st = createPartStudio(dir);
    const p = st.start({ name: 'bracket', material: 'al6061_t6', requirements: [
      { id: 'weight', quantity: 'mass_kg', op: '<=', value: 0.06 }, { id: 'height', quantity: 'size_z_mm', op: 'between', value: [45, 60] }] });
    const a = await st.propose(p.part_id, BRACKET);
    assert.equal(a.state, 'built');
    assert.ok(Math.abs(a.volume_mm3 - HAND) / HAND < 1e-4, `volume ${a.volume_mm3} vs hand ${HAND}`);
    assert.deepEqual(a.size_mm.map(x => Math.round(x * 1000) / 1000), [60, 50, 55]);
    assert.ok(Math.abs(a.mass_kg - HAND * 1e-9 * 2700) < 1e-9, 'mass = kernel volume x the table density');
    assert.deepEqual(a.verdicts.map(v => [v.id, v.verdict]), [['weight', 'FAIL'], ['height', 'PASS'], ['min_web', 'PASS']]);
    // The thinnest web, by hand: top M3 holes (wall centre z 30, +2 +15.5, r 1.7) to the wall top (55): 55 - 49.2 = 5.8 mm.
    const web = a.verdicts.find(v => v.id === 'min_web');
    assert.ok(Math.abs(web.measured - 5.8) < 1e-6, `thinnest web ${web.measured}`);
    assert.equal(a.meets_requirements, false);
    const b = await st.propose(p.part_id, BRACKET);
    const props = n => JSON.parse(readFileSync(join(dir, p.part_id, `v${n}`, 'props.json'), 'utf8')).sha256;
    assert.deepEqual(props(1), props(2), 'GLB, STL and normalised STEP identical across two builds');
    assert.equal(b.version, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('kernel: geometry it cannot make is ERROR with a reason the agent can act on, never a pass', { skip: SKIP }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kinux-part-'));
  try {
    const st = createPartStudio(dir);
    const p = st.start({ name: 'thin', material: 'al6061_t6', requirements: [{ id: 'weight', quantity: 'mass_kg', op: '<=', value: 1 }] });
    const geo = JSON.parse(JSON.stringify(BRACKET));
    geo.features.at(-1).radius = 20;
    const v = await st.propose(p.part_id, geo);
    assert.equal(v.state, 'error');
    assert.equal(v.error.code, 'fillet_too_large');
    assert.match(v.error.message, /largest fillet the kernel can make on these edges is about \d+\.\d+ mm/);
    assert.deepEqual(v.verdicts.map(x => x.verdict), ['ERROR', 'ERROR'], 'the requirement and the built-in web check are both ERROR, neither passes');
    assert.equal(v.meets_requirements, false);
    const two = await st.propose(p.part_id, { base: { type: 'plate', size: [40, 40, 4] }, features: [{ type: 'pocket', face: 'top', size: [50, 10], depth: 'through' }] });
    assert.equal(two.state, 'error', 'a pocket that cuts the plate in two is refused');
    assert.equal(two.error.code, 'not_one_solid');
    await assert.rejects(st.propose(p.part_id, { base: { type: 'plate', size: [40, 40, 4] }, requirements: [] }), /unknown key "requirements"/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('kernel: the web check catches cuts that overlap or leave too little wall, names them, and refuses a cut outside the part', { skip: SKIP }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kinux-part-'));
  try {
    const st = createPartStudio(dir);
    const p = st.start({ name: 'clash', material: 'al6061_t6', requirements: [{ id: 'weight', quantity: 'mass_kg', op: '<=', value: 1 }] });
    assert.equal(p.requirements.at(-1).id, 'min_web', 'the web check is added to every part');
    // The flaw found by eye in the first bracket demo: wall pockets cut into the top M3 holes.
    const geo = JSON.parse(JSON.stringify(BRACKET));
    geo.base.thickness = 4;
    geo.features.splice(4, 0, { type: 'pocket', face: 'wall', size: [8, 28], at: [-20, 8], depth: 'through' },
      { type: 'pocket', face: 'wall', size: [8, 28], at: [20, 8], depth: 'through' });
    geo.features.at(-1).radius = 0.8;
    const v = await st.propose(p.part_id, geo);
    assert.equal(v.state, 'built');
    const web = v.verdicts.find(x => x.id === 'min_web');
    assert.equal(web.verdict, 'FAIL');
    assert.ok(web.measured < 1e-6, 'overlapping cuts measure 0');
    assert.match(web.detail, /features\[1\] hole_grid #\d to features\[[45]\] pocket: they overlap/);
    assert.equal(v.meets_requirements, false, 'weight passes, the clash fails the version');
    // A web that is there but too thin: a 3 mm hole 1 mm from the edge of a plate.
    const thin = await st.propose(p.part_id, { base: { type: 'plate', size: [40, 30, 4] }, features: [{ type: 'hole', face: 'top', diameter: 3, at: [[17.5, 0]] }] });
    const tw = thin.verdicts.find(x => x.id === 'min_web');
    assert.equal(tw.verdict, 'FAIL');
    assert.ok(Math.abs(tw.measured - 1.0) < 1e-6, `edge web ${tw.measured} (by hand 20 - 17.5 - 1.5 = 1.0)`);
    assert.match(tw.detail, /to the outside: 1\.00 mm/);
    // A blind pocket's floor counts: 4 mm plate, 3.5 mm deep pocket leaves 0.5 mm.
    const floor = await st.propose(p.part_id, { base: { type: 'plate', size: [40, 30, 4] }, features: [{ type: 'pocket', face: 'top', size: [10, 10], depth: 3.5 }] });
    const fw = floor.verdicts.find(x => x.id === 'min_web');
    assert.ok(Math.abs(fw.measured - 0.5) < 1e-6, `floor ${fw.measured}`);
    assert.match(fw.detail, /the floor under it/);
    const outside = await st.propose(p.part_id, { base: { type: 'plate', size: [40, 30, 4] }, features: [{ type: 'hole', face: 'top', diameter: 3, at: [[60, 0]] }] });
    assert.equal(outside.state, 'error');
    assert.equal(outside.error.code, 'feature_outside_part');
    const plain = await st.propose(p.part_id, { base: { type: 'plate', size: [40, 30, 4] } });
    assert.equal(plain.verdicts.find(x => x.id === 'min_web').verdict, 'PASS', 'no cuts: nothing to clash');
    assert.throws(() => st.start({ name: 'x', material: 'pla', requirements: [{ id: 'min_web', quantity: 'min_web_mm', op: '>=', value: 0.1 }] }), /built in/);
    assert.equal(st.start({ name: 'y', material: 'pla', requirements: [{ id: 'w', quantity: 'mass_kg', op: '<=', value: 1 }] }).requirements.at(-1).value, 2.0, 'PLA default 2 mm');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
