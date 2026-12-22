import { invoke, router, view } from '@forge/bridge';
import { prepare, samplePhoto, paint } from '../../shared/photo.js';
import { h } from '../../shared/dom.js';
import { icon } from '../../shared/icons.js';

const app = document.getElementById('app');
const ui = {
  data: null, busy: false, error: '', photoId: null, draft: null, severity: 'major', type: '', piece: '', form: {},
  detectedQuantity: null, detection: null, lotTouched: false, confirmedMismatch: null,
  zoom: 1, panX: 0, panY: 0,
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
const reload = async () => {
  try {
    const next = await invoke('load');
    ui.data = next;
    if (next.detection !== undefined) ui.detection = next.detection;
    if (next.detectedQuantity !== undefined) ui.detectedQuantity = next.detectedQuantity;
    if (!ui.lotTouched && !ui.form.lot && Number.isInteger(ui.detectedQuantity)) ui.form.lot = String(ui.detectedQuantity);
  } catch { /* keep what is on screen */ }
};
async function send(name, payload = {}) {
  const next = await invoke(name, { ...payload, rev: ui.data.state.rev });
  ui.data = next; ui.error = next.error ?? '';
  if (next.detection !== undefined) ui.detection = next.detection;
  if (next.detectedQuantity !== undefined) {
    if (next.detectedQuantity !== ui.detectedQuantity) ui.confirmedMismatch = null;
    ui.detectedQuantity = next.detectedQuantity;
  }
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

function parsedMismatch(raw) {
  const entered = Number(raw);
  if (!Number.isInteger(ui.detectedQuantity) || !raw || !Number.isInteger(entered) || entered < 2) return null;
  return entered !== ui.detectedQuantity ? entered : null;
}

function isMismatchConfirmed(entered) {
  return Boolean(
    ui.confirmedMismatch
    && ui.confirmedMismatch.detectedQuantity === ui.detectedQuantity
    && ui.confirmedMismatch.enteredQuantity === entered,
  );
}

function setupView() {
  ui.form.lot ??= Number.isInteger(ui.detectedQuantity) ? String(ui.detectedQuantity) : '';
  const start = (e) => {
    e.preventDefault();
    const f = ui.form;
    run(async () => {
      const ok = await send('start', {
        setup: { supplier: f.supplier, lotSize: Number(f.lot), cartonCount: Number(f.cartons), level: f.level, majorAql: Number(f.major), minorAql: Number(f.minor) },
        confirmQuantityMismatch: ui.confirmedMismatch,
      });
      if (ok) ui.confirmedMismatch = null;
    });
  };
  const aql = ['0.65', '1', '1.5', '2.5', '4', '6.5'].map((v) => [v, v]);
  const level = ui.form.level ?? 'II';
  const major = ui.form.major ?? '2.5';
  const minor = ui.form.minor ?? '4';
  const mismatchBox = h('div', { class: 'stack' });
  const submitBtn = h('button', { class: 'primary', type: 'submit', disabled: ui.busy }, ui.busy ? 'Picking cartons…' : 'Start inspection');

  const syncMismatch = () => {
    const entered = parsedMismatch(ui.form.lot);
    if (entered === null) {
      ui.confirmedMismatch = null;
      mismatchBox.replaceChildren();
      submitBtn.disabled = ui.busy;
      return;
    }
    const confirmed = isMismatchConfirmed(entered);
    const check = h('input', {
      type: 'checkbox',
      checked: confirmed,
      disabled: ui.busy,
      onchange: (e) => {
        ui.confirmedMismatch = e.target.checked ? { detectedQuantity: ui.detectedQuantity, enteredQuantity: entered } : null;
        submitBtn.disabled = ui.busy || !isMismatchConfirmed(entered);
      },
    });
    mismatchBox.replaceChildren(
      h('div', { class: 'notice stack', role: 'alert' },
        h('p', {}, `This shipment lists ${n(ui.detectedQuantity)} pieces, but you entered ${n(entered)}. Please verify the order quantity.`),
        h('label', { class: 'confirm-row' }, check, h('span', {}, `I verified the order quantity is ${n(entered)} pieces and want to record this difference in the audit history.`))),
    );
    submitBtn.disabled = ui.busy || !confirmed;
  };
  syncMismatch();

  const lotInput = h('input', {
    type: 'number', min: 2, step: 1, required: true, placeholder: 'e.g. 3000', value: ui.form.lot,
    oninput: (e) => { ui.lotTouched = true; ui.form.lot = e.target.value; ui.confirmedMismatch = null; syncMismatch(); },
  });
  const lotLabel = h('label', {},
    'Order quantity (pieces)',
    lotInput,
    Number.isInteger(ui.detectedQuantity) && h('span', { class: 'small muted' }, `Detected ${n(ui.detectedQuantity)} from shipment summary`));

  const details = h('details', { open: !!ui.form.advancedOpen, ontoggle: (e) => { ui.form.advancedOpen = e.target.open; } },
    h('summary', { class: 'muted small' }, `Sampling standard: level ${level}, AQL ${major} major, ${minor} minor`),
    h('div', { class: 'form' },
      choose('Inspection level', 'level', [['I', 'I (fewer pieces)'], ['II', 'II (normal)'], ['III', 'III (more pieces)']], 'II'),
      choose('Major AQL', 'major', aql, '2.5'), choose('Minor AQL', 'minor', aql, '4')));
  return h('form', { class: 'stack', onsubmit: start },
    h('h2', {}, 'Inspect this shipment before it leaves'),
    h('p', { class: 'muted' }, 'Enter what was ordered. The app works out how many pieces to check and picks the cartons at random.'),
    ui.detection?.error && h('p', { class: 'notice small', role: 'alert' }, ui.detection.error),
    h('div', { class: 'form' },
      lotLabel,
      field('Number of cartons', 'cartons', { type: 'number', min: 1, max: 5000, step: 1, required: true, placeholder: 'e.g. 60' }, ''),
      field('Supplier (optional)', 'supplier', { type: 'text', maxLength: 80, placeholder: 'Northwind Apparel' }, '')),
    mismatchBox,
    details,
    h('div', {}, submitBtn));
}

function stepperView(r) {
  const steps = ['Shipment details', 'Sample selection', 'Inspection', 'Defect recording', 'Final result'];
  let activeIdx = 0;
  if (r) {
    if (r.result) activeIdx = 4;
    else if (r.photos.length > 0 || r.defects.length > 0) activeIdx = 3;
    else activeIdx = 2;
  }
  return h('ol', { class: 'panel-stepper', 'aria-label': 'Inspection progress steps' },
    steps.map((label, i) => {
      const done = r?.result ? i <= 4 : i < activeIdx;
      const active = !r?.result && i === activeIdx;
      return h('li', { class: `pstep ${done ? 'is-done' : active ? 'is-active' : ''}` },
        h('span', { class: 'pstep-dot' }, done ? '✓' : String(i + 1)),
        h('span', { class: 'pstep-label' }, label));
    }));
}

function progressRingSvg(inspected, total) {
  const pct = total > 0 ? Math.min(100, Math.round((inspected / total) * 100)) : 0;
  const r = 18;
  const c = 2 * Math.PI * r;
  const len = (pct / 100) * c;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 44 44');
  svg.setAttribute('class', 'ring-svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `${pct}% inspected`);
  const bg = document.createElementNS(ns, 'circle');
  bg.setAttribute('cx', '22'); bg.setAttribute('cy', '22'); bg.setAttribute('r', String(r));
  bg.setAttribute('fill', 'none'); bg.setAttribute('stroke', 'var(--line)'); bg.setAttribute('stroke-width', '4');
  svg.appendChild(bg);
  const fg = document.createElementNS(ns, 'circle');
  fg.setAttribute('cx', '22'); fg.setAttribute('cy', '22'); fg.setAttribute('r', String(r));
  fg.setAttribute('fill', 'none'); fg.setAttribute('stroke', pct === 100 ? 'var(--good)' : 'var(--brand)'); fg.setAttribute('stroke-width', '4');
  fg.setAttribute('stroke-linecap', 'round');
  fg.setAttribute('stroke-dasharray', `${len} ${c - len}`);
  fg.setAttribute('transform', 'rotate(-90 22 22)');
  fg.setAttribute('class', 'ring-fg');
  svg.appendChild(fg);
  const txt = document.createElementNS(ns, 'text');
  txt.setAttribute('x', '22'); txt.setAttribute('y', '25'); txt.setAttribute('text-anchor', 'middle');
  txt.setAttribute('class', 'ring-txt');
  txt.textContent = `${pct}%`;
  svg.appendChild(txt);
  return svg;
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
    const remaining = Math.max(0, accept - counts[s]);
    const allowance = counts[s] >= reject ? 'Over AQL limit' : remaining === 0 ? 'At limit — next fails' : `${remaining} remaining before limit`;
    return h('div', { class: `meter ${stateCls}` },
      h('div', { class: 'row between' }, h('span', {}, title(s)), h('span', { class: 'count num' }, `${counts[s]} of ${accept} allowed`)),
      h('div', { class: 'track' }, fill, notch),
      h('span', { class: 'muted small' }, allowance));
  }));
}

