// Parts from a description: the agent proposes a part in Kinux's closed part grammar, Kinux builds it
// (workers/cad/build_part.py, build123d) and judges it against requirements the person set. Agents
// propose; Kinux decides. Every number in a verdict comes from the geometry kernel or from the material
// table below (with its source); none from a model.
//
// A part session (createPartStudio) holds parts. Each part has requirements fixed when it is started:
// a proposal can change the geometry, never the requirements, so a failing design cannot be "fixed" by
// loosening what it must meet. Every proposal becomes a numbered version on disk (spec, STEP, GLB, props,
// verdicts), and the history is what the viewer shows.
//
// Verdicts: PASS, FAIL, NOT_CHECKED (a quantity this version could not measure), ERROR (the part did not
// build). NOT_CHECKED and ERROR are never a pass; a version "meets requirements" only if every
// requirement is PASS.

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analysePart } from '../workers/fea/part-fea.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WORKER = join(ROOT, 'workers', 'cad', 'build_part.py');
export const GRAMMAR_VERSION = 1;

/**
 * Materials the grammar accepts. Typical handbook values (MatWeb data sheets for the named tempers and
 * grades); a real part should use the supplier's certificate, which is why each carries its source and
 * the report repeats it. Density gives the mass; Young's modulus, Poisson's ratio and yield feed the
 * strength check (workers/fea/part-fea.mjs).
 */
export const MATERIALS = {
  al6061_t6: { poisson: 0.33, name: 'Aluminium 6061-T6', density_kg_m3: 2700, yield_mpa: 276, youngs_gpa: 68.9, machining: 'cnc', min_web_mm: 1.5,
    source: 'typical value, MatWeb 6061-T6 data sheet; confirm with the supplier certificate' },
  al7075_t6: { poisson: 0.33, name: 'Aluminium 7075-T6', density_kg_m3: 2810, yield_mpa: 503, youngs_gpa: 71.7, machining: 'cnc', min_web_mm: 1.5,
    source: 'typical value, MatWeb 7075-T6 data sheet; confirm with the supplier certificate' },
  steel_1018: { poisson: 0.29, name: 'Steel 1018 (cold drawn)', density_kg_m3: 7870, yield_mpa: 370, youngs_gpa: 205, machining: 'cnc', min_web_mm: 1.5,
    source: 'typical value, MatWeb AISI 1018 cold-drawn data sheet; confirm with the supplier certificate' },
  stainless_304: { poisson: 0.29, name: 'Stainless steel 304', density_kg_m3: 8000, yield_mpa: 215, youngs_gpa: 193, machining: 'cnc', min_web_mm: 1.5,
    source: 'typical value, MatWeb AISI 304 annealed data sheet; confirm with the supplier certificate' },
  pla: { poisson: 0.36, name: 'PLA (3D printed, 100% infill)', density_kg_m3: 1240, yield_mpa: 50, youngs_gpa: 3.5, machining: 'print', min_web_mm: 2.0,
    source: 'typical value for solid PLA; printed parts are weaker and anisotropic, and infill lowers mass' },
};

/** What a requirement may measure, and how to read it from a built version. */
/**
 * The thinnest wall Kinux accepts between cuts, and between a cut and the outside, unless the person sets
 * another when starting the part. A rule of thumb, not a standard: about 1.5 mm keeps a CNC-machined metal web
 * from deflecting under the cutter; 2 mm is about five perimeters of a 0.4 mm 3D-printer nozzle.
 */
export const MIN_WEB_SOURCE = 'Kinux default rule of thumb (1.5 mm machined metal, 2 mm 3D-printed PLA); set your own with min_web_mm';

