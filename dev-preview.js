// Local preview: the real screen and the real backend with in-memory storage.
// node dev-preview.js, then open http://localhost:4178
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';

const bridge = { name: 'bridge', setup(b) {
  b.onResolve({ filter: /^@forge\/bridge$/ }, () => ({ path: 'bridge', namespace: 'mock' }));
  b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: `
    export const router = { open: async (u) => console.log('open', u) };
    export const view = { theme: { enable: async () => {} } };
    export const invoke = async (name, payload) => { const r = await fetch('/invoke', { method: 'POST', body: JSON.stringify({ name, payload }) }); if (!r.ok) throw new Error(await r.text()); return r.json(); };` }));
} };
const backend = { name: 'backend', setup(b) {
  b.onResolve({ filter: /^@forge\/(kvs|resolver|api)$/ }, (a) => ({ path: a.path, namespace: 'mock' }));
  b.onLoad({ filter: /kvs/, namespace: 'mock' }, () => ({ contents: `
    const m = new Map(); const set = (k, v) => { if (JSON.stringify(v).length > 240 * 1024) throw new Error('value too large'); m.set(k, JSON.stringify(v)); };
    export const WhereConditions = {};
    export const kvs = { get: async (k) => m.has(k) ? JSON.parse(m.get(k)) : undefined, set: async (k, v, o) => { if (o?.keyPolicy === 'FAIL_IF_EXISTS' && m.has(k)) throw new Error('exists'); set(k, v); }, delete: async (k) => { m.delete(k); },
      transact() { const ops = []; const t = { set: (k, v) => { ops.push([k, v]); return t; }, execute: async () => ops.forEach((o) => set(...o)) }; return t; } };` }));
  b.onLoad({ filter: /api/, namespace: 'mock' }, () => ({ contents: `
    export const route = (s, ...v) => String.raw({ raw: s }, ...v);
    const answer = (path, o) => o ? { id: '2', key: 'SHIP-2' } : path.includes('mypermissions') ? { permissions: { EDIT_ISSUES: { havePermission: true } } }
      : path.includes('/project/') ? { issueTypes: [{ id: '1', name: 'Task' }, { id: '2', name: 'Sub-task', subtask: true }] }
      : { key: 'SHIP-1', fields: { summary: 'Demo', issuetype: {}, project: { id: '1' } } };
    export default { asUser: () => ({ requestJira: async (p, o) => ({ ok: true, json: async () => answer(p, o) }) }) };` }));
  b.onLoad({ filter: /resolver/, namespace: 'mock' }, () => ({ contents: `
    export default class { defs = {}; define(n, f) { this.defs[n] = f; } getDefinitions() { return this.defs; } }` }));
} };
const bundle = async (options) => (await build({ bundle: true, write: false, ...options })).outputFiles[0].text;
const page = await bundle({ entryPoints: ['static/panel/src/main.js'], plugins: [bridge], format: 'iife' });
const code = await bundle({ stdin: { contents: `export { handler } from './src/panel.js'; export { validate } from './src/gate.js';`, resolveDir: '.' }, plugins: [backend], format: 'esm', platform: 'node' });
const { handler, validate } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

createServer(async (req, res) => {
  const issue = { id: new URL(req.headers.referer ?? 'http://localhost/').searchParams.get('issue') ?? '1' };
  if (req.url === '/invoke') {
    let body = ''; for await (const c of req) body += c;
    const { name, payload } = JSON.parse(body);
    try { res.end(JSON.stringify(await handler[name]({ payload, context: { accountId: 'me', extension: { issue } } }))); } catch (e) { console.error(e); res.writeHead(500).end(e.message); }
  } else if (req.url.startsWith('/gate')) res.end(JSON.stringify(await validate({ issue })));
  else if (req.url === '/main.js') res.setHeader('content-type', 'text/javascript').end(page);
  else if (req.url === '/style.css') res.setHeader('content-type', 'text/css').end(readFileSync('static/shared/style.css'));
  else res.setHeader('content-type', 'text/html').end(readFileSync('static/panel/public/index.html'));
}).listen(4178, '127.0.0.1', () => console.log('http://localhost:4178'));