function cartonsView(r) {
  const doneCount = r.cartons.filter((c) => c.done).length;
  const allDone = doneCount === r.cartons.length;
  const totalCartons = ui.data.state.setup?.cartonCount ?? r.cartons.length;
  const baseCartons = Math.min(Math.ceil(Math.sqrt(totalCartons)), r.plan.sampleSize);
  const extraCartons = Math.max(0, r.cartons.length - baseCartons);
  return h('section', { class: 'stack' },
    h('div', { class: 'row between' },
      h('h3', { class: 'num' }, `${r.cartons.length} of ${n(totalCartons)} cartons selected`),
      h('span', { class: `pill num ${allDone ? 'good' : ''}` }, `${doneCount} / ${r.cartons.length} checked`)),
    extraCartons > 0 && h('p', { class: 'muted small' }, `Started with ${baseCartons} random cartons (√${n(totalCartons)}), then added ${extraCartons} more because the initial cartons did not hold enough pieces to reach the ${r.plan.sampleSize}-piece sample.`),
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
  paint(canvas, bitmaps.get(id));
  const stage = h('div', { class: 'zoom-stage' }, canvas);
  stage.style.transform = `translate(${ui.panX}px, ${ui.panY}px) scale(${ui.zoom})`;
  stage.style.transformOrigin = 'center center';
  const box = h('div', { class: `photo ${open ? 'open' : ''} ${ui.zoom > 1 ? 'zoomable' : ''}` }, stage);
  let dragged = false;
  if (ui.zoom > 1) {
    let dragging = false;
    let startClientX = 0; let startClientY = 0;
    let originPanX = 0; let originPanY = 0;
    let captured = false;
    const stopDrag = () => {
      if (!dragging) return;
      dragging = false;
      captured = false;
      stage.style.transition = '';
    };
    box.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      dragging = true;
      dragged = false;
      captured = false;
      startClientX = e.clientX; startClientY = e.clientY;
      originPanX = ui.panX; originPanY = ui.panY;
      stage.style.transition = 'none';
    });
    box.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startClientX;
      const dy = e.clientY - startClientY;
      if (Math.hypot(dx, dy) > 4) {
        dragged = true;
        if (!captured) {
          captured = true;
          box.setPointerCapture?.(e.pointerId);
        }
      }
      if (!dragged) return;
      const maxX = Math.max(0, ((ui.zoom - 1) * box.clientWidth) / 2);
      const maxY = Math.max(0, ((ui.zoom - 1) * box.clientHeight) / 2);
      ui.panX = Math.min(maxX, Math.max(-maxX, originPanX + dx));
      ui.panY = Math.min(maxY, Math.max(-maxY, originPanY + dy));
      stage.style.transform = `translate(${ui.panX}px, ${ui.panY}px) scale(${ui.zoom})`;
    });
    box.addEventListener('pointerup', stopDrag);
    box.addEventListener('pointercancel', stopDrag);
  }
  if (open) canvas.addEventListener('click', (e) => {
    if (ui.busy || dragged) { dragged = false; return; }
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
    stage.append(pin(i + 1, extraCls, d.x, d.y, {
      'data-defect-id': d.id,
      title: `${d.type} (${d.severity}, piece ${d.piece})`,
      onmouseenter: () => highlightDefect(d.id, true),
      onmouseleave: () => highlightDefect(d.id, false),
    }));
  });
  if (ui.draft) stage.append(pin('+', `draft ${ui.justPinned ? 'pin-new' : ''}`, ui.draft.x, ui.draft.y));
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
    let stored = false;
    try {
      if (await send('addPhoto', { base64: photo.base64, dhash: photo.dhash })) {
        ui.photoId = round().photos.at(-1).id; ui.draft = null;
        bitmaps.set(ui.photoId, photo.bitmap);
        photoLoads.delete(ui.photoId);
        stored = true;
      }
    } finally {
      if (!stored) photo.bitmap?.close?.();
    }
  });
}

