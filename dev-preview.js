// Local preview: the real panel and full-page QC dashboard with strictly local-only fixture data.
// Usage: node dev-preview.js (or PORT=4179 node dev-preview.js)
//   Panel preview:     http://localhost:4178
//   Dashboard preview: http://localhost:4178/dashboard
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import * as rules from './src/core/inspection.js';
import { buildImpactGraph } from './src/core/graph.js';

const bridge = { name: 'bridge', setup(b) {
  b.onResolve({ filter: /^@forge\/bridge$/ }, () => ({ path: 'bridge', namespace: 'mock' }));
  b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: `
    export const router = { open: async (u) => console.log('open', u) };
    export const view = { theme: { enable: async () => {} } };
    const endpoint = location.pathname.startsWith('/dashboard') ? '/invoke-dashboard' : '/invoke';
    export const invoke = async (name, payload) => { const r = await fetch(endpoint, { method: 'POST', body: JSON.stringify({ name, payload }) }); if (!r.ok) throw new Error(await r.text()); return r.json(); };` }));
} };

// Load real local sample defect JPEG if available, fallback to tiny valid JPEG
let SAMPLE_JPEG = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
try {
  const buf = readFileSync('../demo-assets/open-seam.jpg');
  if (buf.length > 0 && buf.length < 1_500_000) SAMPLE_JPEG = buf.toString('base64');
} catch { /* fallback tiny jpeg */ }

const backend = { name: 'backend', setup(b) {
  b.onResolve({ filter: /^@forge\/(kvs|resolver|api)$/ }, (a) => ({ path: a.path, namespace: 'mock' }));
  b.onLoad({ filter: /kvs/, namespace: 'mock' }, () => ({ contents: `
    export const __store = new Map();
    const set = (k, v) => { if (Buffer.byteLength(JSON.stringify(v), 'utf8') > 240 * 1024) throw new Error('value too large'); __store.set(k, JSON.stringify(v)); };
    export const WhereConditions = { beginsWith: (prefix) => ({ prefix }) };
    export const kvs = {
      get: async (k) => __store.has(k) ? JSON.parse(__store.get(k)) : undefined,
      set: async (k, v, o) => { if (o?.keyPolicy === 'FAIL_IF_EXISTS' && __store.has(k)) throw new Error('exists'); set(k, v); },
      delete: async (k) => { __store.delete(k); },
      query() {
        let prefix = '';
        const q = {
          where: (_f, cond) => { prefix = cond?.prefix ?? ''; return q; },
          limit: () => q,
          cursor: () => q,
          getMany: async () => ({
            results: [...__store.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, val]) => ({ key, value: JSON.parse(val) })),
            nextCursor: undefined,
          }),
        };
        return q;
      },
      transact() { const ops = []; const t = { set: (k, v) => { ops.push([k, v]); return t; }, execute: async () => ops.forEach((o) => set(...o)) }; return t; },
    };` }));
  b.onLoad({ filter: /api/, namespace: 'mock' }, () => ({ contents: `
    export const route = (s, ...v) => String.raw({ raw: s }, ...v);
    export const __issues = new Map([
      ['1', { id: '1', key: 'SHIP-11', fields: { summary: 'Demo PO-2045: 2,400 polo shirts (try this one yourself)', issuetype: {}, project: { id: '1', key: 'SHIP' } } }],
    ]);
    const answer = (path, o) => {
      if (path.includes('/bulkfetch')) {
        const parsed = o?.body ? JSON.parse(o.body) : {};
        const ids = parsed.issueIdsOrKeys ?? [];
        return { issues: ids.map((id) => __issues.get(String(id))).filter(Boolean) };
      }
      if (o) {
        const created = { id: '999', key: 'SHIP-999', fields: { summary: 'Corrective fix ticket', project: { id: '1', key: 'SHIP' } } };
        __issues.set(created.id, created);
        return { id: created.id, key: created.key };
      }
      if (path.includes('mypermissions')) return { permissions: { EDIT_ISSUES: { havePermission: true } } };
      if (path.includes('/project/')) return { issueTypes: [{ id: '1', name: 'Task' }, { id: '2', name: 'Sub-task', subtask: true }] };
      const id = path.split('/issue/')[1]?.split('?')[0];
      return __issues.get(String(id)) ?? __issues.get('1');
    };
    export default { asUser: () => ({ requestJira: async (p, o) => ({ ok: true, json: async () => answer(p, o) }) }) };` }));
  b.onLoad({ filter: /resolver/, namespace: 'mock' }, () => ({ contents: `
    export default class { defs = {}; define(n, f) { this.defs[n] = f; } getDefinitions() { return this.defs; } }` }));
} };