/** A load case, fixed when a part starts: faces clamped, and forces spread evenly over faces. */
export function validateLoadCase(lc) {
  const errs = [];
  if (!lc || typeof lc !== 'object' || Array.isArray(lc)) return ['load_case must be an object { fixed, loads }'];
  for (const k of Object.keys(lc)) if (!['fixed', 'loads', 'note'].includes(k)) errs.push(`load_case: unknown key "${k}" (allowed: fixed, loads, note)`);
  if (!Array.isArray(lc.fixed) || !lc.fixed.length || lc.fixed.length > 4 || !lc.fixed.every(f => FACE_NAMES.has(f))) errs.push(`load_case.fixed must list 1 to 4 faces from ${[...FACE_NAMES].join(', ')}`);
  if (!Array.isArray(lc.loads) || !lc.loads.length || lc.loads.length > 4) errs.push('load_case.loads must list 1 to 4 loads');
  else lc.loads.forEach((l, i) => {
    if (!l || !FACE_NAMES.has(l.face)) errs.push(`load_case.loads[${i}].face must be one of ${[...FACE_NAMES].join(', ')}`);
    if (!Array.isArray(l?.force_n) || l.force_n.length !== 3 || !l.force_n.every(x => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= 1e6)) errs.push(`load_case.loads[${i}].force_n must be [fx, fy, fz] in newtons`);
    else if (Math.hypot(...l.force_n) === 0) errs.push(`load_case.loads[${i}].force_n is zero`);
    if (Array.isArray(lc.fixed) && lc.fixed.includes(l?.face)) errs.push(`load_case.loads[${i}] is on a clamped face`);
  });
  return errs;
}
const FACE_NAMES = new Set(['top', 'bottom', 'front', 'back', 'left', 'right', 'base', 'wall', 'wall_back']);

/** Why a strength quantity has no number for a version (judged NOT_CHECKED), or null if it has one. */
const strengthGap = (v, converged) => (!v.fea ? 'no load case was given when the part was started'
  : !v.fea.ok ? `the strength analysis did not run: ${v.fea.reason}`
    : !v.fea[converged] ? `the two meshes disagree by ${(v.fea[converged.replace('converged', 'change')] * 100).toFixed(1)} % (more than ${v.fea.convergence_tol * 100} %): not converged, often a sharp inside corner; add a fillet`
      : null);

export const QUANTITIES = {
  mass_kg: { unit: 'kg', read: v => v.mass_kg },
  volume_mm3: { unit: 'mm³', read: v => v.props?.volume_mm3 },
  size_x_mm: { unit: 'mm', read: v => v.props?.bbox_mm?.size?.[0] },
  size_y_mm: { unit: 'mm', read: v => v.props?.bbox_mm?.size?.[1] },
  size_z_mm: { unit: 'mm', read: v => v.props?.bbox_mm?.size?.[2] },
  min_web_mm: { unit: 'mm', read: v => v.props?.webs?.min_mm },
  max_stress_mpa: { unit: 'MPa', strength: true, read: v => (strengthGap(v, 'stress_converged') ? undefined : v.fea.max_von_mises_mpa), gap: v => strengthGap(v, 'stress_converged') },
  safety_factor: { unit: '', strength: true, read: v => (strengthGap(v, 'stress_converged') ? undefined : v.fea.safety_factor), gap: v => strengthGap(v, 'stress_converged') },
  max_deflection_mm: { unit: 'mm', strength: true, read: v => (strengthGap(v, 'deflection_converged') ? undefined : v.fea.max_deflection_mm), gap: v => strengthGap(v, 'deflection_converged') },
};

const BASES = {
  plate: ['size'], block: ['size'], cylinder: ['radius', 'height'], l_bracket: ['width', 'base_depth', 'wall_height', 'thickness'],
};
const FEATURES = {
  hole: ['diameter'], hole_grid: ['diameter', 'count', 'pitch'], hole_circle: ['diameter', 'count', 'radius'],
  pocket: ['size'], slot: ['width', 'length'], boss: ['radius', 'height'], fillet: ['radius'], chamfer: ['length'],
};

/**
 * Check a proposal's shape before any process runs. The worker checks again: design files are hostile.
 * Returns a list of problems (empty = acceptable to build).
 */
