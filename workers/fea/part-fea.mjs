// Strength of a part from the part worker (engine/part.mjs): its STEP, meshed by Gmsh with the pinned
// options, solved by CalculiX (linear static, quadratic tetrahedra, SPOOLES on one CPU, both checked from
// the solver's own log). Every number in the result comes from the solver's output.
//
// The load case names faces from the part grammar (top, bottom, wall, ...). They are found in the mesh by
// geometry: boundary triangles lying on that face's plane and facing its way, so a hole's wall or a pocket's
// side is never mistaken for it.
//
// Honesty rules:
//  - Two meshes, the second finer. If the peak stress or the peak deflection changes by more than the
//    convergence tolerance between them, that quantity is reported as not converged and the engine judges
//    it NOT_CHECKED (never a pass).
//  - A fully clamped face is an idealisation that makes an artificial stress peak where it meets the free
//    surface. Stresses in the elements touching the clamped face are left out of the peak and the result
//    says so (Saint-Venant). Deflection uses every node.
//  - The reaction at the clamped faces must balance the applied load to 0.5 %, or the run is refused.

import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { GMSH_BIN, runBinary, makeWorkDir, cleanup } from './exec.mjs';
import { GMSH_PINNED, parseGmshInp, extractModel } from './mesh.mjs';
import { f, meshCards, cloadCards } from './deck.mjs';
import { runCcx, block } from './ccx.mjs';

export const CONVERGENCE_TOL = 0.10;
const MAX_NODES = 400_000;

// C3D10 (CalculiX/Abaqus order): corners 0-3, mid-sides 4:(0,1) 5:(1,2) 6:(2,0) 7:(0,3) 8:(1,3) 9:(2,3).
// Each face: three corners, the mid-sides between them in the same order, and the corner opposite.
const TET10_FACES = [
  { c: [0, 1, 2], m: [4, 5, 6], opp: 3 },
  { c: [0, 1, 3], m: [4, 8, 7], opp: 2 },
  { c: [1, 2, 3], m: [5, 9, 8], opp: 0 },
  { c: [0, 2, 3], m: [6, 9, 7], opp: 1 },
];

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => Math.hypot(...a);

/** Boundary triangles of a C3D10 mesh: { nodes: [c0,c1,c2,m01,m12,m20], normal (outward, unit), centroid, area }. */
export function boundaryTriangles(model) {
  const seen = new Map();
  for (const e of model.elements) {
    for (const fc of TET10_FACES) {
      const corners = fc.c.map(i => e.nodes[i]);
      const key = [...corners].sort((a, b) => a - b).join(',');
      const entry = seen.get(key);
      if (entry) { entry.count++; continue; }
      seen.set(key, { count: 1, nodes: [...corners, ...fc.m.map(i => e.nodes[i])], opp: e.nodes[fc.opp] });
    }
  }
  const out = [];
  for (const { count, nodes, opp } of seen.values()) {
    if (count !== 1) continue;
    const [a, b, c] = nodes.slice(0, 3).map(n => model.nodes.get(n));
    let n = cross(sub(b, a), sub(c, a));
    const area = norm(n) / 2;
    if (!(area > 0)) continue;
    n = n.map(x => x / (2 * area));
    const centroid = [0, 1, 2].map(k => (a[k] + b[k] + c[k]) / 3);
    if (dot(n, sub(model.nodes.get(opp), centroid)) > 0) n = n.map(x => -x); // point away from the element
    out.push({ nodes, normal: n, centroid, area });
  }
  return out;
}

/** The boundary triangles on a named planar face: on its plane (to 1e-3 mm) and facing its way. */
export function trianglesOnPlane(tris, { origin, normal }) {
  return tris.filter(t => dot(t.normal, normal) > 0.98 && Math.abs(dot(sub(t.centroid, origin), normal)) < 1e-3);
}

