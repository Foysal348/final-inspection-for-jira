import { invoke, router, view } from '@forge/bridge';
import { prepare, samplePhoto, paint } from '../../shared/photo.js';
import { h } from '../../shared/dom.js';

const app = document.getElementById('app');
const ui = { data: null, busy: false, error: '', photoId: null, draft: null, severity: 'major', type: '', piece: '', form: {} };
const bitmaps = new Map();
const SEVERITIES = ['critical', 'major', 'minor'];
const title = (s) => s[0].toUpperCase() + s.slice(1);
const n = (v) => v.toLocaleString('en-US');

async function run(work) {
  if (ui.busy) return;
  ui.busy = true; ui.error = ''; render();
  try { await work(); } catch (e) { console.error(e); ui.error = 'That did not go through. Check your connection and try again.'; await reload(); }
  ui.busy = false; render();
}
const reload = async () => { try { ui.data = await invoke('load'); } catch { /* keep what is on screen */ } };
async function send(name, payload = {}) {
  const next = await invoke(name, { ...payload, rev: ui.data.state.rev });
  ui.data = next; ui.error = next.error ?? '';
  return !next.error;
}
const round = () => ui.data.state.rounds.at(-1) ?? null;

function button(label, onclick, props = {}) { return h('button', { type: 'button', onclick, ...props, disabled: ui.busy || !!props.disabled }, label); }

function field(label, key, props, initial) {
  ui.form[key] ??= initial;
  return h('label', {}, label, h('input', { ...props, value: ui.form[key], oninput: (e) => { ui.form[key] = e.target.value; } }));
}
function choose(label, key, options, initial) {
  ui.form[key] ??= initial;
  return h('label', {}, label, h('select', { onchange: (e) => { ui.form[key] = e.target.value; } },
    options.map(([value, text]) => h('option', { value, selected: value === ui.form[key] }, text))));
}

function setupView() {
  const start = (e) => {
    e.preventDefault();
    const f = ui.form;
    run(() => send('start', { setup: { supplier: f.supplier, lotSize: Number(f.lot), cartonCount: Number(f.cartons), level: f.level, majorAql: Number(f.major), minorAql: Number(f.minor) } }));
  };
  const aql = ['0.65', '1', '1.5', '2.5', '4', '6.5'].map((v) => [v, v]);
  return h('form', { class: 'stack', onsubmit: start },
    h('h2', {}, 'Inspect this shipment before it leaves'),
    h('p', { class: 'muted' }, 'Enter what was ordered. The app works out how many pieces to check and picks the cartons at random.'),
    h('div', { class: 'form' },
      field('Order quantity (pieces)', 'lot', { type: 'number', min: 2, step: 1, required: true, placeholder: '3000' }, ''),
      field('Number of cartons', 'cartons', { type: 'number', min: 1, max: 5000, step: 1, required: true, placeholder: '60' }, ''),
      field('Supplier (optional)', 'supplier', { type: 'text', maxLength: 80, placeholder: 'Northwind Apparel' }, '')),
    h('details', {}, h('summary', { class: 'muted small' }, 'Sampling standard: level II, AQL 2.5 major, 4.0 minor'),
      h('div', { class: 'form' },
        choose('Inspection level', 'level', [['I', 'I (fewer pieces)'], ['II', 'II (normal)'], ['III', 'III (more pieces)']], 'II'),
        choose('Major AQL', 'major', aql, '2.5'), choose('Minor AQL', 'minor', aql, '4'))),
    h('div', {}, h('button', { class: 'primary', type: 'submit', disabled: ui.busy }, ui.busy ? 'Picking cartons…' : 'Start inspection')));
}

function meters(r, counts) {
  return h('div', { class: 'meters' }, SEVERITIES.map((s) => {
    const { accept, reject } = r.plan.limits[s];
    const fill = h('div', { class: 'fill' });
    fill.style.width = `${Math.min(100, (counts[s] / reject) * 100)}%`;
    return h('div', { class: `meter ${counts[s] >= reject ? 'over' : ''}` },
      h('div', { class: 'row between' }, h('span', {}, title(s)), h('span', { class: 'count num' }, `${counts[s]} of ${accept} allowed`)),
      h('div', { class: 'track' }, fill));
  }));
}