export function validateGeometry(geom) {
  const errs = [];
  if (!geom || typeof geom !== 'object' || Array.isArray(geom)) return ['the proposal must be an object with base and features'];
  for (const k of Object.keys(geom)) if (!['base', 'features', 'units', 'note'].includes(k)) errs.push(`unknown key "${k}" (allowed: base, features, units, note)`);
  if (geom.units !== undefined && geom.units !== 'mm') errs.push('units must be mm');
  const b = geom.base;
  if (!b || typeof b !== 'object') errs.push('base is required');
  else if (!BASES[b.type]) errs.push(`base.type must be one of ${Object.keys(BASES).join(', ')}`);
  else for (const k of BASES[b.type]) if (b[k] === undefined) errs.push(`base.${k} is required for ${b.type}`);
  const f = geom.features ?? [];
  if (!Array.isArray(f)) errs.push('features must be a list');
  else {
    if (f.length > 64) errs.push('at most 64 features');
    f.forEach((x, i) => {
      if (!x || typeof x !== 'object' || !FEATURES[x.type]) errs.push(`features[${i}].type must be one of ${Object.keys(FEATURES).join(', ')}`);
      else for (const k of FEATURES[x.type]) if (x[k] === undefined) errs.push(`features[${i}].${k} is required for ${x.type}`);
    });
  }
  if (JSON.stringify(geom).length > 64_000) errs.push('the proposal is too large');
  return errs;
}

/** Check requirements when a part is started. */
export function validateRequirements(reqs) {
  const errs = [];
  if (!Array.isArray(reqs) || reqs.length === 0) return ['give at least one requirement'];
  if (reqs.length > 32) errs.push('at most 32 requirements');
  const ids = new Set();
  reqs.forEach((r, i) => {
    if (!r || typeof r !== 'object') { errs.push(`requirements[${i}] must be an object`); return; }
    if (typeof r.id !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(r.id)) errs.push(`requirements[${i}].id must be a short name (letters, digits, _ or -)`);
    else if (ids.has(r.id)) errs.push(`requirements[${i}].id "${r.id}" is used twice`); else ids.add(r.id);
    if (!QUANTITIES[r.quantity]) errs.push(`requirements[${i}].quantity must be one of ${Object.keys(QUANTITIES).join(', ')}`);
    if (!['<=', '>=', 'between'].includes(r.op)) errs.push(`requirements[${i}].op must be <=, >= or between`);
    const nums = r.op === 'between' ? r.value : [r.value];
    if (!Array.isArray(nums) || nums.length !== (r.op === 'between' ? 2 : 1) || !nums.every(n => typeof n === 'number' && Number.isFinite(n))) {
      errs.push(`requirements[${i}].value must be ${r.op === 'between' ? '[low, high]' : 'a number'}`);
    } else if (r.op === 'between' && nums[0] > nums[1]) errs.push(`requirements[${i}].value low is above high`);
  });
  return errs;
}

/** Judge one requirement against a built (or failed) version. */
export function judge(req, version) {
  const q = QUANTITIES[req.quantity];
  const limit = req.op === 'between' ? `${req.value[0]} .. ${req.value[1]} ${q.unit}` : `${req.op} ${req.value} ${q.unit}`;
  if (version.state !== 'built') return { id: req.id, quantity: req.quantity, limit, verdict: 'ERROR', reason: 'the part did not build' };
  if (req.quantity === 'min_web_mm' && version.props?.webs?.cuts === 0) {
    return { id: req.id, quantity: req.quantity, limit, verdict: 'PASS', detail: 'no holes, slots or pockets: nothing to clash' };
  }
  const m = q.read(version);
  if (typeof m !== 'number' || !Number.isFinite(m)) return { id: req.id, quantity: req.quantity, limit, verdict: 'NOT_CHECKED', reason: q.gap?.(version) ?? 'not measured for this version' };
  const ok = req.op === '<=' ? m <= req.value : req.op === '>=' ? m >= req.value : m >= req.value[0] && m <= req.value[1];
  const margin = req.op === '<=' ? req.value - m : req.op === '>=' ? m - req.value : Math.min(m - req.value[0], req.value[1] - m);
  const out = { id: req.id, quantity: req.quantity, measured: m, unit: q.unit, limit, verdict: ok ? 'PASS' : 'FAIL', margin };
  if (q.strength) out.detail = req.quantity === 'max_deflection_mm'
    ? `largest deflection at (${version.fea.max_deflection_at_mm.map(x => x.toFixed(1)).join(', ')}) mm; meshes agree to ${(version.fea.deflection_change * 100).toFixed(1)} %`
    : `peak von Mises ${version.fea.max_von_mises_mpa.toFixed(1)} MPa at (${version.fea.max_stress_at_mm.map(x => x.toFixed(1)).join(', ')}) mm against yield ${version.fea.yield_mpa} MPa; meshes agree to ${(version.fea.stress_change * 100).toFixed(1)} %`;
  if (req.quantity === 'min_web_mm') {
    const thin = (version.props?.webs?.thinnest ?? []).filter(t => !ok ? t.web_mm < (req.op === 'between' ? req.value[0] : req.value) : true).slice(0, ok ? 1 : 4);
    out.detail = thin.map(t => `${t.between[0]} to ${t.between[1] === 'edge' ? 'the outside' : t.between[1] === 'floor' ? 'the floor under it' : t.between[1]}: ${t.web_mm < 1e-3 ? 'they overlap' : `${t.web_mm.toFixed(2)} mm`}`).join('; ');
  }
  return out;
}