/** Consistent nodal loads for a total force spread uniformly over 6-node triangles: mid-sides take A/3 each. */
function spreadForce(tris, force) {
  const area = tris.reduce((s, t) => s + t.area, 0);
  const tr = force.map(x => x / area);
  const loads = new Map();
  for (const t of tris) for (const n of t.nodes.slice(3)) {
    const v = loads.get(n) ?? [0, 0, 0];
    loads.set(n, [v[0] + tr[0] * t.area / 3, v[1] + tr[1] * t.area / 3, v[2] + tr[2] * t.area / 3]);
  }
  return { loads, area };
}

const vonMises = ([xx, yy, zz, xy, xz, yz]) =>
  Math.sqrt(0.5 * ((xx - yy) ** 2 + (yy - zz) ** 2 + (zz - xx) ** 2) + 3 * (xy ** 2 + xz ** 2 + yz ** 2));

async function meshStep(stepFile, size, timeoutMs) {
  const dir = await makeWorkDir('partmesh');
  try {
    await copyFile(stepFile, join(dir, 'part.step'));
    // Generated here, never from input: the only file it reads is the part's own STEP.
    await writeFile(join(dir, 'model.geo'), 'SetFactory("OpenCASCADE");\nMerge "part.step";\nPhysical Volume("SOLID") = Volume{:};\n', 'utf8');
    const args = ['model.geo', '-3', '-order', '2', '-clmax', String(size), '-format', 'inp', '-o', 'mesh.inp', '-nt', '1',
      ...Object.entries(GMSH_PINNED).flatMap(([k, v]) => ['-setnumber', k, String(v)])];
    const r = await runBinary(GMSH_BIN, args, { cwd: dir, timeoutMs });
    const log = `${r.stdout}\n${r.stderr}`;
    if (r.spawnError) return { ok: false, code: 'tool_missing', reason: `gmsh: ${r.spawnError}` };
    if (r.timedOut) return { ok: false, code: 'timeout', reason: `gmsh took longer than ${timeoutMs / 1000} s` };
    const errors = log.split('\n').filter(l => /^Error\s*:/.test(l));
    if (r.code !== 0 || errors.length) return { ok: false, code: 'mesh_failed', reason: (errors.join(' ') || `gmsh exited ${r.code}`).slice(0, 500) };
    const text = await readFile(join(dir, 'mesh.inp'), 'utf8');
    const model = extractModel(parseGmshInp(text));
    if (!model.elements.length || model.elementTypes.join() !== 'C3D10') return { ok: false, code: 'mesh_failed', reason: `expected quadratic tetrahedra, got ${model.elementTypes.join(',') || 'none'}` };
    if (model.nodes.size > MAX_NODES) return { ok: false, code: 'too_big', reason: `the mesh has ${model.nodes.size} nodes (limit ${MAX_NODES})` };
    return { ok: true, model, mesh_sha256: `sha256:${createHash('sha256').update(text).digest('hex')}` };
  } finally { await cleanup(dir); }
}

