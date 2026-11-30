// The part studio page: what viewer/app.mjs followSession shows when the session is designing a part
// (mcp/server.mjs --role part, engine/part.mjs). Every number on it comes from session.json, which the
// server builds from the kernel's measurements and the material table; nothing is computed here except
// unit formatting. The 3D view draws the version's own GLB, exported by the same kernel run.

import { el } from './dom.mjs';

let stage = null;        // { url, root, dispose } for the GLB on screen; kept across re-renders
let picked = null;       // { part_id, version } the person clicked, or null to follow the newest

const fmtMass = kg => (kg >= 1 ? `${kg.toFixed(3)} kg` : `${(kg * 1000).toFixed(1)} g`);
const fmtNum = (x, unit) => (typeof x !== 'number' ? '—' : `${Math.abs(x) >= 1000 ? x.toFixed(0) : Math.abs(x) >= 10 ? x.toFixed(1) : Math.abs(x) >= 1 ? x.toFixed(2) : x.toFixed(3)}${unit ? ` ${unit}` : ''}`);
// Mass limits arrive in kg from the engine ("<= 0.06 kg"); show them in the same unit as the measurement.
const massLimit = limit => limit.replace(/(-?\d+(?:\.\d+)?)(?= \.\.| kg)/g, n => fmtMass(Number(n)).replace(/ (g|kg)$/, '')).replace(/ kg$/, Number(limit.match(/-?\d+(?:\.\d+)?/)?.[0]) >= 1 ? ' kg' : ' g');
const tone = v => (v === 'PASS' ? 'good' : v === 'FAIL' || v === 'ERROR' ? 'bad' : 'warn');
const chip = (v, label = v) => el('span', { class: `kv-tag tone-${tone(v)}`, text: label });

/** The 3D part, built once per GLB URL and reused across re-renders. */
function partStage(url) {
  if (stage?.url === url) return stage.root;
  stage?.dispose?.();
  const holder = el('div', { class: 'pv-canvas' }, [el('p', { class: 'st-loading', text: 'Loading the 3D part…' })]);
  const root = el('div', { class: 'pv-3d', 'data-testid': 'part-3d', 'data-ready': 'false' }, [holder]);
  const entry = { url, root, dispose: null };
  stage = entry;
  Promise.all([
    import('three'),
    import('./vendor/three/addons/loaders/GLTFLoader.js'),
    import('./vendor/three/addons/controls/OrbitControls.js'),
    fetch(url).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); }),
  ]).then(([THREE, { GLTFLoader }, { OrbitControls }, buf]) => new Promise((res, rej) =>
    new GLTFLoader().parse(buf, '', gltf => res({ THREE, OrbitControls, gltf }), rej)))
    .then(({ THREE, OrbitControls, gltf }) => {
      if (stage !== entry) return;
      const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: true });
      renderer.setPixelRatio(globalThis.devicePixelRatio || 1);
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.1;
      const scene = new THREE.Scene();
      scene.add(new THREE.HemisphereLight(0xe8f0ff, 0x1a1f2a, 1.5));
      const sun = new THREE.DirectionalLight(0xffffff, 2.4); sun.position.set(0.5, 1, 0.7); scene.add(sun);
      const rim = new THREE.DirectionalLight(0x9cc8ff, 1.0); rim.position.set(-0.8, 0.4, -0.6); scene.add(rim);
      const metal = new THREE.MeshStandardMaterial({ color: 0xc9ced6, metalness: 0.55, roughness: 0.38 });
      gltf.scene.traverse(m => { if (m.isMesh) m.material = metal; });
      scene.add(gltf.scene);
      const edges = [];
      gltf.scene.traverse(m => {
        if (!m.isMesh) return;
        const e = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 30), new THREE.LineBasicMaterial({ color: 0x2a3546 }));
        e.applyMatrix4(m.matrixWorld); edges.push(e);
      });
      for (const e of edges) scene.add(e);
      const box = new THREE.Box3().setFromObject(gltf.scene);
      const centre = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3()).length() || 1;
      const camera = new THREE.PerspectiveCamera(32, 1.6, size / 500, size * 50);
      const dist = (size / 2) / Math.tan((32 * Math.PI) / 360) * 1.15;
      camera.position.copy(centre).add(new THREE.Vector3(0.55, 0.5, 0.68).normalize().multiplyScalar(dist));
      const grid = new THREE.GridHelper(size * 3, 30, 0x1f3a66, 0x14223d);
      grid.position.set(centre.x, box.min.y - size * 0.02, centre.z);
      grid.material.transparent = true; grid.material.opacity = 0.5;
      scene.add(grid);
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.target.copy(centre); controls.update();
      holder.replaceChildren(renderer.domElement);
      let raf = 0, alive = true;
      const fit = () => {
        if (!alive) return;
        if (!renderer.domElement.isConnected) { raf = requestAnimationFrame(fit); return; }
        const w = holder.clientWidth || 640, h = holder.clientHeight || 420;
        renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
        renderer.render(scene, camera);
      };
      controls.addEventListener('change', () => renderer.render(scene, camera));
      const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null;
      ro?.observe(holder);
      fit();
      root.dataset.ready = 'true';
      entry.dispose = () => { alive = false; cancelAnimationFrame(raf); ro?.disconnect(); controls.dispose(); renderer.dispose(); };
    })
    .catch(err => { holder.replaceChildren(el('p', { class: 'st-loading', text: `Could not load the 3D part: ${err.message}` })); root.dataset.ready = 'error'; });
  return root;
}