/** The Python that has build123d: KINUX_PYTHON, else the repo's .venv, else python3. */
export function partPython() {
  if (process.env.KINUX_PYTHON) return process.env.KINUX_PYTHON;
  const venv = join(ROOT, '.venv', 'bin', 'python');
  return existsSync(venv) ? venv : 'python3';
}

/** Build one spec in a fresh process. Resolves { state: 'built', props } or { state: 'error', code, message }. */
export function runWorker(specFile, outDir, { python = partPython(), timeoutMs = 120_000 } = {}) {
  return new Promise(res => {
    const child = spawn(python, ['-I', WORKER, specFile, outDir], {
      cwd: outDir, stdio: ['ignore', 'ignore', 'pipe'],
      env: { PATH: '/usr/bin:/bin', HOME: outDir, OMP_NUM_THREADS: '1', PYTHONHASHSEED: '0', PYTHONWARNINGS: 'ignore' },
    });
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stderr.on('data', d => { err = (err + d).slice(-8000); });
    child.on('error', e => { clearTimeout(timer); res({ state: 'error', code: 'no_python', message: e.message }); });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      const line = err.split('\n').reverse().find(l => l.startsWith('KINUX_PART_ERROR '));
      if (code === 0 && existsSync(join(outDir, 'props.json'))) {
        try { return res({ state: 'built', props: JSON.parse(readFileSync(join(outDir, 'props.json'), 'utf8')) }); }
        catch (e) { return res({ state: 'error', code: 'bad_props', message: e.message }); }
      }
      if (signal === 'SIGKILL') return res({ state: 'error', code: 'timeout', message: `the build took longer than ${timeoutMs / 1000} s` });
      if (line) { const m = /^KINUX_PART_ERROR ([a-z_]+): (.*)$/.exec(line); return res({ state: 'error', code: m?.[1] ?? 'worker', message: m?.[2] ?? line }); }
      res({ state: 'error', code: 'worker', message: (err.trim().split('\n').pop() || `exit ${code ?? signal}`).slice(0, 500) });
    });
  });
}

const sha = s => createHash('sha256').update(s).digest('hex');