const bundle = async (options) => (await build({ bundle: true, write: false, ...options })).outputFiles[0].text;
const panelPage = await bundle({ entryPoints: ['static/panel/src/main.js'], plugins: [bridge], format: 'iife' });
const dashPage = await bundle({ entryPoints: ['static/dashboard/src/main.js'], plugins: [bridge], format: 'iife' });
const code = await bundle({
  stdin: {
    contents: `
      export { handler } from './src/panel.js';
      export { handler as dashboardHandler } from './src/dashboard.js';
      export { validate } from './src/gate.js';
      export { __store } from '@forge/kvs';
      export { __issues } from '@forge/api';
    `,
    resolveDir: '.',
  },
  plugins: [backend],
  format: 'esm',
  platform: 'node',
});
const { handler, dashboardHandler, validate, __store, __issues } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

// Strictly local-only 32 realistic fixture shipments across 4 projects, 6 suppliers, and 75 days.
const FIXTURES = [
  // [project, supplier, product, lot, cartons, daysAgo, mode]
  ['SHIP', 'Northwind Apparel', 'denim jackets', 3000, 60, 1, 'fail'],
  ['SHIP', 'Blue Kiln Ceramics', 'ceramic mugs', 1200, 50, 2, 'pass'],
  ['SHIP', 'Northwind Apparel', 'cotton shirts', 5000, 100, 3, 'repass'],
  ['ELEC', 'Lumen Works', 'desk lamps', 800, 40, 1, 'open'],
  ['GAR', 'Atlas Knitwear', 'fleece hoodies', 2500, 400, 2, 'mismatch'],
  ['GAR', 'Pacific Textiles', 'linen trousers', 1800, 60, 4, 'pass'],
  ['HOME', 'Nordic Woodcraft', 'oak dining chairs', 400, 80, 5, 'pass'],
  ['SHIP', 'Northwind Apparel', 'polo shirts', 2400, 60, 6, 'fail'],
  ['ELEC', 'Lumen Works', 'LED ceiling panels', 1500, 75, 7, 'repass'],
  ['GAR', 'Atlas Knitwear', 'merino sweaters', 1000, 50, 8, 'pass'],
  ['HOME', 'Blue Kiln Ceramics', 'stoneware plates', 2000, 80, 9, 'pass'],
  ['SHIP', 'Pacific Textiles', 'canvas tote bags', 4000, 80, 11, 'fastpass'],
  ['ELEC', 'Lumen Works', 'smart dimmer switches', 3200, 64, 12, 'pass'],
  ['GAR', 'Northwind Apparel', 'chino shorts', 2200, 55, 14, 'fail'],
  ['HOME', 'Nordic Woodcraft', 'walnut side tables', 300, 60, 16, 'pass'],
  ['SHIP', 'Atlas Knitwear', 'zip-up cardigans', 1600, 40, 18, 'repass'],
  ['GAR', 'Pacific Textiles', 'oxford shirts', 3500, 70, 20, 'pass'],
  ['HOME', 'Blue Kiln Ceramics', 'porcelain bowls', 2800, 70, 22, 'pass'],
  ['ELEC', 'Lumen Works', 'wall sconces', 900, 45, 25, 'open'],
  ['SHIP', 'Northwind Apparel', 'twill overshirts', 1400, 35, 28, 'repass'],
  ['GAR', 'Atlas Knitwear', 'ribbed beanies', 6000, 120, 31, 'pass'],
  ['HOME', 'Nordic Woodcraft', 'bar stools', 250, 50, 34, 'pass'],
  ['SHIP', 'Pacific Textiles', 'poplin blouses', 2100, 70, 38, 'pass'],
  ['ELEC', 'Lumen Works', 'pendant lights', 700, 35, 42, 'fail'],
  ['GAR', 'Northwind Apparel', 'cargo pants', 2600, 65, 45, 'repass'],
  ['HOME', 'Blue Kiln Ceramics', 'espresso cups', 3000, 75, 49, 'pass'],
  ['SHIP', 'Atlas Knitwear', 'thermal crewnecks', 1900, 48, 52, 'pass'],
  ['GAR', 'Pacific Textiles', 'jersey tees', 4500, 90, 56, 'pass'],
  ['HOME', 'Nordic Woodcraft', 'bookshelf units', 180, 45, 60, 'pass'],
  ['ELEC', 'Lumen Works', 'track spotlights', 1100, 55, 64, 'repass'],
  ['SHIP', 'Northwind Apparel', 'rain parkas', 1300, 65, 68, 'pass'],
  ['GAR', 'Blue Kiln Ceramics', 'tea pitchers', 950, 38, 72, 'pass'],
];

