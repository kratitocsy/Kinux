// Strength of parts (workers/fea/part-fea.mjs, engine/part.mjs): checked against beam theory, the reaction
// must balance the load, unconverged results are NOT_CHECKED, and a strength requirement needs a load case.
// Solver tests skip without build123d, Gmsh or CalculiX.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPartStudio, judge, partPython, validateLoadCase, MATERIALS } from '../engine/part.mjs';
import { analysePart } from '../workers/fea/part-fea.mjs';

const has = (bin, args) => spawnSync(bin, args, { encoding: 'utf8' }).status === 0;
const kernel = spawnSync(partPython(), ['-I', '-c', 'import build123d']).status === 0;
const SKIP = !kernel ? 'build123d is not installed' : !has('gmsh', ['--version']) ? 'gmsh is not installed' : !has('ccx', ['-v']) && spawnSync('ccx', ['-v']).error ? 'ccx is not installed' : false;

test('a load case is fixed data: faces from the grammar, forces in newtons, nothing on a clamped face', () => {
  assert.deepEqual(validateLoadCase({ fixed: ['bottom'], loads: [{ face: 'wall', force_n: [0, 100, 0] }] }), []);
  assert.match(validateLoadCase({ fixed: [], loads: [] }).join(), /fixed must list 1 to 4 faces/);
  assert.match(validateLoadCase({ fixed: ['bottom'], loads: [{ face: 'roof', force_n: [0, 0, 1] }] }).join(), /face must be one of/);
  assert.match(validateLoadCase({ fixed: ['bottom'], loads: [{ face: 'bottom', force_n: [0, 0, 1] }] }).join(), /on a clamped face/);
  assert.match(validateLoadCase({ fixed: ['bottom'], loads: [{ face: 'top', force_n: [0, 0, 0] }] }).join(), /is zero/);
  assert.match(validateLoadCase({ fixed: ['bottom'], loads: [{ face: 'top', force_n: [1, 2] }] }).join(), /\[fx, fy, fz\]/);
  assert.match(validateLoadCase({ fixed: ['bottom'], loads: [{ face: 'top', force_n: [0, 0, 1] }], script: 'x' }).join(), /unknown key "script"/);
  const st = createPartStudio(mkdtempSync(join(tmpdir(), 'kinux-fea-')));
  assert.throws(() => st.start({ name: 'x', material: 'al6061_t6', requirements: [{ id: 's', quantity: 'safety_factor', op: '>=', value: 2 }] }), /needs a load_case/);
  for (const m of Object.values(MATERIALS)) assert.ok(m.youngs_gpa > 0 && m.poisson > 0 && m.poisson < 0.5 && m.yield_mpa > 0, `${m.name}: stiffness, Poisson and yield`);
});

test('strength verdicts: only converged numbers are judged; unconverged, missing or failed is NOT_CHECKED with the reason', () => {
  const sf = { id: 'sf', quantity: 'safety_factor', op: '>=', value: 3 };
  const base = { state: 'built', fea: { ok: true, max_von_mises_mpa: 50, safety_factor: 5.52, yield_mpa: 276, max_deflection_mm: 0.1, max_stress_at_mm: [0, 0, 0],
    max_deflection_at_mm: [0, 0, 0], stress_converged: true, stress_change: 0.02, deflection_converged: true, deflection_change: 0.01, convergence_tol: 0.1 } };
  assert.equal(judge(sf, base).verdict, 'PASS');
  const unconv = judge(sf, { ...base, fea: { ...base.fea, stress_converged: false, stress_change: 0.23 } });
  assert.equal(unconv.verdict, 'NOT_CHECKED');
  assert.match(unconv.reason, /disagree by 23\.0 %.*not converged.*fillet/);
  assert.equal(judge({ id: 'd', quantity: 'max_deflection_mm', op: '<=', value: 1 }, { ...base, fea: { ...base.fea, stress_converged: false } }).verdict, 'PASS', 'deflection judged on its own convergence');
  assert.match(judge(sf, { state: 'built' }).reason, /no load case/);
  assert.match(judge(sf, { state: 'built', fea: { ok: false, reason: 'this part has no "wall" face' } }).reason, /did not run: this part has no "wall" face/);
  assert.equal(judge(sf, { state: 'error' }).verdict, 'ERROR');
});