/** A part session: parts with fixed requirements, and numbered versions on disk under dir. */
export function createPartStudio(dir, { python, onChange = () => {}, display = f => f } = {}) {
  mkdirSync(dir, { recursive: true });
  const parts = new Map();
  let latest = null;
  let busy = false;

  /** Strength of one built version under the part's load case (workers/fea/part-fea.mjs). */
  async function strength(p, base, props, vdir) {
    const m = MATERIALS[p.material];
    for (const f of [...p.load_case.fixed, ...p.load_case.loads.map(l => l.face)]) {
      if (!props.planes?.[f]) return { ok: false, code: 'face_not_on_part', reason: `this part has no "${f}" face (it has ${Object.keys(props.planes ?? {}).join(', ')})` };
    }
    // Mesh size from the thinnest section: a little under the base thickness, never above a tenth of the part.
    const t = base.type === 'l_bracket' ? base.thickness : base.type === 'cylinder' ? Math.min(base.radius, base.height) : Math.min(...base.size);
    const web = props.webs?.min_mm > 0 ? props.webs.min_mm : Infinity;
    const size = Math.max(0.6, Math.min(t / 1.5, web * 1.5, Math.max(...props.bbox_mm.size) / 10));
    let r;
    try {
      r = await analysePart({ stepFile: join(vdir, 'part.step'), planes: props.planes, loadCase: p.load_case,
        material: { E_mpa: m.youngs_gpa * 1000, nu: m.poisson }, size });
    } catch (e) { r = { ok: false, code: 'fea_crashed', reason: e.message }; }
    if (!r.ok) return { ok: false, code: r.code, reason: r.reason };
    return { ...r, yield_mpa: m.yield_mpa, safety_factor: m.yield_mpa / r.max_von_mises_mpa, load_case: p.load_case,
      material_source: m.source };
  }

  function summary(p) {
    const last = p.versions.at(-1);
    return { part_id: p.id, name: p.name, purpose: p.purpose, material: p.material, versions: p.versions.length,
      latest: last ? versionSummary(p, last) : null, requirements: p.requirements, load_case: p.load_case };
  }
  function versionSummary(p, v) {
    return { part_id: p.id, version: v.n, state: v.state, meets_requirements: v.meets, note: v.note,
      ...(v.state === 'built' ? { mass_kg: v.mass_kg, size_mm: v.props.bbox_mm.size, volume_mm3: v.props.volume_mm3 } : { error: v.error }),
      ...(v.fea ? { strength: v.fea.ok ? { max_von_mises_mpa: v.fea.max_von_mises_mpa, safety_factor: v.fea.safety_factor, max_deflection_mm: v.fea.max_deflection_mm,
        stress_converged: v.fea.stress_converged, deflection_converged: v.fea.deflection_converged, stress_change: v.fea.stress_change, deflection_change: v.fea.deflection_change,
        max_stress_at_mm: v.fea.max_stress_at_mm, nodes: v.fea.meshes.at(-1).nodes, notes: v.fea.notes } : { error: v.fea.reason } } : {}),
      verdicts: v.verdicts, files: v.state === 'built' ? { step: display(join(dir, v.dir, 'part.step')), glb: display(join(dir, v.dir, 'part.glb')), stl: display(join(dir, v.dir, 'part.stl')) } : null,
      viewer_path: v.state === 'built' ? `parts/${v.dir}/part.glb` : null,
      spec_sha256: v.spec_sha256 };
  }

  return {
    get latest() { return latest; },
    get parts() { return parts; },

    start({ name, purpose = '', material, requirements, min_web_mm, load_case }) {
      if (typeof name !== 'string' || !name.trim() || name.length > 100) throw Object.assign(new Error('name is required (at most 100 characters)'), { code: 'bad_name' });
      if (!MATERIALS[material]) throw Object.assign(new Error(`material must be one of ${Object.keys(MATERIALS).join(', ')}`), { code: 'bad_material' });
      const errs = validateRequirements(requirements);
      if ((requirements ?? []).some(r => r?.id === 'min_web' || r?.quantity === 'min_web_mm')) errs.push('min_web is built in; set its value with min_web_mm');
      if (min_web_mm !== undefined && !(typeof min_web_mm === 'number' && min_web_mm >= 0.3 && min_web_mm <= 50)) errs.push('min_web_mm must be a number from 0.3 to 50');
      if (load_case !== undefined) errs.push(...validateLoadCase(load_case));
      if (load_case === undefined && (requirements ?? []).some(r => QUANTITIES[r?.quantity]?.strength)) errs.push('a strength requirement needs a load_case (which faces are fixed, and the forces)');
      if (errs.length) throw Object.assign(new Error(errs.join('; ')), { code: 'bad_requirements' });
      // Every part gets the web check: cuts may not overlap or leave walls thinner than this. Fixed like the rest.
      requirements = [...requirements, { id: 'min_web', quantity: 'min_web_mm', op: '>=', value: min_web_mm ?? MATERIALS[material].min_web_mm,
        builtin: true, source: min_web_mm === undefined ? MIN_WEB_SOURCE : 'set by the person' }];
      const id = `p${randomBytes(4).toString('hex')}`;
      const p = { id, name: name.trim(), purpose: String(purpose).slice(0, 1000), material, requirements: JSON.parse(JSON.stringify(requirements)),
        load_case: load_case ? JSON.parse(JSON.stringify(load_case)) : null,
        versions: [], dir: join(dir, id), started: new Date().toISOString() };
      mkdirSync(p.dir, { recursive: true });
      writeFileSync(join(p.dir, 'part.json'), JSON.stringify({ id, name: p.name, purpose: p.purpose, material, material_data: MATERIALS[material],
        requirements: p.requirements, load_case: p.load_case, grammar_version: GRAMMAR_VERSION, started: p.started }, null, 2));
      parts.set(id, p);
      latest = id;
      onChange();
      return summary(p);
    },

    async propose(partId, geometry) {
      const p = parts.get(partId);
      if (!p) throw Object.assign(new Error(`no part ${partId}`), { code: 'unknown_part' });
      const errs = validateGeometry(geometry);
      if (errs.length) throw Object.assign(new Error(errs.join('; ')), { code: 'bad_proposal' });
      if (busy) throw Object.assign(new Error('a version is being built; wait for it'), { code: 'busy' });
      busy = true;
      try {
        const n = p.versions.length + 1;
        const vdir = join(p.dir, `v${n}`);
        mkdirSync(vdir, { recursive: true });
        const spec = { units: 'mm', base: geometry.base, features: geometry.features ?? [] };
        const text = JSON.stringify(spec, null, 2);
        writeFileSync(join(vdir, 'spec.json'), text);
        const r = await runWorker(join(vdir, 'spec.json'), vdir, { python });
        const v = { n, dir: `${p.id}/v${n}`, note: typeof geometry.note === 'string' ? geometry.note.slice(0, 500) : '', spec_sha256: sha(text), state: r.state };
        if (r.state === 'built') {
          v.props = r.props;
          v.mass_kg = r.props.volume_mm3 * 1e-9 * MATERIALS[p.material].density_kg_m3;
          if (p.load_case) v.fea = await strength(p, geometry.base, r.props, vdir);
        } else v.error = { code: r.code, message: r.message };
        v.verdicts = p.requirements.map(req => judge(req, v));
        v.meets = v.verdicts.every(x => x.verdict === 'PASS');
        if (v.fea) writeFileSync(join(vdir, 'strength.json'), JSON.stringify(v.fea, null, 2));
        writeFileSync(join(vdir, 'verdict.json'), JSON.stringify({ version: n, state: v.state, error: v.error ?? null, mass_kg: v.mass_kg ?? null,
          material: p.material, material_source: MATERIALS[p.material].source, verdicts: v.verdicts, meets_requirements: v.meets, note: v.note }, null, 2));
        p.versions.push(v);
        latest = p.id;
        onChange();
        return versionSummary(p, v);
      } finally { busy = false; }
    },

    history(partId) {
      const p = parts.get(partId ?? latest);
      if (!p) throw Object.assign(new Error('no part has been started'), { code: 'no_part' });
      return { ...summary(p), history: p.versions.map(v => versionSummary(p, v)) };
    },

    /** For the viewer's session page: the newest part and all its versions. */
    snapshot() {
      const p = latest ? parts.get(latest) : null;
      if (!p) return null;
      return { ...summary(p), material_data: MATERIALS[p.material], history: p.versions.map(v => versionSummary(p, v)) };
    },
  };
}