function cartonsView(r) {
  return h('section', { class: 'stack' },
    h('h3', {}, `Open these ${r.cartons.length} cartons`),
    h('p', { class: 'muted small' }, 'Tick a carton when every piece listed for it has been checked.'),
    h('div', { class: 'cartons' }, r.cartons.map((c) => h('label', { class: `carton ${c.done ? 'done' : ''}` },
      h('input', { type: 'checkbox', checked: c.done, disabled: ui.busy, onchange: (e) => { const done = e.target.checked; run(() => send('cartonDone', { cartonId: c.id, done })); } }),
      h('span', {}, h('strong', {}, `Carton ${c.id}`), h('span', { class: 'muted small num' }, c.take === 1 ? `Piece ${c.first}` : `Pieces ${c.first}–${c.last}`))))));
}

const pin = (label, cls, x, y) => {
  const el = h('span', { class: `pin ${cls}` }, label);
  if (x !== undefined) { el.style.left = `${x * 100}%`; el.style.top = `${y * 100}%`; }
  return el;
};

function photoCanvas(r, open) {
  const id = ui.photoId;
  const canvas = h('canvas', { role: 'img', 'aria-label': 'Photo of the goods with defects marked' });
  const box = h('div', { class: `photo ${open ? 'open' : ''}` }, canvas);
  if (bitmaps.has(id)) paint(canvas, bitmaps.get(id));
  else loadBitmap(id).then(() => { if (bitmaps.has(id)) paint(canvas, bitmaps.get(id)); });
  if (open) canvas.addEventListener('click', (e) => {
    const b = canvas.getBoundingClientRect();
    ui.draft = { x: (e.clientX - b.left) / b.width, y: (e.clientY - b.top) / b.height };
    render();
  });
  r.defects.forEach((d, i) => { if (d.photoId === id) box.append(pin(i + 1, d.severity, d.x, d.y)); });
  if (ui.draft) box.append(pin('+', 'draft', ui.draft.x, ui.draft.y));
  return box;
}
async function loadBitmap(id) {
  try {
    const { base64 } = await invoke('photo', { id });
    if (base64) bitmaps.set(id, await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: 'image/jpeg' })));
  } catch (e) { console.error(e); }
}

function upload(source) {
  return run(async () => {
    let photo;
    try { photo = await prepare(await source()); } catch { ui.error = 'That file is not a photo this browser can open. Try a JPG or PNG.'; return; }
    if (await send('addPhoto', { base64: photo.base64, dhash: photo.dhash })) {
      ui.photoId = round().photos.at(-1).id; ui.draft = null;
      bitmaps.set(ui.photoId, photo.bitmap);
    }
  });
}

function photoView(r, open) {
  if (!r.photos.some((p) => p.id === ui.photoId)) { ui.photoId = r.photos.at(-1)?.id ?? null; ui.draft = null; }
  const file = h('input', { type: 'file', accept: 'image/*', class: 'hidden', onchange: (e) => { const f = e.target.files[0]; if (f) upload(() => createImageBitmap(f)); } });
  const add = open && h('div', { class: 'row' }, file, button('Add photo', () => file.click()), button('Use a sample photo', () => upload(samplePhoto), { class: 'link' }));
  if (!r.photos.length) return open ? h('div', { class: 'empty' }, h('strong', {}, 'Found a defect? Add a photo of the piece.'), h('span', { class: 'muted small' }, 'Then tap the spot on the photo to mark it.'), add) : h('p', { class: 'muted' }, 'No photos were needed.');
  const current = r.photos.find((p) => p.id === ui.photoId);
  return h('div', { class: 'stack' }, photoCanvas(r, open),
    current.similarTo && h('p', { class: 'notice small' }, 'This photo looks very similar to an earlier one. Check that it shows a different piece.'),
    r.photos.length > 1 && h('div', { class: 'row' }, r.photos.map((p, i) => button(`Photo ${i + 1}`, () => { ui.photoId = p.id; ui.draft = null; render(); }, { 'aria-pressed': String(p.id === ui.photoId), class: p.id === ui.photoId ? 'primary' : '' }))),
    add);
}