/** Render the part page for a session snapshot. `base` is the viewer page's URL, for the part files. */
export function renderPartPage(part, { base, rerender }) {
  const history = part.history ?? [];
  if (picked && picked.part_id !== part.part_id) picked = null;
  const shownV = (picked && history.find(v => v.version === picked.version)) || history.at(-1) || null;
  const followingLatest = !picked || shownV === history.at(-1);
  const fileUrl = (v, f) => new URL(`../parts/${part.part_id}/v${v.version}/${f}`, base).href;

  const header = el('header', { class: 'pv-head' }, [
    el('div', {}, [
      el('div', { class: 'pv-title', text: part.name }),
      el('div', { class: 'pv-sub', text: `${part.material_data?.name ?? part.material} · ${history.length} version${history.length === 1 ? '' : 's'}` }),
    ]),
    shownV ? chip(shownV.meets_requirements ? 'PASS' : shownV.state === 'error' ? 'ERROR' : 'FAIL',
      shownV.meets_requirements ? `v${shownV.version} meets every requirement` : shownV.state === 'error' ? `v${shownV.version} did not build` : `v${shownV.version} fails a requirement`) : null,
  ]);

  const left = el('section', { class: 'pv-col pv-left' }, [
    el('h3', { text: 'Purpose' }), el('p', { class: 'pv-text', text: part.purpose || '—' }),
    el('h3', { text: 'Material' }),
    el('p', { class: 'pv-text', text: `${part.material_data?.name ?? part.material}: ${part.material_data?.density_kg_m3 ?? '?'} kg/m³` }),
    el('p', { class: 'pv-muted', text: part.material_data?.source ?? '' }),
    el('h3', { text: 'Requirements (fixed for this part)' }),
    el('ul', { class: 'pv-reqs', 'data-testid': 'part-requirements' }, (part.requirements ?? []).map(r =>
      el('li', { text: r.builtin ? `${r.id}: cuts may not overlap; thinnest wall >= ${r.value} mm (built in)` : `${r.id}: ${r.quantity} ${r.op === 'between' ? `between ${r.value[0]} and ${r.value[1]}` : `${r.op} ${r.value}`}` }))),
    el('h3', { text: 'Load case (fixed for this part)' }),
    part.load_case
      ? el('ul', { class: 'pv-reqs', 'data-testid': 'part-load-case' }, [
        el('li', { text: `Clamped: ${part.load_case.fixed.join(', ')}` }),
        ...part.load_case.loads.map(l => el('li', { text: `${Math.hypot(...l.force_n).toFixed(1)} N on ${l.face} (${l.force_n.map(x => x.toFixed(1)).join(', ')})` }))])
      : el('p', { class: 'pv-muted', text: 'None: strength is not checked for this part.' }),
    el('h3', { text: 'Not checked yet' }),
    el('p', { class: 'pv-muted', text: `${part.load_case ? '' : 'Strength under load, '}machinability, fits and tolerances; fatigue, buckling and contact.` }),
  ]);

  const middle = el('section', { class: 'pv-col pv-mid' }, shownV?.state === 'built'
    ? [partStage(fileUrl(shownV, 'part.glb')),
      el('div', { class: 'pv-measure', 'data-testid': 'part-measure' }, [
        el('span', { text: `Mass ${fmtMass(shownV.mass_kg)}` }),
        el('span', { text: `Size ${shownV.size_mm.map(x => fmtNum(x)).join(' × ')} mm` }),
        el('span', { text: `Volume ${fmtNum(shownV.volume_mm3, 'mm³')}` }),
        el('a', { href: fileUrl(shownV, 'part.step'), download: `${part.name.replace(/[^A-Za-z0-9_-]+/g, '-')}-v${shownV.version}.step`, text: 'STEP' }),
        el('a', { href: fileUrl(shownV, 'part.stl'), download: `${part.name.replace(/[^A-Za-z0-9_-]+/g, '-')}-v${shownV.version}.stl`, text: 'STL' }),
      ])]
    : shownV
      ? [el('div', { class: 'pv-error', 'data-testid': 'part-error' }, [el('h3', { text: `Version ${shownV.version} did not build` }),
        el('p', { text: `${shownV.error?.code ?? 'error'}: ${shownV.error?.message ?? ''}` }),
        el('p', { class: 'pv-muted', text: 'The agent reads this reason and proposes a changed design.' })])]
      : [el('p', { class: 'pv-muted pv-wait', text: 'No version yet: the agent is designing the first one.' })]);

  const verdicts = shownV ? el('table', { class: 'kv-table pv-verdicts', 'data-testid': 'part-verdicts' }, [
    el('thead', {}, [el('tr', {}, ['Requirement', 'Measured', 'Limit', 'Verdict'].map(h => el('th', { text: h })))]),
    el('tbody', {}, shownV.verdicts.flatMap(v => [el('tr', {}, [
      el('td', { text: v.id }),
      el('td', { text: v.measured === undefined ? '—' : v.quantity === 'mass_kg' ? fmtMass(v.measured) : fmtNum(v.measured, v.unit) }),
      el('td', { text: v.quantity === 'mass_kg' ? massLimit(v.limit) : v.limit }),
      el('td', {}, [chip(v.verdict)]),
    ]), v.detail ? el('tr', { class: `pv-detail tone-${tone(v.verdict)}` }, [el('td', { colspan: '4', 'data-testid': `part-detail-${v.id}`, text: v.detail })]) : null].filter(Boolean))),
  ]) : null;

  const versions = el('ol', { class: 'pv-versions', 'data-testid': 'part-versions' }, history.slice().reverse().map(v =>
    el('li', { class: `pv-ver${v === shownV ? ' active' : ''}`, 'data-version': String(v.version),
      onclick: () => { picked = v === history.at(-1) ? null : { part_id: part.part_id, version: v.version }; rerender(); } }, [
      el('div', { class: 'pv-ver-top' }, [el('b', { text: `v${v.version}` }),
        chip(v.meets_requirements ? 'PASS' : v.state === 'error' ? 'ERROR' : 'FAIL', v.meets_requirements ? 'meets' : v.state === 'error' ? 'error' : 'fails'),
        v.state === 'built' ? el('span', { class: 'pv-muted', text: fmtMass(v.mass_kg) }) : null]),
      v.note ? el('div', { class: 'pv-note', text: v.note }) : null,
    ])));

  const right = el('section', { class: 'pv-col pv-right' }, [
    el('h3', { text: shownV ? `Version ${shownV.version}${followingLatest ? ' (newest)' : ''}` : 'Versions' }),
    verdicts,
    shownV?.strength ? el('div', { class: 'pv-strength', 'data-testid': 'part-strength' }, shownV.strength.error
      ? [el('h3', { text: 'Strength' }), el('p', { class: 'pv-muted', text: `Not run: ${shownV.strength.error}` })]
      : [el('h3', { text: 'Strength (CalculiX)' }),
        el('div', { class: 'pv-kv' }, [
          el('span', { text: 'Peak stress' }), el('b', { text: `${shownV.strength.max_von_mises_mpa.toFixed(1)} MPa${shownV.strength.stress_converged ? '' : ' (not converged)'}` }),
          el('span', { text: 'Safety factor' }), el('b', { text: `${shownV.strength.safety_factor.toFixed(1)} on yield` }),
          el('span', { text: 'Largest deflection' }), el('b', { text: `${shownV.strength.max_deflection_mm.toFixed(3)} mm${shownV.strength.deflection_converged ? '' : ' (not converged)'}` }),
          el('span', { text: 'Meshes agree' }), el('b', { text: `stress ${(shownV.strength.stress_change * 100).toFixed(1)} %, deflection ${(shownV.strength.deflection_change * 100).toFixed(1)} %` }),
          el('span', { text: 'Mesh' }), el('b', { text: `${shownV.strength.nodes.toLocaleString()} nodes` }),
        ]),
        el('p', { class: 'pv-muted', text: (shownV.strength.notes ?? []).join(' ') })]) : null,
    shownV?.note ? el('p', { class: 'pv-text', text: `Agent's note: ${shownV.note}` }) : null,
    el('h3', { text: 'History' }),
    versions,
    !followingLatest ? el('button', { type: 'button', class: 'layout-btn', onclick: () => { picked = null; rerender(); }, text: 'Follow the newest version' }) : null,
  ]);

  return el('div', { class: 'pv-page', 'data-testid': 'part-page' }, [header, el('div', { class: 'pv-grid' }, [left, middle, right])]);
}