/** What kinux_part_brief returns: the grammar, the faces, the materials and the quantities, with an example. */
export function partBrief() {
  return {
    grammar_version: GRAMMAR_VERSION,
    units: 'mm (every length); angles in degrees',
    bases: {
      plate: { size: '[x, y, z]: centred on X and Y, from z = 0 up', faces: ['top', 'bottom', 'front', 'back', 'left', 'right'] },
      block: { size: '[x, y, z]: as plate', faces: ['top', 'bottom', 'front', 'back', 'left', 'right'] },
      cylinder: { radius: 'mm', height: 'mm, from z = 0 up', faces: ['top', 'bottom'] },
      l_bracket: { width: 'along X', base_depth: 'floor along Y', wall_height: 'wall along Z at the back of the floor', thickness: 'of floor and wall',
        inner_radius: 'optional: radius of the inside corner where floor meets wall; a sharp corner concentrates stress (and the strength check will not converge)',
        faces: ['base (top of the floor)', 'bottom', 'wall (its front)', 'wall_back'] },
    },
    features: {
      hole: '{ diameter, at: [[x, y], ...] (on the face, from its centre), face, depth?: mm or "through" (default), counterbore?: { diameter, depth } }',
      hole_grid: '{ diameter, count: [nx, ny], pitch: [px, py], center?: [x, y], face, depth?, counterbore? }',
      hole_circle: '{ diameter, count, radius, center?: [x, y], start_angle?, face, depth? }',
      pocket: '{ size: [x, y], at?: [x, y], angle?, face, depth: mm or "through" }',
      slot: '{ width, length (centre to centre), at?: [x, y], angle?, face, depth?: mm or "through" (default) }',
      boss: '{ radius, height, at?: [x, y], face } (adds material outward from the face)',
      fillet: '{ radius, edges: "vertical" | "outer_vertical" | "top" | "all" }',
      chamfer: '{ length, edges: as fillet }',
    },
    face_coordinates: 'x and y on a face are measured from the face centre: on top/base, +x is +X and +y is +Y; on front and wall, +x is +X and +y is up.',
    materials: Object.fromEntries(Object.entries(MATERIALS).map(([k, m]) => [k, { name: m.name, density_kg_m3: m.density_kg_m3, source: m.source }])),
    quantities: Object.fromEntries(Object.entries(QUANTITIES).map(([k, q]) => [k, q.unit])),
    checked: ['mass (kernel volume x material density)', 'size per axis', 'volume',
      'min_web (built in): every hole, slot and pocket must leave at least min_web_mm of material to every other cut, to the outside, and under a blind cut; overlapping cuts fail. A cut that removes no material is refused.'],
    strength: {
      load_case: '{ fixed: [faces], loads: [{ face, force_n: [fx, fy, fz] }] }: given once to kinux_start_part, fixed for the part. A fixed face is clamped (all directions); a load is a total force in newtons spread evenly over a face. Same face names as the features (top, bottom, base, wall, ...). Gravity: 1 kg is 9.81 N.',
      quantities: { max_stress_mpa: 'peak von Mises stress, MPa', safety_factor: 'yield / peak stress (no unit)', max_deflection_mm: 'largest displacement, mm' },
      how: 'Gmsh quadratic tetrahedra and CalculiX linear static, on two meshes; a quantity whose two meshes disagree by more than 10 % is NOT_CHECKED (not converged, usually a sharp inside corner: add a fillet). The elements touching a clamped face are left out of the peak stress (an artificial peak). Linear elastic: no yielding, buckling, fatigue or contact.',
      example: { fixed: ['bottom'], loads: [{ face: 'wall', force_n: [0, 0, -19.6] }] },
    },
    not_checked_yet: ['machinability for 3-axis CNC (next)', 'tolerances and fits', 'fatigue, buckling, contact, bolt preload'],
    example: {
      base: { type: 'l_bracket', width: 60, base_depth: 50, wall_height: 55, thickness: 5 },
      features: [
        { type: 'hole', face: 'wall', diameter: 23, at: [[0, 2]] },
        { type: 'hole_grid', face: 'wall', diameter: 3.4, count: [2, 2], pitch: [31, 31], center: [0, 2] },
        { type: 'slot', face: 'base', width: 5.5, length: 10, at: [-20, 0], angle: 90 },
        { type: 'fillet', edges: 'outer_vertical', radius: 3 },
      ],
      note: 'NEMA 17 mount: 22 mm pilot + clearance, M3 holes on the 31 mm square',
    },
  };
}