test('solver: a 100 x 20 x 5 mm aluminium cantilever matches beam theory, and the reaction balances the load', { skip: SKIP }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kinux-fea-'));
  try {
    const st = createPartStudio(dir);
    const p = st.start({ name: 'cantilever', material: 'al6061_t6', requirements: [{ id: 'd', quantity: 'max_deflection_mm', op: '<=', value: 2 }],
      load_case: { fixed: ['left'], loads: [{ face: 'right', force_n: [0, 0, -50] }] } });
    const v = await st.propose(p.part_id, { base: { type: 'plate', size: [100, 20, 5] } });
    assert.equal(v.state, 'built');
    const fea = JSON.parse(readFileSync(join(dir, p.part_id, 'v1', 'strength.json'), 'utf8'));
    assert.equal(fea.ok, true, fea.reason);
    const E = MATERIALS.al6061_t6.youngs_gpa * 1000, I = 20 * 5 ** 3 / 12, L = 100, F = 50;
    const beam = F * L ** 3 / (3 * E * I); // Euler-Bernoulli tip deflection, 1.161 mm
    assert.ok(Math.abs(fea.max_deflection_mm - beam) / beam < 0.03, `deflection ${fea.max_deflection_mm} vs beam ${beam}`);
    // Bending stress at the outer fibre where the peak was found: M(x) c / I, x measured from the tip.
    const x = L - (fea.max_stress_at_mm[0] + L / 2);
    const sigma = F * x * 2.5 / I;
    assert.ok(Math.abs(fea.max_von_mises_mpa - sigma) / sigma < 0.03, `stress ${fea.max_von_mises_mpa} vs beam ${sigma} at ${x} mm from the tip`);
    assert.ok(fea.stress_converged && fea.deflection_converged);
    const fine = fea.meshes.at(-1);
    assert.ok(Math.abs(fine.reaction_n[2] - 50) < 0.01 && fine.imbalance < 1e-6, `reaction ${fine.reaction_n}`);
    assert.equal(fine.threads, 1);
    assert.match(fine.solver, /spooles/i);
    assert.equal(v.verdicts.find(r => r.id === 'd').verdict, 'PASS');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('solver: same input, same mesh and the same numbers twice; a load on a face the part lacks is NOT_CHECKED', { skip: SKIP }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kinux-fea-'));
  try {
    const st = createPartStudio(dir);
    const p = st.start({ name: 'repeat', material: 'steel_1018', requirements: [{ id: 'sf', quantity: 'safety_factor', op: '>=', value: 2 }],
      load_case: { fixed: ['bottom'], loads: [{ face: 'wall', force_n: [0, 100, 0] }] } });
    const geo = { base: { type: 'l_bracket', width: 40, base_depth: 30, wall_height: 35, thickness: 4, inner_radius: 3 } };
    await st.propose(p.part_id, geo);
    await st.propose(p.part_id, geo);
    const read = n => JSON.parse(readFileSync(join(dir, p.part_id, `v${n}`, 'strength.json'), 'utf8'));
    const [a, b] = [read(1), read(2)];
    assert.deepEqual(a.meshes.map(m => m.mesh_sha256), b.meshes.map(m => m.mesh_sha256), 'pinned Gmsh: identical meshes');
    assert.equal(a.max_von_mises_mpa, b.max_von_mises_mpa);
    assert.equal(a.max_deflection_mm, b.max_deflection_mm);
    const plate = await st.propose(p.part_id, { base: { type: 'plate', size: [40, 30, 4] } });
    const sf = plate.verdicts.find(r => r.id === 'sf');
    assert.equal(sf.verdict, 'NOT_CHECKED');
    assert.match(sf.reason, /no "wall" face/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
