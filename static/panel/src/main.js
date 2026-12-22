import { invoke, router, view } from '@forge/bridge';
import { prepare, samplePhoto, paint } from '../../shared/photo.js';
import { h } from '../../shared/dom.js';

const app = document.getElementById('app');
const ui = {
  data: null, busy: false, error: '', photoId: null, draft: null, severity: 'major', type: '', piece: '', form: {},
  prevMeters: {}, prevResult: null, justPinned: false, draftJustOpened: false,
  lastDefectId: null, lastCartonId: null, spotlightId: null, copyTimer: null,
};
const bitmaps = new Map();
const photoLoads = new Map(); // id -> 'loading' | 'error'
const SEVERITIES = ['critical', 'major', 'minor'];
const QUICK_DEFECTS = ['Open seam', 'Stain', 'Wrong label', 'Broken stitch'];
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

// 60fps bi-directional magnetic hover between canvas pins and defect rows without re-rendering
function highlightDefect(id, on) {
  for (const el of app.querySelectorAll(`[data-defect-id="${CSS.escape(id)}"]`)) {
    el.classList.toggle('is-active', on);
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && ui.draft && !ui.busy) {
    ui.draft = null;
    render();
  }
});

function button(label, onclick, props = {}) { return h('button', { type: 'button', onclick, ...props, disabled: ui.busy || !!props.disabled }, label); }

function field(label, key, props, initial) {
  ui.form[key] ??= initial;
  return h('label', {}, label, h('input', { ...props, value: ui.form[key], oninput: (e) => { ui.form[key] = e.target.value; } }));
}
function choose(label, key, options, initial) {
  ui.form[key] ??= initial;
  return h('label', {}, label, h('select', { onchange: (e) => { ui.form[key] = e.target.value; render(); } },
    options.map(([value, text]) => h('option', { value, selected: value === ui.form[key] }, text))));
}

function setupView() {
  const start = (e) => {
    e.preventDefault();
    const f = ui.form;
    run(() => send('start', { setup: { supplier: f.supplier, lotSize: Number(f.lot), cartonCount: Number(f.cartons), level: f.level, majorAql: Number(f.major), minorAql: Number(f.minor) } }));
  };
  const aql = ['0.65', '1', '1.5', '2.5', '4', '6.5'].map((v) => [v, v]);
  const level = ui.form.level ?? 'II';
  const major = ui.form.major ?? '2.5';
  const minor = ui.form.minor ?? '4';
  const details = h('details', { open: !!ui.form.advancedOpen, ontoggle: (e) => { ui.form.advancedOpen = e.target.open; } },
    h('summary', { class: 'muted small' }, `Sampling standard: level ${level}, AQL ${major} major, ${minor} minor`),
    h('div', { class: 'form' },
      choose('Inspection level', 'level', [['I', 'I (fewer pieces)'], ['II', 'II (normal)'], ['III', 'III (more pieces)']], 'II'),
      choose('Major AQL', 'major', aql, '2.5'), choose('Minor AQL', 'minor', aql, '4')));
  return h('form', { class: 'stack', onsubmit: start },
    h('h2', {}, 'Inspect this shipment before it leaves'),
    h('p', { class: 'muted' }, 'Enter what was ordered. The app works out how many pieces to check and picks the cartons at random.'),
    h('div', { class: 'form' },
      field('Order quantity (pieces)', 'lot', { type: 'number', min: 2, step: 1, required: true, placeholder: '3000' }, ''),
      field('Number of cartons', 'cartons', { type: 'number', min: 1, max: 5000, step: 1, required: true, placeholder: '60' }, ''),
      field('Supplier (optional)', 'supplier', { type: 'text', maxLength: 80, placeholder: 'Northwind Apparel' }, '')),
    details,
    h('div', {}, h('button', { class: 'primary', type: 'submit', disabled: ui.busy }, ui.busy ? 'Picking cartons…' : 'Start inspection')));
}