/** One solve at one mesh size. */
async function solveOnce({ stepFile, planes, loadCase, material, size, timeoutMs }) {
  const m = await meshStep(stepFile, size, timeoutMs);
  if (!m.ok) return m;
  const { model } = m;
  const tris = boundaryTriangles(model);
  const fixedNodes = new Set();
  for (const name of loadCase.fixed) {
    const on = trianglesOnPlane(tris, planes[name]);
    if (!on.length) return { ok: false, code: 'face_not_found', reason: `no mesh surface lies on the "${name}" face` };
    for (const t of on) for (const n of t.nodes) fixedNodes.add(n);
  }
  const allLoads = new Map();
  let applied = [0, 0, 0];
  for (const ld of loadCase.loads) {
    const on = trianglesOnPlane(tris, planes[ld.face]);
    if (!on.length) return { ok: false, code: 'face_not_found', reason: `no mesh surface lies on the "${ld.face}" face` };
    const { loads } = spreadForce(on, ld.force_n);
    for (const [n, v] of loads) { const w = allLoads.get(n) ?? [0, 0, 0]; allLoads.set(n, [w[0] + v[0], w[1] + v[1], w[2] + v[2]]); }
    applied = applied.map((x, k) => x + ld.force_n[k]);
  }
  for (const n of fixedNodes) allLoads.delete(n); // a load on a clamped node goes straight to the support
  // Elements touching the clamp: their stresses are the clamp's artefact and are not counted in the peak.
  const evalElems = model.elements.filter(e => !e.nodes.some(n => fixedNodes.has(n))).map(e => e.id);
  if (!evalElems.length) return { ok: false, code: 'no_free_material', reason: 'every element touches a clamped face' };
  const ids = (xs, per = 10) => { const o = []; for (let i = 0; i < xs.length; i += per) o.push(xs.slice(i, i + per).join(', ') + ','); return o; };
  const deck = ['*HEADING', 'Kinux part strength (engine/part.mjs)',
    ...meshCards({ ...model, faces: {} }),
    '*NSET, NSET=FIXED', ...ids([...fixedNodes].sort((a, b) => a - b)),
    '*ELSET, ELSET=EVAL', ...ids(evalElems),
    '*MATERIAL, NAME=MAT', '*ELASTIC', `${f(material.E_mpa)}, ${f(material.nu)}`,
    '*SOLID SECTION, ELSET=EALL, MATERIAL=MAT',
    '*STEP', '*STATIC, SOLVER=SPOOLES',
    '*BOUNDARY', 'FIXED, 1, 3',
    ...cloadCards(allLoads),
    '*NODE PRINT, NSET=NALL', 'U',
    '*NODE PRINT, NSET=FIXED, TOTALS=ONLY', 'RF',
    '*EL PRINT, ELSET=EVAL', 'S, COORD',
    '*END STEP', ''].join('\n');
  const run = await runCcx(deck, { generated: true, timeoutMs });
  if (!run.ok) return { ok: false, code: run.reason_code ?? 'solver_failed', reason: String(run.reason).slice(0, 500) };
  const U = block(run, 'displacements', 'NALL');
  const S = block(run, 'stresses', 'EVAL');
  const RF = run.blocks.find(b => /total force/i.test(b.kind) && b.set.toUpperCase() === 'FIXED');
  if (!U?.rows.length || !S?.rows.length || !RF?.rows.length) return { ok: false, code: 'no_output', reason: 'the solver wrote no displacement, stress or reaction output' };
  let maxU = 0, maxUAt = null;
  for (const r of U.rows) { const u = Math.hypot(r[1], r[2], r[3]); if (u > maxU) { maxU = u; maxUAt = model.nodes.get(r[0]); } }
  const C = block(run, 'global coordinates', 'EVAL');
  if (!C || C.rows.length !== S.rows.length) return { ok: false, code: 'no_output', reason: 'stress and coordinate output do not line up' };
  // Peak stress at the element corners, not at the integration points inside it: bending stress is largest at
  // the surface, and the points sit inside. Each C3D10's four integration points carry a linear field; it is
  // extrapolated to the corner each point is nearest to (c_j = (s_j - b*Sum s) / (a - b) for the 4-point rule,
  // a = 0.5854102, b = 0.1381966). Element by element, not averaged across elements: on the safe side.
  const A4 = 0.5854101966249685, B4 = 0.1381966011250105;
  const byElem = new Map();
  S.rows.forEach((r, i) => {
    const q = C.rows[i];
    if (q[0] !== r[0] || q[1] !== r[1]) throw new Error('stress and coordinate rows do not line up');
    const list = byElem.get(r[0]) ?? []; list.push({ s: r.slice(2, 8), x: q.slice(2, 5) }); byElem.set(r[0], list);
  });
  const elemById = new Map(model.elements.map(e => [e.id, e]));
  let maxS = 0, maxSAt = null, maxIp = 0;
  for (const [id, ips] of byElem) {
    for (const ip of ips) maxIp = Math.max(maxIp, vonMises(ip.s));
    if (ips.length !== 4) continue;
    const corners = elemById.get(id).nodes.slice(0, 4).map(n => model.nodes.get(n));
    const sum = [0, 1, 2, 3, 4, 5].map(k => ips.reduce((t, ip) => t + ip.s[k], 0));
    for (const ip of ips) {
      let best = 0, bd = Infinity;
      corners.forEach((c, k) => { const d = norm(sub(c, ip.x)); if (d < bd) { bd = d; best = k; } });
      const sc = ip.s.map((v, k) => (v - B4 * sum[k]) / (A4 - B4));
      const vm = vonMises(sc);
      if (vm > maxS) { maxS = vm; maxSAt = corners[best]; }
    }
  }
  const reaction = RF.rows[0].slice(-3);
  const imbalance = norm(applied.map((x, k) => x + reaction[k])) / Math.max(norm(applied), 1e-12);
  if (imbalance > 0.005) return { ok: false, code: 'not_in_equilibrium', reason: `the reaction does not balance the load (${(imbalance * 100).toFixed(2)} % off)` };
  return { ok: true, mesh_size_mm: size, nodes: model.nodes.size, elements: model.elements.length, mesh_sha256: m.mesh_sha256, deck_sha256: run.deck_sha256,
    max_von_mises_mpa: maxS, max_stress_at_mm: maxSAt, max_von_mises_ip_mpa: maxIp,
    max_deflection_mm: maxU, max_deflection_at_mm: maxUAt, reaction_n: reaction, imbalance, excluded_clamp_elements: model.elements.length - evalElems.length,
    solver: run.solver, threads: run.threads, tool_versions: run.tool_versions };
}