const DEFECT_TYPES = [
  ['Open seam', 'major'],
  ['Broken zip', 'major'],
  ['Stain', 'major'],
  ['Loose thread', 'minor'],
  ['Glaze pinhole', 'minor'],
  ['Wrong care label', 'major'],
  ['Flickering LED driver', 'critical'],
  ['Scratch on finish', 'minor'],
];

const nowMs = Date.now();
const projSeq = {};
FIXTURES.forEach(([proj, supplier, product, lotSize, cartonCount, daysAgo, mode], i) => {
  projSeq[proj] = (projSeq[proj] ?? 0) + 1;
  const id = String(1000 + i);
  const key = `${proj}-${projSeq[proj]}`;
  const po = 2041 + i;
  const listedQty = mode === 'mismatch' ? 2400 : lotSize;
  const summary = `Fixture PO-${po}: ${listedQty.toLocaleString('en-US')} ${product}`;
  __issues.set(id, { id, key, fields: { summary, issuetype: {}, project: { id: proj, key: proj } } });

  const state = { ...rules.emptyState(), demo: true };
  const startMs = nowMs - daysAgo * 86_400_000 - 5_400_000;
  const startIso = new Date(startMs).toISOString();
  const closeIso = new Date(startMs + (mode === 'fastpass' ? 45_000 : 4_800_000)).toISOString();

  rules.startRound(state, {
    setup: { supplier, lotSize, cartonCount, level: 'II', majorAql: 2.5, minorAql: 4.0 },
    seed: `fx-${i}-r1`,
    by: `inspector-${(i % 3) + 1}`,
    at: startIso,
    detectedQuantity: mode === 'mismatch' ? 2400 : lotSize,
    confirmQuantityMismatch: mode === 'mismatch' ? { detectedQuantity: 2400, enteredQuantity: lotSize } : null,
  });

  const needsPhoto = mode === 'fail' || mode === 'repass' || (i % 4 === 0);
  if (needsPhoto) {
    const pid = `ph-${i}-1`;
    rules.addPhoto(state, { id: pid, sha256: `fxhash-${i}-1`, dhash: null, by: `inspector-${(i % 3) + 1}`, at: startIso });
    __store.set(`photo:${id}:${pid}`, JSON.stringify(SAMPLE_JPEG));
    const defectCount = mode === 'fail' || mode === 'repass' ? state.rounds[0].plan.limits.major.reject + 1 : 2;
    for (let d = 0; d < defectCount; d += 1) {
      const [type, sev] = DEFECT_TYPES[(i + d) % DEFECT_TYPES.length];
      const severity = (mode === 'fail' || mode === 'repass') ? 'major' : sev === 'critical' && mode === 'pass' ? 'minor' : sev;
      rules.addDefect(state, {
        id: `df-${i}-${d}`,
        photoId: pid,
        x: 0.22 + ((d * 17) % 58) / 100,
        y: 0.25 + ((d * 23) % 52) / 100,
        piece: Math.min(state.rounds[0].plan.sampleSize, 1 + d),
        severity,
        type,
        by: `inspector-${(i % 3) + 1}`,
        at: startIso,
      });
    }
  }

  const r1 = state.rounds[0];
  if (mode === 'open') {
    r1.cartons.slice(0, Math.max(1, Math.floor(r1.cartons.length / 2))).forEach((c) => rules.setCartonDone(state, { cartonId: c.id, done: true }));
  } else {
    r1.cartons.forEach((c) => rules.setCartonDone(state, { cartonId: c.id, done: true }));
    rules.closeRound(state, {
      by: `inspector-${(i % 3) + 1}`,
      at: closeIso,
      paceNote: mode === 'fastpass' ? 'Three inspectors checked cartons in parallel on the loading dock' : undefined,
    });
    if (r1.result === 'FAIL') {
      state.fixes = { 1: { id: String(5000 + i), key: `${proj}-${100 + i}` } };
    }
    if (mode === 'repass') {
      const r2Start = new Date(startMs + 8_000_000).toISOString();
      const r2Close = new Date(startMs + 12_800_000).toISOString();
      rules.startRound(state, {
        fixNote: `Sorted full lot of ${lotSize} ${product} and reworked defective seams`,
        seed: `fx-${i}-r2`,
        by: `inspector-${(i % 3) + 1}`,
        at: r2Start,
      });
      state.rounds[1].cartons.forEach((c) => rules.setCartonDone(state, { cartonId: c.id, done: true }));
      rules.closeRound(state, { by: `inspector-${(i % 3) + 1}`, at: r2Close });
    }
  }

  __store.set(`shipment:${id}`, JSON.stringify(state));
});