function meters(r, counts) {
  return h('div', { class: 'meters' }, SEVERITIES.map((s) => {
    const { accept, reject } = r.plan.limits[s];
    const targetPct = Math.min(100, (counts[s] / reject) * 100);
    const prevPct = ui.prevMeters[s] ?? targetPct;
    ui.prevMeters[s] = targetPct;
    const stateCls = counts[s] >= reject ? 'over' : (accept > 0 && counts[s] === accept ? 'at-limit' : '');
    const fill = h('div', { class: 'fill' });
    fill.style.width = `${prevPct}%`;
    if (prevPct !== targetPct) requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = `${targetPct}%`; }));
    const notch = accept > 0 ? (() => {
      const el = h('span', { class: 'notch', title: `AQL accept limit: ${accept}` });
      el.style.left = `${(accept / reject) * 100}%`;
      return el;
    })() : null;
    return h('div', { class: `meter ${stateCls}` },
      h('div', { class: 'row between' }, h('span', {}, title(s)), h('span', { class: 'count num' }, `${counts[s]} of ${accept} allowed`)),
      h('div', { class: 'track' }, fill, notch));
  }));
}

function cartonsView(r) {
  const doneCount = r.cartons.filter((c) => c.done).length;
  const allDone = doneCount === r.cartons.length;
  return h('section', { class: 'stack' },
    h('div', { class: 'row between' },
      h('h3', {}, `Open these ${r.cartons.length} cartons`),
      h('span', { class: `pill num ${allDone ? 'good' : ''}` }, `${doneCount} / ${r.cartons.length} checked`)),
    h('p', { class: 'muted small' }, 'Tick a carton when every piece listed for it has been checked.'),
    h('div', { class: 'cartons' }, r.cartons.map((c) => h('label', { class: `carton ${c.done ? 'done' : ''} ${ui.busy ? 'disabled' : ''} ${c.id === ui.lastCartonId ? 'carton-pop' : ''}` },
      h('input', {
        type: 'checkbox', checked: c.done, disabled: ui.busy,
        onchange: (e) => {
          const prev = c.done;
          const done = e.target.checked;
          c.done = done; // optimistic visual feedback
          ui.lastCartonId = c.id;
          run(async () => {
            try { await send('cartonDone', { cartonId: c.id, done }); } catch (err) { c.done = prev; throw err; }
          });
        },
      }),
      h('span', {}, h('strong', {}, `Carton ${c.id}`), h('span', { class: 'muted small num' }, c.take === 1 ? `Piece ${c.first}` : `Pieces ${c.first}–${c.last}`))))));
}

const pin = (label, cls, x, y, attrs = {}) => {
  const el = h('span', { class: `pin ${cls}`, ...attrs }, label);
  if (x !== undefined) { el.style.left = `${x * 100}%`; el.style.top = `${y * 100}%`; }
  return el;
};

const clamp01 = (v) => Math.min(1, Math.max(0, v));

function photoCanvas(r, open) {
  const id = ui.photoId;
  const loaded = bitmaps.has(id);
  const status = photoLoads.get(id);
  if (!loaded && !status) loadBitmap(id);
  if (!loaded) {
    return h('div', { class: 'photo' }, status === 'error'
      ? h('div', { class: 'photo-status muted small' }, h('p', {}, 'Photo could not be loaded.'), button('Retry', () => { photoLoads.delete(id); render(); }, { class: 'link' }))
      : h('div', { class: 'photo-skeleton muted small' }, 'Loading photo…'));
  }
  const canvas = h('canvas', { role: 'img', 'aria-label': 'Photo of the goods with defects marked' });
  const box = h('div', { class: `photo ${open ? 'open' : ''}` }, canvas);
  paint(canvas, bitmaps.get(id));
  if (open) canvas.addEventListener('click', (e) => {
    if (ui.busy) return;
    const b = canvas.getBoundingClientRect();
    if (!b.width || !b.height) return;
    const wasOpen = !!ui.draft;
    ui.draft = { x: clamp01((e.clientX - b.left) / b.width), y: clamp01((e.clientY - b.top) / b.height) };
    ui.justPinned = true;
    ui.draftJustOpened = !wasOpen;
    render();
  });
  r.defects.forEach((d, i) => {
    if (d.photoId !== id) return;
    const extraCls = [d.severity, d.id === ui.lastDefectId ? 'pin-new' : '', d.id === ui.spotlightId ? 'is-spotlight' : ''].filter(Boolean).join(' ');
    box.append(pin(i + 1, extraCls, d.x, d.y, {
      'data-defect-id': d.id,
      title: `${d.type} (${d.severity}, piece ${d.piece})`,
      onmouseenter: () => highlightDefect(d.id, true),
      onmouseleave: () => highlightDefect(d.id, false),
    }));
  });
  if (ui.draft) box.append(pin('+', `draft ${ui.justPinned ? 'pin-new' : ''}`, ui.draft.x, ui.draft.y));
  if (open && !ui.draft) box.append(h('span', { class: 'photo-hint' }, 'Tap anywhere on the photo to mark a defect'));
  return box;
}