function photoView(r, open) {
  if (!r.photos.some((p) => p.id === ui.photoId)) { ui.photoId = r.photos.at(-1)?.id ?? null; ui.draft = null; ui.zoom = 1; ui.panX = 0; ui.panY = 0; }
  const file = h('input', { type: 'file', accept: 'image/*', class: 'hidden', onchange: (e) => { const f = e.target.files[0]; if (f) upload(() => createImageBitmap(f)); } });
  const add = open && h('div', { class: 'row' }, file, button('Add photo', () => file.click()), button('Use a sample photo', () => upload(samplePhoto), { class: 'link' }));
  const bindDrop = (el) => {
    if (!open) return el;
    el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('drop-active'); });
    el.addEventListener('dragleave', () => el.classList.remove('drop-active'));
    el.addEventListener('drop', (e) => {
      e.preventDefault(); el.classList.remove('drop-active');
      const f = e.dataTransfer?.files?.[0];
      if (f && f.type.startsWith('image/')) upload(() => createImageBitmap(f));
    });
    return el;
  };
  if (!r.photos.length) return open ? bindDrop(h('div', { class: 'empty' }, icon('upload', 22), h('strong', {}, 'Found a defect? Add or drop a photo here.'), h('span', { class: 'muted small' }, 'Drag & drop a JPG/PNG or choose a file, then tap the defect spot.'), add)) : h('p', { class: 'muted' }, 'No photos were needed.');
  const currentIdx = r.photos.findIndex((p) => p.id === ui.photoId);
  const current = r.photos[currentIdx];
  const stepPhoto = (delta) => {
    const next = r.photos[(currentIdx + delta + r.photos.length) % r.photos.length];
    ui.photoId = next.id; ui.draft = null; ui.zoom = 1; ui.panX = 0; ui.panY = 0; render();
  };
  const zoomControls = h('div', { class: 'row between small' },
    h('div', { class: 'row', style: 'gap: 4px;' },
      h('button', { type: 'button', class: 'chip', disabled: ui.zoom <= 1, title: 'Zoom out', onclick: () => { ui.zoom = Math.max(1, +(ui.zoom - 0.5).toFixed(1)); if (ui.zoom === 1) { ui.panX = 0; ui.panY = 0; } else { ui.panX *= 0.6; ui.panY *= 0.6; } render(); } }, icon('zoomOut', 13)),
      h('span', { class: 'muted num' }, `${Math.round(ui.zoom * 100)}%`),
      h('button', { type: 'button', class: 'chip', disabled: ui.zoom >= 3, title: 'Zoom in', onclick: () => { ui.zoom = Math.min(3, +(ui.zoom + 0.5).toFixed(1)); render(); } }, icon('zoomIn', 13))),
    r.photos.length > 1 && h('div', { class: 'row', style: 'gap: 4px;' },
      h('button', { type: 'button', class: 'chip', title: 'Previous photo', onclick: () => stepPhoto(-1) }, icon('chevronLeft', 13)),
      h('span', { class: 'muted num' }, `${currentIdx + 1} / ${r.photos.length}`),
      h('button', { type: 'button', class: 'chip', title: 'Next photo', onclick: () => stepPhoto(1) }, icon('chevronRight', 13))));
  return bindDrop(h('div', { class: 'stack' }, photoCanvas(r, open), zoomControls,
    current.similarTo && h('p', { class: 'notice small' }, 'This photo looks very similar to an earlier one. Check that it shows a different piece.'),
    r.photos.length > 1 && h('div', { class: 'row' }, r.photos.map((p, i) => button(`Photo ${i + 1}`, () => { ui.photoId = p.id; ui.draft = null; ui.zoom = 1; ui.panX = 0; ui.panY = 0; render(); }, { 'aria-pressed': String(p.id === ui.photoId), class: p.id === ui.photoId ? 'primary' : '' }))),
    add));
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
          if (multi && ui.photoId !== d.photoId) { ui.spotlightId = d.id; ui.photoId = d.photoId; ui.draft = null; ui.zoom = 1; ui.panX = 0; ui.panY = 0; render(); }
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
  const totalCartons = ui.data.state.setup?.cartonCount ?? r.cartons.length;
  const remaining = Math.max(0, r.plan.sampleSize - live.inspected);
  const heading = failed ? 'Over the limit: this shipment fails' : live.result === 'PASS' ? 'All pieces checked — ready to close' : `${live.inspected} of ${r.plan.sampleSize} pieces checked`;
  const detail = failed ? `Too many defective pieces: ${overLimit(r, live.counts, live.broken)}. Close the inspection to record the result.`
    : live.result === 'PASS' ? 'All sampled pieces are within AQL limits. Close the inspection so Jira confirms and seals the PASS verdict.'
      : `${remaining} piece${remaining === 1 ? '' : 's'} remaining before inspection completion (${n(r.plan.lotSize)} pieces ordered, ${r.cartons.length} of ${n(totalCartons)} cartons selected).`;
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
        h('div', { class: 'verdict-title' }, progressRingSvg(live.inspected, r.plan.sampleSize), h('div', {}, h('h2', { class: 'num' }, heading))),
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
  const copyText = async (text) => {
    if (navigator.clipboard?.writeText) {
      try { await navigator.clipboard.writeText(text); return true; } catch { /* fallback below */ }
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch { return false; }
  };
  const sealBtn = button(`Seal: ${r.seal.slice(0, 12)}`, () => {
    copyText(r.seal).then((ok) => {
      if (!ok) return;
      clearTimeout(ui.copyTimer);
      sealBtn.textContent = 'Copied ✓';
      sealBtn.classList.add('copied');
      ui.copyTimer = setTimeout(() => {
        sealBtn.textContent = `Seal: ${r.seal.slice(0, 12)}`;
        sealBtn.classList.remove('copied');
      }, 1800);
    });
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

function auditHistoryView(state) {
  const mismatch = state.setup?.quantityMismatch ?? state.rounds[0]?.quantityMismatch;
  const older = state.rounds.slice(0, -1);
  if (!older.length && !mismatch) return null;
  return h('section', { class: 'stack' }, h('h3', {}, 'Inspection audit history'),
    mismatch && h('p', { class: 'notice small' },
      `Shipment summary listed ${n(mismatch.detectedQuantity)} pieces. Confirmed order quantity: ${n(mismatch.enteredQuantity)} pieces (confirmed by ${mismatch.confirmedBy} on ${new Date(mismatch.confirmedAt).toLocaleString()}).`),
    older.length > 0 && h('ol', { class: 'list' }, older.map((r) => h('li', {}, h('div', {}, `Inspection ${r.no}: failed, ${overLimit(r, r.counts, r.broken)}`,
      h('div', { class: 'muted small' }, `Then fixed: ${state.rounds[r.no]?.fixNote ?? 'Re-inspected'}`))))));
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
    stepperView(r),
    ...(!r ? [setupView()] : r.result ? closedView(r) : openView(r)),
    auditHistoryView(ui.data.state),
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