const PORT = Number(process.env.PORT) || 4178;
createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const { pathname } = url;
  const issue = { id: url.searchParams.get('issue') ?? new URL(req.headers.referer ?? 'http://localhost/').searchParams.get('issue') ?? '1' };
  if (pathname === '/invoke' || pathname === '/invoke-dashboard') {
    let body = ''; for await (const c of req) body += c;
    const { name, payload } = JSON.parse(body);
    if (pathname === '/invoke-dashboard' && name === 'impactGraph') {
      try {
        const overview = await dashboardHandler.overview({ payload: {}, context: { accountId: 'me', extension: { issue } } });
        const graph = buildImpactGraph({
          shipments: overview?.shipments ?? [],
          focusKey: payload?.focusKey ?? null,
          source: 'local-preview-fixture',
          note: 'Local preview uses fixture shipments and relationships; production queries Atlassian Teamwork Graph as the signed-in user.',
        });
        res.end(JSON.stringify(graph));
      } catch (e) { console.error(e); res.writeHead(500).end(e.message); }
      return;
    }
    const target = pathname === '/invoke-dashboard' ? dashboardHandler : handler;
    try { res.end(JSON.stringify(await target[name]({ payload, context: { accountId: 'me', extension: { issue } } }))); } catch (e) { console.error(e); res.writeHead(500).end(e.message); }
  } else if (pathname.startsWith('/gate')) res.end(JSON.stringify(await validate({ issue })));
  else if (pathname === '/dashboard/main.js') res.setHeader('content-type', 'text/javascript').end(dashPage);
  else if (pathname === '/icon.svg' || pathname === '/dashboard/icon.svg' || pathname === '/favicon.ico') res.setHeader('content-type', 'image/svg+xml').end(readFileSync('static/dashboard/public/icon.svg'));
  else if (pathname === '/dashboard/style.css' || pathname === '/style.css') res.setHeader('content-type', 'text/css').end(readFileSync('static/shared/style.css'));
  else if (pathname === '/dashboard' || pathname === '/dashboard/') res.setHeader('content-type', 'text/html').end(readFileSync('static/dashboard/public/index.html').toString().replace('./icon.svg', '/dashboard/icon.svg').replace('./style.css', '/dashboard/style.css').replace('./main.js', '/dashboard/main.js'));
  else if (pathname === '/main.js') res.setHeader('content-type', 'text/javascript').end(panelPage);
  else res.setHeader('content-type', 'text/html').end(readFileSync('static/panel/public/index.html'));
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Panel preview:     http://localhost:${PORT}`);
  console.log(`Dashboard preview: http://localhost:${PORT}/dashboard`);
});