function defectForm(r) {
  if (!ui.draft) return r.photos.length ? h('p', { class: 'muted' }, 'Tap the photo where the defect is.') : null;
  const save = (e) => {
    e.preventDefault();
    run(async () => {
      if (await send('addDefect', { photoId: ui.photoId, ...ui.draft, piece: Number(ui.piece), severity: ui.severity, type: ui.type })) { ui.draft = null; ui.type = ''; ui.piece = ''; }
    });
  };
  return h('form', { class: 'stack', onsubmit: save },
    h('h3', {}, 'New defect'),
    h('label', {}, 'What is wrong?', h('input', { required: true, maxLength: 80, value: ui.type, placeholder: 'Open seam, stain, wrong label…', oninput: (e) => { ui.type = e.target.value; } })),
    h('label', {}, `Piece number (1–${r.plan.sampleSize})`, h('input', { type: 'number', required: true, min: 1, max: r.plan.sampleSize, value: ui.piece, oninput: (e) => { ui.piece = e.target.value; } })),
    h('div', { class: 'choice', role: 'group', 'aria-label': 'Severity' }, SEVERITIES.map((s) => button(title(s), () => { ui.severity = s; render(); }, { class: s, 'aria-pressed': String(ui.severity === s) }))),
    h('div', { class: 'row' }, h('button', { class: 'primary', type: 'submit', disabled: ui.busy }, 'Save defect'), button('Cancel', () => { ui.draft = null; render(); }, { class: 'link' })));
}

function defectList(r, open) {
  const removed = r.removed ?? [];
  if (!r.defects.length && !removed.length) return null;
  return h('section', { class: 'stack' }, h('h3', {}, `Defects (${r.defects.length})`),
    removed.length > 0 && h('p', { class: 'muted small' }, `${removed.length} removed: ${removed.map((d) => d.type).join(', ')}. Removals stay in the report.`),
    h('ol', { class: 'list' }, r.defects.map((d, i) => h('li', {}, pin(i + 1, d.severity),
      h('div', {}, d.type, h('div', { class: 'muted small' }, `${title(d.severity)}, piece ${d.piece}, carton ${r.cartons.find((c) => d.piece >= c.first && d.piece <= c.last).id}`)),
      open && button('Remove', () => run(() => send('removeDefect', { id: d.id })), { class: 'link', 'aria-label': `Remove defect ${i + 1}` })))));
}

const duration = (s) => (s < 120 ? `${s} seconds` : `${Math.round(s / 60)} minutes`);
const overLimit = (r, counts, broken) => broken.map((s) => `${counts[s]} ${s} (limit ${r.plan.limits[s].accept})`).join(', ');

function openView(r) {
  const { live } = ui.data;
  const failed = live.result === 'FAIL';
  const heading = failed ? 'Over the limit: this shipment fails' : live.result === 'PASS' ? 'All pieces checked, within limits' : `${live.inspected} of ${r.plan.sampleSize} pieces checked`;
  const detail = failed ? `Too many defective pieces: ${overLimit(r, live.counts, live.broken)}. Close the inspection to record the result.`
    : live.result === 'PASS' ? 'Close the inspection to release the shipment.'
      : `${n(r.plan.lotSize)} pieces ordered, so check ${r.plan.sampleSize} from ${r.cartons.length} cartons. The ticket cannot move on until this is done.`;
  return [
    h('div', { class: `verdict ${live.result}` },
      h('div', { class: 'row between' }, h('h2', { class: 'num' }, heading), button(failed ? 'Close as failed' : 'Close as passed', () => run(async () => { if (await send('close', { paceNote: ui.form.pace })) ui.form.pace = ''; }), { class: 'primary', disabled: live.result === 'IN_PROGRESS' })),
      h('p', {}, detail),
      live.result === 'PASS' && live.tooFast && h('label', {}, 'That was very quick. How were the pieces checked?',
        h('input', { maxLength: 500, value: ui.form.pace ?? '', placeholder: 'Four inspectors worked at the same time', oninput: (e) => { ui.form.pace = e.target.value; } }),
        h('span', { class: 'small' }, 'Your answer becomes part of the sealed report.'))),
    meters(r, live.counts), cartonsView(r),
    h('div', { class: 'work' }, photoView(r, true), h('div', { class: 'stack' }, defectForm(r), defectList(r, true))),
  ];
}