/**
 * Analyse a part: two meshes (size, size / 1.5), converged-or-not per quantity.
 * @param {{stepFile:string, planes:Record<string,{origin:number[],normal:number[]}>,
 *   loadCase:{fixed:string[], loads:{face:string, force_n:number[]}[]},
 *   material:{E_mpa:number, nu:number}, size:number, timeoutMs?:number}} o
 */
export async function analysePart({ stepFile, planes, loadCase, material, size, timeoutMs = 180_000 }) {
  const coarse = await solveOnce({ stepFile, planes, loadCase, material, size, timeoutMs });
  if (!coarse.ok) return coarse;
  const fine = await solveOnce({ stepFile, planes, loadCase, material, size: size / 1.5, timeoutMs });
  if (!fine.ok) return fine;
  const change = (a, b) => Math.abs(b - a) / Math.max(Math.abs(b), 1e-12);
  const stressChange = change(coarse.max_von_mises_mpa, fine.max_von_mises_mpa);
  const deflChange = change(coarse.max_deflection_mm, fine.max_deflection_mm);
  return {
    ok: true,
    max_von_mises_mpa: fine.max_von_mises_mpa, max_stress_at_mm: fine.max_stress_at_mm,
    max_deflection_mm: fine.max_deflection_mm, max_deflection_at_mm: fine.max_deflection_at_mm,
    stress_converged: stressChange <= CONVERGENCE_TOL, stress_change: stressChange,
    deflection_converged: deflChange <= CONVERGENCE_TOL, deflection_change: deflChange,
    convergence_tol: CONVERGENCE_TOL,
    meshes: [coarse, fine].map(({ ok, ...r }) => r),
    notes: [
      'Linear elastic, small deflection, static. Quadratic tetrahedra (C3D10), CalculiX with SPOOLES on one CPU.',
      `Peak stress excludes the ${fine.excluded_clamp_elements} elements touching the clamped face(s): a fully clamped face is an idealisation that makes an artificial peak there.`,
      'Peak stress is extrapolated from each element\'s integration points to its corners (element by element, not averaged), so surface stresses are not understated.',
    ],
  };
}