async function loadBitmap(id) {
  photoLoads.set(id, 'loading');
  try {
    const { base64 } = await invoke('photo', { id });
    if (!base64) { photoLoads.set(id, 'error'); render(); return; }
    bitmaps.set(id, await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: 'image/jpeg' })));
    photoLoads.delete(id);
  } catch (e) { console.error(e); photoLoads.set(id, 'error'); }
  render();
}

function upload(source) {
  return run(async () => {
    let photo;
    let raw;
    try {
      raw = await source();
      photo = await prepare(raw);
    } catch (e) {
      ui.error = e?.message?.includes('too large') ? 'That photo is too large to store. Try a smaller image.' : 'That file is not a photo this browser can open. Try a JPG or PNG.';
      return;
    } finally {
      raw?.close?.();
    }
    if (await send('addPhoto', { base64: photo.base64, dhash: photo.dhash })) {
      ui.photoId = round().photos.at(-1).id; ui.draft = null;
      bitmaps.set(ui.photoId, photo.bitmap);
      photoLoads.delete(ui.photoId);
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
  if (!ui.draft) return r.photos.length ? h('p', { class: 'muted small' }, 'Tap the photo where the defect is, or hover any defect below to highlight its pin.') : null;
  const save = (e) => {
    e.preventDefault();
    run(async () => {
      if (await send('addDefect', { photoId: ui.photoId, ...ui.draft, piece: Number(ui.piece), severity: ui.severity, type: ui.type })) {
        ui.lastDefectId = round()?.defects.at(-1)?.id ?? null;
        ui.draft = null; ui.type = ''; ui.piece = ''; ui.severity = 'major';
      }
    });
  };
  const typeInput = h('input', { required: true, maxLength: 80, value: ui.type, placeholder: 'Open seam, stain, wrong label…', oninput: (e) => { ui.type = e.target.value; } });
  if (ui.draftJustOpened) requestAnimationFrame(() => typeInput.focus());
  return h('form', { class: `stack defect-card ${ui.draftJustOpened ? 'card-in' : ''}`, onsubmit: save },
    h('div', { class: 'row between' }, h('h3', {}, 'New defect'), h('kbd', {}, 'Esc')),
    h('label', {}, 'What is wrong?', typeInput),
    h('div', { class: 'chips' }, QUICK_DEFECTS.map((label) => button(label, () => { ui.type = label; typeInput.value = label; typeInput.focus(); }, { class: 'chip' }))),
    h('label', {}, `Piece number (1–${r.plan.sampleSize})`, h('input', { type: 'number', required: true, min: 1, max: r.plan.sampleSize, value: ui.piece, oninput: (e) => { ui.piece = e.target.value; } })),
    h('div', { class: 'choice', role: 'group', 'aria-label': 'Severity' }, SEVERITIES.map((s) => button(title(s), () => { ui.severity = s; render(); }, { class: s, 'aria-pressed': String(ui.severity === s) }))),
    h('div', { class: 'row' }, h('button', { class: 'primary', type: 'submit', disabled: ui.busy }, ui.busy ? 'Saving…' : 'Save defect'), button('Cancel', () => { ui.draft = null; render(); }, { class: 'link' })));
}

function defectList(r, open) {
  const removed = r.removed ?? [];
  if (!r.defects.length && !removed.length) return null;
  const photoIndex = (photoId) => r.photos.findIndex((p) => p.id === photoId) + 1;
  return h('section', { class: 'stack' }, h('h3', {}, `Defects (${r.defects.length})`),
    removed.length > 0 && h('p', { class: 'muted small' }, `${removed.length} removed: ${removed.map((d) => d.type).join(', ')}. Removals stay in the report.`),
    h('ol', { class: 'list' }, r.defects.map((d, i) => {
      const cartonId = r.cartons.find((c) => d.piece >= c.first && d.piece <= c.last)?.id ?? '?';
      const pNo = photoIndex(d.photoId);
      const multi = r.photos.length > 1 && pNo > 0;
      const isNew = d.id === ui.lastDefectId;
      return h('li', {
        class: `clickable ${isNew ? 'row-new' : ''}`,
        'data-defect-id': d.id,
        onmouseenter: () => highlightDefect(d.id, true),
        onmouseleave: () => highlightDefect(d.id, false),
        onclick: () => {
          if (multi && ui.photoId !== d.photoId) { ui.spotlightId = d.id; ui.photoId = d.photoId; ui.draft = null; render(); }
          else {
            const p = app.querySelector(`.photo .pin[data-defect-id="${CSS.escape(d.id)}"]`);
            if (p) { p.classList.remove('is-spotlight'); void p.offsetWidth; p.classList.add('is-spotlight'); }
          }
        },
      }, pin(i + 1, d.severity),
      h('div', {}, d.type, h('div', { class: 'muted small' }, `${title(d.severity)}, piece ${d.piece}, carton ${cartonId}${multi ? `, photo ${pNo}` : ''}`)),
      open && button('Remove', (e) => { e.stopPropagation(); run(() => send('removeDefect', { id: d.id })); }, { class: 'link', 'aria-label': `Remove defect ${i + 1}` }));
    })));
}

const duration = (s) => (s < 120 ? `${s} seconds` : `${Math.round(s / 60)} minutes`);
const overLimit = (r, counts, broken) => broken.map((s) => `${counts[s]} ${s} (limit ${r.plan.limits[s].accept})`).join(', ');

function openView(r) {
  const { live } = ui.data;
  const failed = live.result === 'FAIL';
  const flipped = ui.prevResult && ui.prevResult !== live.result;
  ui.prevResult = live.result;
  const heading = failed ? 'Over the limit: this shipment fails' : live.result === 'PASS' ? 'All pieces checked, within limits' : `${live.inspected} of ${r.plan.sampleSize} pieces checked`;
  const detail = failed ? `Too many defective pieces: ${overLimit(r, live.counts, live.broken)}. Close the inspection to record the result.`
    : live.result === 'PASS' ? 'Close the inspection to release the shipment.'
      : `${n(r.plan.lotSize)} pieces ordered, so check ${r.plan.sampleSize} from ${r.cartons.length} cartons. The ticket cannot move on until this is done.`;
  const needsPace = live.result === 'PASS' && live.tooFast;
  const paceReady = !needsPace || (ui.form.pace ?? '').trim().length >= 10;
  const closeLabel = ui.busy ? 'Closing…' : failed ? 'Close as failed' : live.result === 'PASS' ? 'Close as passed' : 'Close inspection';
  const closeBtn = button(closeLabel, () => run(async () => { if (await send('close', { paceNote: ui.form.pace })) ui.form.pace = ''; }), {
    class: 'primary',
    disabled: live.result === 'IN_PROGRESS' || !paceReady,
  });
  const beaconCls = failed ? 'fail' : live.result === 'PASS' ? 'pass' : 'live';
  return [
    h('div', { class: `verdict ${live.result} ${flipped ? 'verdict-flip' : ''}` },
      h('div', { class: 'row between' },
        h('div', { class: 'verdict-title' }, h('span', { class: `beacon ${beaconCls}` }), h('h2', { class: 'num' }, heading)),
        closeBtn),
      h('p', {}, detail),
      needsPace && h('label', {}, 'That was very quick. How were the pieces checked?',
        h('input', {
          required: true, minLength: 10, maxLength: 500, value: ui.form.pace ?? '',
          placeholder: 'Four inspectors worked at the same time',
          oninput: (e) => {
            ui.form.pace = e.target.value;
            closeBtn.disabled = ui.busy || ui.form.pace.trim().length < 10;
          },
        }),
        h('span', { class: 'small' }, 'Required (at least 10 characters). Your answer becomes part of the sealed report.'))),
    meters(r, live.counts), cartonsView(r),
    h('div', { class: 'work' }, photoView(r, true), h('div', { class: 'stack' }, defectForm(r), defectList(r, true))),
  ];
}

function closedView(r) {
  const passed = r.result === 'PASS';
  const flipped = ui.prevResult && ui.prevResult !== r.result;
  ui.prevResult = r.result;
  const fix = ui.data.state.fixes?.[r.no];
  const again = (e) => { e.preventDefault(); run(async () => { if (await send('start', { fixNote: ui.form.fix })) ui.form.fix = ''; }); };
  const sealBtn = button(`Seal: ${r.seal.slice(0, 12)}`, () => {
    if (!navigator.clipboard?.writeText) return;
    navigator.clipboard.writeText(r.seal).then(() => {
      clearTimeout(ui.copyTimer);
      sealBtn.textContent = 'Copied ✓';
      sealBtn.classList.add('copied');
      ui.copyTimer = setTimeout(() => {
        sealBtn.textContent = `Seal: ${r.seal.slice(0, 12)}`;
        sealBtn.classList.remove('copied');
      }, 1800);
    }).catch(() => {});
  }, { class: 'seal-pill', title: 'Copy full seal hash' });
  return [
    h('div', { class: `verdict ${r.result} ${flipped ? 'verdict-flip' : ''}` },
      h('div', { class: 'verdict-title' }, h('span', { class: `beacon ${passed ? 'pass' : 'fail'}` }), h('h2', {}, passed ? 'Passed: this shipment can leave' : 'Failed: this shipment is blocked')),
      h('p', {}, passed ? `${r.inspected} pieces checked, every limit met.` : `Too many defective pieces: ${overLimit(r, r.counts, r.broken)}.`),
      h('div', { class: 'row small muted' },
        h('span', {}, `Inspection ${r.no}, closed ${new Date(r.closedAt).toLocaleString()}`),
        sealBtn)),
    r.fast && h('p', { class: 'notice' }, `Checked quickly: ${r.inspected} pieces in ${duration(r.fast.seconds)}. Inspector's reason: ${r.fast.note}`),
    !passed && h('div', { class: 'row' }, fix
      ? [h('span', {}, 'Fix ticket created:'), button(`${fix.key} ↗`, () => router.open(`/browse/${fix.key}`))]
      : [h('span', { class: 'muted' }, 'No fix ticket yet.'), button(ui.busy ? 'Creating…' : 'Create fix ticket', () => run(() => send('createFix')))]),
    !passed && h('form', { class: 'stack', onsubmit: again },
      h('label', {}, 'What was fixed?', h('textarea', { required: true, minLength: 5, value: ui.form.fix ?? '', placeholder: 'Sorted all 3,000 pieces, resewed open collars, replaced stained shirts', oninput: (e) => { ui.form.fix = e.target.value; } })),
      h('div', {}, h('button', { class: 'primary', type: 'submit', disabled: ui.busy }, ui.busy ? 'Picking new cartons…' : 'Inspect again with new cartons'))),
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
  if (!ui.data) {
    app.replaceChildren(...[
      ui.busy ? h('div', { class: 'busy-wrap' }, h('div', { class: 'busy-bar' }), h('p', { class: 'muted small', role: 'status' }, 'Loading inspection…')) : h('p', { class: 'notice', role: 'alert' }, 'The inspection could not be loaded.'),
      !ui.busy && h('div', {}, button('Try again', () => run(reload))),
    ].filter(Boolean));
    return;
  }
  const r = round();
  app.replaceChildren(...[
    ui.error && h('p', { class: 'notice', role: 'alert' }, ui.error),
    ui.data.state.demo && h('p', { class: 'muted small' }, 'Demo shipment: the records below are made-up examples.'),
    !ui.data.intact && h('p', { class: 'notice', role: 'alert' }, 'A closed inspection record was changed. The shipment stays blocked until a Jira admin reviews it.'),
    ...(!r ? [setupView()] : r.result ? closedView(r) : openView(r)),
    historyView(ui.data.state.rounds),
  ].filter(Boolean));
  app.setAttribute('aria-busy', String(ui.busy));
  // Clear one-shot animation flags after DOM mount
  ui.justPinned = false;
  ui.draftJustOpened = false;
  ui.lastDefectId = null;
  ui.lastCartonId = null;
  if (bitmaps.has(ui.photoId)) ui.spotlightId = null;
}

(async () => {
  try { await view.theme.enable(); } catch { /* the light colours in the stylesheet apply */ }
  await reload();
  render();
})();