function closedView(r) {
  const passed = r.result === 'PASS';
  const fix = ui.data.state.fixes?.[r.no];
  const again = (e) => { e.preventDefault(); run(async () => { if (await send('start', { fixNote: ui.form.fix })) ui.form.fix = ''; }); };
  return [
    h('div', { class: `verdict ${r.result}` },
      h('h2', {}, passed ? 'Passed: this shipment can leave' : 'Failed: this shipment is blocked'),
      h('p', {}, passed ? `${r.inspected} pieces checked, every limit met.` : `Too many defective pieces: ${overLimit(r, r.counts, r.broken)}.`),
      h('p', { class: 'muted small' }, `Inspection ${r.no}, closed ${new Date(r.closedAt).toLocaleString()}. Record sealed: ${r.seal.slice(0, 12)}`)),
    r.fast && h('p', { class: 'notice' }, `Checked quickly: ${r.inspected} pieces in ${duration(r.fast.seconds)}. Inspector's reason: ${r.fast.note}`),
    !passed && h('div', { class: 'row' }, fix
      ? [h('span', {}, 'Fix ticket created:'), button(fix.key, () => router.open(`/browse/${fix.key}`))]
      : [h('span', { class: 'muted' }, 'No fix ticket yet.'), button('Create fix ticket', () => run(() => send('createFix')))]),
    !passed && h('form', { class: 'stack', onsubmit: again },
      h('label', {}, 'What was fixed?', h('textarea', { required: true, minLength: 5, value: ui.form.fix ?? '', placeholder: 'Sorted all 3,000 pieces, resewed open collars, replaced stained shirts', oninput: (e) => { ui.form.fix = e.target.value; } })),
      h('div', {}, h('button', { class: 'primary', type: 'submit', disabled: ui.busy }, 'Inspect again with new cartons'))),
    meters(r, r.counts),
    r.photos.length > 0 && h('div', { class: 'work' }, photoView(r, false), defectList(r, false)),
  ];
}

function historyView(rounds) {
  const older = rounds.slice(0, -1);
  if (!older.length) return null;
  return h('section', { class: 'stack' }, h('h3', {}, 'Earlier inspections'),
    h('ol', { class: 'list' }, older.map((r) => h('li', {}, h('div', {}, `Inspection ${r.no}: failed, ${overLimit(r, r.counts, r.broken)}`,
      h('div', { class: 'muted small' }, `Then fixed: ${rounds[r.no].fixNote}`))))));
}

function render() {
  if (!ui.data) { app.replaceChildren(h('p', { class: 'notice' }, 'The inspection could not be loaded.'), h('div', {}, button('Try again', () => run(reload)))); return; }
  const r = round();
  app.replaceChildren(...[
    ui.error && h('p', { class: 'notice', role: 'alert' }, ui.error),
    ui.data.state.demo && h('p', { class: 'muted small' }, 'Demo shipment: the records below are made-up examples.'),
    !ui.data.intact && h('p', { class: 'notice', role: 'alert' }, 'A closed inspection record was changed. The shipment stays blocked until a Jira admin reviews it.'),
    ...(!r ? [setupView()] : r.result ? closedView(r) : openView(r)),
    historyView(ui.data.state.rounds),
  ].filter(Boolean));
  app.setAttribute('aria-busy', String(ui.busy));
}

(async () => {
  try { await view.theme.enable(); } catch { /* the light colours in the stylesheet apply */ }
  await reload();
  render();
})();
