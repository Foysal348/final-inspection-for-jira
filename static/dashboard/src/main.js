import { invoke, router, view } from '@forge/bridge';
import { h } from '../../shared/dom.js';
import { paint } from '../../shared/photo.js';
import { icon } from '../../shared/icons.js';
import { mountAmbientCanvas } from '../../shared/ambient.js';
import {
  filterByGlobalCriteria,
  queryShipments,
  summarizeFilteredShipments,
  csvCell,
} from '../../shared/analytics.js';
import { renderImpactExplorer } from './graph-explorer.js';

const app = document.getElementById('app');
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const readTheme = () => { try { const v = localStorage.getItem('fi_dash_theme'); return v === null ? true : v === 'telemetry'; } catch { return true; } };
const saveTheme = (on) => { try { localStorage.setItem('fi_dash_theme', on ? 'telemetry' : 'native'); } catch { /* ignore */ } };

const TABS = [
  { id: 'overview', label: 'Overview', ic: 'overview' },
  { id: 'shipments', label: 'Shipments', ic: 'shipments' },
  { id: 'inspections', label: 'Inspections', ic: 'inspections' },
  { id: 'suppliers', label: 'Suppliers', ic: 'suppliers' },
  { id: 'analytics', label: 'Defect Analytics', ic: 'analytics' },
  { id: 'gallery', label: 'Evidence Gallery', ic: 'gallery' },
  { id: 'reports', label: 'Reports', ic: 'reports' },
  { id: 'graph', label: 'Impact Graph', ic: 'shield' },
  { id: 'integrations', label: 'AI & Integrations', ic: 'inspections' },
];

const ui = {
  data: null,
  busy: false,
  error: '',
  tab: 'overview',
  // Global filters
  dateRange: 'all', // '7d' | '30d' | '90d' | 'all' | 'custom'
  customFrom: '',
  customTo: '',
  projectFilter: 'ALL',
  supplierFilter: 'ALL',
  // Table state
  search: '',
  statusFilter: 'ALL',
  sortBy: 'urgency',
  sortDir: 'asc',
  page: 1,
  pageSize: 10,
  inspectionsPage: 1,
  // Gallery & Lightbox state
  gallerySeverity: 'ALL',
  lightboxIndex: -1,
  lightboxList: [],
  zoom: 1,
  panX: 0,
  panY: 0,
  // Drawers & Reports
  selectedShipmentKey: null,
  selectedSupplierName: null,
  reportShipmentKey: null,
  returnFocusSelector: null,
  // Polling & motion
  autoRefresh: false,
  pollFailures: 0,
  telemetryTheme: readTheme(),
  animateEntrance: true,
  tabChanged: false,
  prevKpis: null,
  changedKpis: new Set(),
  selectedDonutSeg: null,
  // Shipment Impact Graph state (lazily loaded)
  graphData: null,
  graphLoading: false,
  graphError: '',
  graphFocusKey: null,
};

const bitmaps = new Map();
const photoLoads = new Map();
const activeRAFs = new Set();
const n = (v) => Number(v ?? 0).toLocaleString('en-US');
const photoCacheKey = (item) => `${item.issueId}:${item.photoId}`;

function applyTheme() {
  if (ui.telemetryTheme) document.documentElement.setAttribute('data-theme', 'telemetry');
  else document.documentElement.removeAttribute('data-theme');
}
applyTheme();

function cancelAllAnimations() {
  for (const id of activeRAFs) cancelAnimationFrame(id);
  activeRAFs.clear();
}

function scheduleRAF(fn) {
  const id = requestAnimationFrame((ts) => {
    activeRAFs.delete(id);
    fn(ts);
  });
  activeRAFs.add(id);
  return id;
}

// Single floating 60fps chart tooltip
const tooltip = document.createElement('div');
tooltip.className = 'chart-tooltip';
tooltip.setAttribute('role', 'tooltip');
document.body.appendChild(tooltip);

function showTooltip(text, x, y) {
  tooltip.textContent = text;
  const cx = Math.min(Math.max(140, x), Math.max(140, window.innerWidth - 140));
  const below = y < 70;
  tooltip.style.left = `${cx}px`;
  tooltip.style.top = `${below ? y + 18 : y}px`;
  tooltip.style.transform = below ? 'translate(-50%, 0%) scale(1)' : '';
  tooltip.classList.add('visible');
}
function hideTooltip() { tooltip.classList.remove('visible'); }

function bindTooltip(el, text) {
  el.addEventListener('mouseenter', (e) => showTooltip(text, e.clientX, e.clientY));
  el.addEventListener('mousemove', (e) => showTooltip(text, e.clientX, e.clientY));
  el.addEventListener('mouseleave', hideTooltip);
  el.addEventListener('focus', () => {
    const r = el.getBoundingClientRect();
    showTooltip(text, r.left + r.width / 2, r.top);
  });
  el.addEventListener('blur', hideTooltip);
}

// Animate counters from previous value (or 0 on initial entrance) to target value
function animateCounter(el, target, fromValue, suffix = '') {
  if (target === null || target === undefined || Number.isNaN(target)) {
    el.textContent = '—';
    return;
  }
  const startVal = Number.isFinite(fromValue) ? fromValue : 0;
  if ((!ui.animateEntrance && startVal === target) || reducedMotion()) {
    el.textContent = `${n(target)}${suffix}`;
    return;
  }
  const duration = 680;
  const t0 = performance.now();
  const step = (now) => {
    const p = Math.min(1, (now - t0) / duration);
    const eased = 1 - ((1 - p) ** 3);
    const val = Math.round(startVal + (target - startVal) * eased);
    el.textContent = `${n(val)}${suffix}`;
    if (p < 1) scheduleRAF(step);
  };
  el.textContent = `${n(startVal)}${suffix}`;
  scheduleRAF(step);
}

function animateBarWidth(el, pct) {
  el.classList.toggle('no-star', pct <= 0 || pct >= 100);
  if (!ui.animateEntrance || reducedMotion()) {
    el.style.width = `${pct}%`;
    return;
  }
  el.style.width = '0%';
  scheduleRAF(() => scheduleRAF(() => { el.style.width = `${pct}%`; }));
}

// Controlled polling with exponential backoff (30s -> 60s -> 120s on failures)
let pollTimer = null;
function schedulePoll() {
  clearTimeout(pollTimer);
  pollTimer = null;
  if (!ui.autoRefresh) return;
  const delay = Math.min(120_000, 30_000 * (2 ** Math.min(ui.pollFailures, 2)));
  pollTimer = setTimeout(async () => {
    if (!document.hidden && !ui.busy && ui.lightboxIndex < 0 && !ui.selectedShipmentKey && !ui.selectedSupplierName) {
      await loadDashboard({ silent: true });
    }
    schedulePoll();
  }, delay);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && ui.autoRefresh) schedulePoll();
});

async function loadDashboard({ silent = false } = {}) {
  if (ui.busy) return;
  const firstLoad = !ui.data;
  const prevScrollY = window.scrollY;
  const prevKpis = ui.data ? computeViewModel().kpis : null;
  ui.busy = true;
  if (!silent) { ui.error = ''; render(); }
  try {
    const res = await invoke('overview');
    if (res?.error) {
      ui.pollFailures += 1;
      ui.error = res.error;
    } else {
      ui.pollFailures = 0;
      ui.data = res;
      // Clear transient photo errors so manual refreshes retry previously failed photos.
      for (const [k, st] of photoLoads.entries()) {
        if (st === 'error') photoLoads.delete(k);
      }
      ui.prevKpis = prevKpis;
      ui.animateEntrance = firstLoad;
      if (prevKpis) {
        const nextKpis = computeViewModel().kpis;
        ui.changedKpis = new Set(Object.keys(nextKpis).filter((k) => typeof nextKpis[k] === 'number' && nextKpis[k] !== prevKpis[k]));
      }
      if (!ui.reportShipmentKey && res.shipments?.length) ui.reportShipmentKey = res.shipments[0].key;
    }
  } catch (e) {
    console.error('dashboard load', e);
    ui.pollFailures += 1;
    if (!silent) ui.error = 'Could not load Quality Control Dashboard. Check your connection and try again.';
  }
  ui.busy = false;
  render();
  if (silent) window.scrollTo(0, prevScrollY);
}

function refreshPhotoSlots(item) {
  const k = photoCacheKey(item);
  const slots = app.querySelectorAll(`[data-photo-slot="${CSS.escape(k)}"]`);
  for (const slot of slots) {
    const isLarge = slot.dataset.photoLarge === 'true';
    slot.replaceWith(galleryCardCanvas(item, isLarge));
  }
}

async function fetchPhoto(item) {
  const k = photoCacheKey(item);
  if (bitmaps.has(k) || photoLoads.get(k) === 'loading') return;
  photoLoads.set(k, 'loading');
  try {
    const { base64 } = await invoke('photo', { issueId: item.issueId, photoId: item.photoId });
    if (!base64) { photoLoads.set(k, 'error'); refreshPhotoSlots(item); return; }
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    bitmaps.set(k, await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' })));
    photoLoads.delete(k);
  } catch (e) {
    console.error('gallery photo', e);
    photoLoads.set(k, 'error');
  }
  refreshPhotoSlots(item);
}

function closeOverlays() {
  const restoreSel = ui.returnFocusSelector;
  ui.lightboxIndex = -1;
  ui.selectedShipmentKey = null;
  ui.selectedSupplierName = null;
  ui.returnFocusSelector = null;
  ui.zoom = 1; ui.panX = 0; ui.panY = 0;
  hideTooltip();
  render();
  if (restoreSel) app.querySelector(restoreSel)?.focus();
}

function openShipmentDrawer(key, focusSel) {
  ui.returnFocusSelector = focusSel ?? null;
  ui.selectedShipmentKey = key;
  render();
  app.querySelector('[role="dialog"] button, [role="dialog"]')?.focus();
}

function openSupplierDrawer(name, focusSel) {
  ui.returnFocusSelector = focusSel ?? null;
  ui.selectedSupplierName = name;
  render();
  app.querySelector('[role="dialog"] button, [role="dialog"]')?.focus();
}

function openLightbox(list, idx, focusSel) {
  ui.returnFocusSelector = focusSel ?? null;
  ui.lightboxList = list;
  ui.lightboxIndex = idx;
  ui.zoom = 1; ui.panX = 0; ui.panY = 0;
  render();
  app.querySelector('[role="dialog"] button, [role="dialog"]')?.focus();
}

document.addEventListener('keydown', (e) => {
  const hasOverlay = ui.lightboxIndex >= 0 || Boolean(ui.selectedShipmentKey) || Boolean(ui.selectedSupplierName);
  if (e.key === 'Escape') {
    if (hasOverlay) closeOverlays();
  } else if (e.key === 'Tab' && hasOverlay) {
    const dialog = app.querySelector('[role="dialog"]');
    if (!dialog) return;
    const focusables = [...dialog.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')];
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
      e.preventDefault();
      first.focus();
    }
  } else if (ui.lightboxIndex >= 0 && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
    e.preventDefault();
    const delta = e.key === 'ArrowRight' ? 1 : -1;
    const nextIdx = (ui.lightboxIndex + delta + ui.lightboxList.length) % ui.lightboxList.length;
    ui.lightboxIndex = nextIdx;
    ui.zoom = 1; ui.panX = 0; ui.panY = 0;
    render();
    app.querySelector('[role="dialog"]')?.focus();
  }
});

function switchTab(id, opts = {}) {
  clearTimeout(searchTimer);
  ui.tab = id;
  if (opts.statusFilter !== undefined) ui.statusFilter = opts.statusFilter;
  if (opts.supplierFilter !== undefined) ui.supplierFilter = opts.supplierFilter;
  if (opts.gallerySeverity !== undefined) ui.gallerySeverity = opts.gallerySeverity;
  if (opts.page !== undefined) ui.page = opts.page;
  ui.tabChanged = true;
  ui.animateEntrance = true;
  ui.selectedDonutSeg = null;
  hideTooltip();
  if (id === 'graph' && !ui.graphData && !ui.graphLoading) {
    loadImpactGraph();
    return;
  }
  render();
}

let graphReqSeq = 0;
async function loadImpactGraph(focusKey = ui.graphFocusKey) {
  const reqId = ++graphReqSeq;
  ui.graphFocusKey = focusKey ?? null;
  ui.graphLoading = true;
  ui.graphError = '';
  render();
  try {
    const res = await invoke('impactGraph', { focusKey: ui.graphFocusKey });
    if (reqId !== graphReqSeq) return;
    if (res?.error) {
      ui.graphError = res.error;
    } else {
      ui.graphData = res;
    }
  } catch (e) {
    if (reqId !== graphReqSeq) return;
    console.error('dashboard impactGraph', e);
    ui.graphError = 'Could not load Shipment Impact Graph right now.';
  }
  ui.graphLoading = false;
  render();
}

function computeViewModel() {
  if (!ui.data) return null;
  const filteredShipments = filterByGlobalCriteria(ui.data.shipments ?? [], {
    dateRange: ui.dateRange,
    customFrom: ui.customFrom,
    customTo: ui.customTo,
    project: ui.projectFilter,
    supplier: ui.supplierFilter,
  });
  const agg = summarizeFilteredShipments(filteredShipments, ui.data.gallery ?? [], ui.data.alerts ?? []);
  const keySet = new Set(filteredShipments.map((s) => s.key));
  const filteredInspections = (ui.data.inspections ?? []).filter((r) => keySet.has(r.key));
  return { ...agg, shipments: filteredShipments, inspections: filteredInspections };
}

function button(label, onclick, props = {}) {
  return h('button', { type: 'button', onclick, ...props, disabled: !!props.disabled }, label);
}

function statusPill(status) {
  const map = { PASS: ['good', 'Passed'], FAIL: ['bad', 'Failed'], IN_PROGRESS: ['warn', 'In progress'], TAMPERED: ['bad', 'Tampered'] };
  const [cls, label] = map[status] ?? ['', status];
  return h('span', { class: `pill ${cls}` }, h('span', { class: 'pill-dot' }), label);
}

function riskPill(risk) {
  const map = { HIGH: ['bad', 'High risk'], MEDIUM: ['warn', 'Watch'], LOW: ['good', 'Healthy'] };
  const [cls, label] = map[risk] ?? ['', risk];
  return h('span', { class: `pill ${cls}` }, h('span', { class: 'pill-dot' }), label);
}

function downloadCsv(filename, headers, rows) {
  const lines = [headers.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))];
  const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function headerView() {
  const updated = ui.data?.generatedAt ? `Updated ${new Date(ui.data.generatedAt).toLocaleTimeString()}` : '';
  const themeBtn = h('button', {
    type: 'button',
    class: `theme-toggle ${ui.telemetryTheme ? 'is-telemetry' : ''}`,
    title: 'Toggle dark telemetry mode',
    onclick: () => { ui.telemetryTheme = !ui.telemetryTheme; saveTheme(ui.telemetryTheme); applyTheme(); render(); },
  }, icon(ui.telemetryTheme ? 'sun' : 'moon', 14), ui.telemetryTheme ? 'Jira Native' : 'Dark Mode');

  const pollBtn = h('button', {
    type: 'button',
    class: `live-toggle ${ui.autoRefresh ? 'is-on' : ''}`,
    title: 'Automatically poll Jira every 30 seconds while this tab is visible',
    onclick: () => { ui.autoRefresh = !ui.autoRefresh; ui.pollFailures = 0; schedulePoll(); render(); },
  }, h('span', { class: `beacon ${ui.autoRefresh ? 'live-good' : ''}` }), ui.autoRefresh ? 'Auto-refresh: 30s' : 'Auto-refresh: Off');

  return h('header', { class: `dash-header row between ${ui.animateEntrance ? 'header-in' : ''}` },
    h('div', { class: 'row', style: 'gap: 12px;' },
      h('span', { class: 'brand-mark' }, icon('shield', 20)),
      h('div', { class: 'stack', style: 'gap: 2px;' },
        h('h1', { class: 'dash-title' }, 'Quality Control Dashboard'),
        h('p', { class: 'muted small' }, 'ISO 2859-1 pre-shipment inspection analytics, supplier risk, defect evidence & audit trail.'))),
    h('div', { class: 'row no-print' },
      updated && h('span', { class: 'muted small num' }, updated),
      themeBtn,
      pollBtn,
      h('button', { type: 'button', disabled: ui.busy, onclick: () => loadDashboard() }, icon('refresh', 14, ui.busy ? 'ui-icon spin' : 'ui-icon'), ui.busy ? 'Refreshing…' : 'Refresh'),
      h('button', { type: 'button', class: 'primary', disabled: !ui.data, onclick: () => window.print() }, icon('print', 14), 'Print / PDF')));
}

function globalFilterBar() {
  const projects = ui.data.projects ?? [];
  const allSuppliers = [...new Set((ui.data.shipments ?? []).map((s) => s.supplier))].sort();
  const hasGlobal = ui.dateRange !== 'all' || ui.projectFilter !== 'ALL' || ui.supplierFilter !== 'ALL';
  const ranges = [['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days'], ['all', 'All time'], ['custom', 'Custom']];

  return h('div', { class: 'filter-bar row between no-print' },
    h('div', { class: 'row', style: 'gap: 6px;' },
      ranges.map(([id, label]) => button(label, () => { ui.dateRange = id; ui.page = 1; render(); }, {
        class: `chip ${ui.dateRange === id ? 'primary' : ''}`,
      })),
      ui.dateRange === 'custom' && h('div', { class: 'row', style: 'gap: 6px;' },
        h('input', { type: 'date', class: 'date-input', 'aria-label': 'Start date', value: ui.customFrom, onchange: (e) => { ui.customFrom = e.target.value; ui.page = 1; render(); } }),
        h('span', { class: 'muted small' }, 'to'),
        h('input', { type: 'date', class: 'date-input', 'aria-label': 'End date', value: ui.customTo, onchange: (e) => { ui.customTo = e.target.value; ui.page = 1; render(); } }))),
    h('div', { class: 'row', style: 'gap: 8px;' },
      projects.length > 0 && h('select', { 'aria-label': 'Filter by project', style: 'max-width: 165px;', onchange: (e) => { ui.projectFilter = e.target.value; ui.page = 1; render(); } },
        h('option', { value: 'ALL', selected: ui.projectFilter === 'ALL' }, 'All projects'),
        projects.map((p) => h('option', { value: p, selected: ui.projectFilter === p }, p))),
      allSuppliers.length > 0 && h('select', { 'aria-label': 'Filter by supplier', style: 'max-width: 210px;', onchange: (e) => { ui.supplierFilter = e.target.value; ui.page = 1; render(); } },
        h('option', { value: 'ALL', selected: ui.supplierFilter === 'ALL' }, 'All suppliers'),
        allSuppliers.map((sup) => h('option', { value: sup, selected: ui.supplierFilter === sup }, sup))),
      hasGlobal && button('Clear filters', () => {
        ui.dateRange = 'all'; ui.customFrom = ''; ui.customTo = ''; ui.projectFilter = 'ALL'; ui.supplierFilter = 'ALL'; ui.statusFilter = 'ALL'; ui.search = ''; ui.page = 1;
        render();
      }, { class: 'link' })));
}

function tabsView(vm) {
  const counts = {
    overview: null,
    shipments: vm.shipments.length,
    inspections: vm.inspections.length,
    suppliers: vm.suppliers.length,
    analytics: vm.kpis.totalDefects,
    gallery: vm.gallery.length,
    reports: null,
    graph: ui.graphData?.stats?.nodes ?? null,
    integrations: null,
  };
  return h('nav', {
    class: 'dash-tabs no-print',
    role: 'tablist',
    'aria-label': 'Dashboard sections',
    onkeydown: (e) => {
      if (ui.lightboxIndex >= 0 || ui.selectedShipmentKey || ui.selectedSupplierName) return;
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const idx = TABS.findIndex((t) => t.id === ui.tab);
      const next = TABS[(idx + (e.key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length];
      switchTab(next.id);
      app.querySelector(`[data-tab="${next.id}"]`)?.focus();
    },
  },
  TABS.map((t) => h('button', {
    type: 'button',
    role: 'tab',
    'data-tab': t.id,
    'aria-selected': String(ui.tab === t.id),
    tabindex: ui.tab === t.id ? 0 : -1,
    class: `dash-tab ${ui.tab === t.id ? 'is-active' : ''}`,
    onclick: () => switchTab(t.id),
  }, icon(t.ic, 14), t.label, counts[t.id] !== null && h('span', { class: 'tab-count num' }, String(counts[t.id])))));
}

function kpiCard({ id, label, numVal, suffix = '', sub, tone, ic, stagger, tip, onclick }) {
  const valEl = h('strong', { class: 'kpi-value num' }, '—');
  const prevVal = ui.prevKpis?.[id];
  animateCounter(valEl, numVal, ui.animateEntrance ? 0 : prevVal, suffix);
  const changed = ui.changedKpis.has(id);
  const el = h('button', {
    type: 'button',
    class: `kpi-card kpi-btn tone-${tone} ${ui.animateEntrance ? 'stagger-in' : ''} ${changed ? 'kpi-changed' : ''}`,
    style: `--stagger: ${stagger};`,
    onclick,
  },
  h('span', { class: 'kpi-head muted small' },
    h('span', { class: 'row', style: 'gap: 6px;' }, icon(ic, 14), label),
    h('span', { class: 'kpi-arrow', 'aria-hidden': 'true' }, '→')),
  valEl,
  h('span', { class: 'muted small num' }, sub));
  if (tip) bindTooltip(el, tip);
  return el;
}

function statusDonutSvg(kpis) {
  const total = Math.max(1, kpis.totalShipments);
  const segments = [
    { key: 'Passed', status: 'PASS', count: kpis.passedCount, color: 'var(--good)' },
    { key: 'Failed', status: 'FAIL', count: kpis.failedCount, color: 'var(--bad)' },
    { key: 'In progress', status: 'IN_PROGRESS', count: kpis.inProgressCount, color: 'var(--warnbold)' },
    { key: 'Tampered', status: 'TAMPERED', count: kpis.tamperedCount, color: '#5d1f1a' },
  ].filter((s) => s.count > 0);

  const r = 42;
  const c = 2 * Math.PI * r;
  let offset = 0;
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 120 120');
  svg.setAttribute('class', 'donut-svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `Inspection outcomes across ${kpis.totalShipments} shipments`);

  const bg = document.createElementNS(svgNS, 'circle');
  bg.setAttribute('cx', '60'); bg.setAttribute('cy', '60'); bg.setAttribute('r', String(r));
  bg.setAttribute('fill', 'none'); bg.setAttribute('stroke', 'var(--line)'); bg.setAttribute('stroke-width', '14');
  svg.appendChild(bg);

  const centerVal = document.createElementNS(svgNS, 'text');
  centerVal.setAttribute('x', '60'); centerVal.setAttribute('y', '58'); centerVal.setAttribute('text-anchor', 'middle');
  centerVal.setAttribute('class', 'donut-val');
  const centerSub = document.createElementNS(svgNS, 'text');
  centerSub.setAttribute('x', '60'); centerSub.setAttribute('y', '74'); centerSub.setAttribute('text-anchor', 'middle');
  centerSub.setAttribute('class', 'donut-sub');

  const resetCenter = () => {
    centerVal.textContent = kpis.overallPassRate !== null ? `${kpis.overallPassRate}%` : '—';
    centerSub.textContent = 'Pass rate';
  };
  if (ui.animateEntrance && !reducedMotion()) {
    animateCounter(centerVal, kpis.overallPassRate, 0, '%');
    centerSub.textContent = 'Pass rate';
  } else {
    resetCenter();
  }

  const animate = ui.animateEntrance && !reducedMotion();
  segments.forEach((seg, idx) => {
    const len = (seg.count / total) * c;
    const pct = Math.round((seg.count / total) * 100);
    const circle = document.createElementNS(svgNS, 'circle');
    circle.setAttribute('cx', '60'); circle.setAttribute('cy', '60'); circle.setAttribute('r', String(r));
    circle.setAttribute('fill', 'none'); circle.setAttribute('stroke', seg.color); circle.setAttribute('stroke-width', '14');
    circle.setAttribute('class', 'donut-seg');
    circle.setAttribute('tabindex', '0');
    circle.setAttribute('role', 'button');
    circle.setAttribute('aria-label', `${seg.key}: ${seg.count} shipments (${pct}%)`);
    circle.setAttribute('stroke-dashoffset', String(-offset));
    circle.setAttribute('transform', 'rotate(-90 60 60)');
    if (animate) {
      circle.style.transitionDelay = `${idx * 90}ms`;
      circle.setAttribute('stroke-dasharray', `0 ${c}`);
      scheduleRAF(() => scheduleRAF(() => circle.setAttribute('stroke-dasharray', `${len} ${c - len}`)));
    } else {
      circle.setAttribute('stroke-dasharray', `${len} ${c - len}`);
    }
    const focusSeg = () => { centerVal.textContent = `${pct}%`; centerSub.textContent = seg.key; };
    bindTooltip(circle, `${seg.key}: ${n(seg.count)} (${pct}%) — click to filter`);
    circle.addEventListener('mouseenter', focusSeg);
    circle.addEventListener('focus', focusSeg);
    circle.addEventListener('mouseleave', resetCenter);
    circle.addEventListener('blur', resetCenter);
    circle.addEventListener('click', () => switchTab('shipments', { statusFilter: seg.status, page: 1 }));
    circle.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); switchTab('shipments', { statusFilter: seg.status, page: 1 }); } });
    svg.appendChild(circle);
    offset += len;
  });

  svg.appendChild(centerVal);
  svg.appendChild(centerSub);
  return svg;
}

function qualityGaugeSvg(score) {
  const target = score !== null && Number.isFinite(score) ? Math.max(0, Math.min(100, Math.round(score))) : null;
  const color = target === null ? '#98a4b8' : target >= 80 ? '#10b981' : target >= 60 ? '#06b6d4' : target >= 40 ? '#f59e0b' : '#f43f5e';
  const radius = 64;
  const strokeWidth = 11;
  const circumference = 2 * Math.PI * radius;
  const arcLength = circumference * (240 / 360);
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 176 154');
  svg.setAttribute('class', 'gauge-svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', target !== null ? `Quality index ${target} out of 100` : 'No closed inspections yet');

  const defs = document.createElementNS(ns, 'defs');
  const grad = document.createElementNS(ns, 'linearGradient');
  grad.setAttribute('id', 'fi-gauge-grad');
  grad.setAttribute('x1', '0%'); grad.setAttribute('y1', '100%'); grad.setAttribute('x2', '100%'); grad.setAttribute('y2', '0%');
  const s1 = document.createElementNS(ns, 'stop'); s1.setAttribute('offset', '0%'); s1.setAttribute('stop-color', '#ff6b2c');
  const s2 = document.createElementNS(ns, 'stop'); s2.setAttribute('offset', '100%'); s2.setAttribute('stop-color', color);
  grad.append(s1, s2);
  defs.appendChild(grad);
  svg.appendChild(defs);

  const track = document.createElementNS(ns, 'circle');
  track.setAttribute('cx', '88'); track.setAttribute('cy', '88'); track.setAttribute('r', String(radius));
  track.setAttribute('fill', 'none'); track.setAttribute('stroke', 'var(--line)'); track.setAttribute('stroke-width', String(strokeWidth));
  track.setAttribute('stroke-dasharray', `${arcLength} ${circumference}`);
  track.setAttribute('stroke-linecap', 'round');
  track.setAttribute('transform', 'rotate(150 88 88)');
  svg.appendChild(track);

  const active = document.createElementNS(ns, 'circle');
  active.setAttribute('cx', '88'); active.setAttribute('cy', '88'); active.setAttribute('r', String(radius));
  active.setAttribute('fill', 'none'); active.setAttribute('stroke', 'url(#fi-gauge-grad)'); active.setAttribute('stroke-width', String(strokeWidth));
  active.setAttribute('stroke-dasharray', `${arcLength} ${circumference}`);
  active.setAttribute('stroke-linecap', 'round');
  active.setAttribute('transform', 'rotate(150 88 88)');
  active.setAttribute('class', 'gauge-arc');
  const finalOffset = target !== null ? arcLength - arcLength * (target / 100) : arcLength;
  if (ui.animateEntrance && !reducedMotion() && target !== null) {
    active.setAttribute('stroke-dashoffset', String(arcLength));
    scheduleRAF(() => scheduleRAF(() => active.setAttribute('stroke-dashoffset', String(finalOffset))));
  } else {
    active.setAttribute('stroke-dashoffset', String(finalOffset));
  }
  svg.appendChild(active);

  const val = document.createElementNS(ns, 'text');
  val.setAttribute('x', '88'); val.setAttribute('y', '88'); val.setAttribute('text-anchor', 'middle');
  val.setAttribute('class', 'gauge-val');
  val.setAttribute('fill', color);
  animateCounter(val, target, 0, '');
  svg.appendChild(val);

  const sub = document.createElementNS(ns, 'text');
  sub.setAttribute('x', '88'); sub.setAttribute('y', '106'); sub.setAttribute('text-anchor', 'middle');
  sub.setAttribute('class', 'donut-sub');
  sub.textContent = '/ 100 QUALITY';
  svg.appendChild(sub);

  return svg;
}

function qualityTrendSvg(trend) {
  const closedPoints = trend.filter((d) => d.passRate !== null);
  if (closedPoints.length < 2) {
    return h('p', { class: 'muted small' }, 'Need closed inspections across at least 2 distinct dates to plot a historical quality trend.');
  }
  const W = 440;
  const H = 148;
  const padL = 32;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'trend-svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `Historical inspection pass rate trend across ${closedPoints.length} dates`);

  // Horizontal grid lines at 0%, 50%, 100%
  for (const pct of [0, 50, 100]) {
    const y = padT + plotH - (pct / 100) * plotH;
    const line = document.createElementNS(svgNS, 'line');
    line.setAttribute('x1', String(padL)); line.setAttribute('x2', String(W - padR));
    line.setAttribute('y1', String(y)); line.setAttribute('y2', String(y));
    line.setAttribute('stroke', 'var(--line)'); line.setAttribute('stroke-dasharray', pct === 50 ? '3 3' : '');
    svg.appendChild(line);
    const lbl = document.createElementNS(svgNS, 'text');
    lbl.setAttribute('x', String(padL - 6)); lbl.setAttribute('y', String(y + 4));
    lbl.setAttribute('text-anchor', 'end'); lbl.setAttribute('class', 'chart-axis');
    lbl.textContent = `${pct}%`;
    svg.appendChild(lbl);
  }

  const pts = closedPoints.map((d, i) => {
    const x = padL + (i / (closedPoints.length - 1)) * plotW;
    const y = padT + plotH - (d.passRate / 100) * plotH;
    return { ...d, x, y };
  });

  const pathD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaD = `${pathD} L${pts.at(-1).x.toFixed(1)},${(padT + plotH).toFixed(1)} L${pts[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`;

  const area = document.createElementNS(svgNS, 'path');
  area.setAttribute('d', areaD);
  area.setAttribute('class', 'trend-area');
  svg.appendChild(area);

  const line = document.createElementNS(svgNS, 'path');
  line.setAttribute('d', pathD);
  line.setAttribute('fill', 'none');
  line.setAttribute('class', 'trend-line');
  if (ui.animateEntrance && !reducedMotion()) {
    line.setAttribute('stroke-dasharray', '1200');
    line.setAttribute('stroke-dashoffset', '1200');
    scheduleRAF(() => scheduleRAF(() => { line.setAttribute('stroke-dashoffset', '0'); }));
  }
  svg.appendChild(line);

  for (const p of pts) {
    const dot = document.createElementNS(svgNS, 'circle');
    dot.setAttribute('cx', String(p.x)); dot.setAttribute('cy', String(p.y)); dot.setAttribute('r', '4');
    dot.setAttribute('class', 'trend-dot');
    dot.setAttribute('tabindex', '0');
    bindTooltip(dot, `${p.date}: ${p.passRate}% pass (${p.passed} pass, ${p.failed} fail, ${p.defects} defects)`);
    svg.appendChild(dot);
  }

  // First & last date labels
  for (const [p, anchor] of [[pts[0], 'start'], [pts.at(-1), 'end']]) {
    const t = document.createElementNS(svgNS, 'text');
    t.setAttribute('x', String(p.x)); t.setAttribute('y', String(H - 6));
    t.setAttribute('text-anchor', anchor); t.setAttribute('class', 'chart-axis');
    t.textContent = p.date.slice(5);
    svg.appendChild(t);
  }
  return svg;
}

function spotlightWatchlist() {
  const el = document.getElementById('audit-watchlist');
  if (!el) return;
  el.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' });
  el.classList.remove('spotlight-card');
  void el.offsetWidth;
  el.classList.add('spotlight-card');
}

function overviewTab(vm) {
  const { kpis, topDefects, alerts, trend, suppliers } = vm;
  const maxDefect = Math.max(1, topDefects[0]?.count ?? 1);
  const sevTotal = Math.max(1, kpis.bySeverity.critical + kpis.bySeverity.major + kpis.bySeverity.minor);
  const staggerCls = ui.animateEntrance ? 'stagger-in' : '';

  const sevSegment = (cls, label, count) => {
    const pct = (count / sevTotal) * 100;
    const span = h('span', { class: cls, tabindex: 0, role: 'button', 'aria-label': `${label}: ${count}` });
    animateBarWidth(span, pct);
    bindTooltip(span, `${label}: ${n(count)} (${Math.round(pct)}%) — click to open gallery`);
    const go = () => switchTab('gallery', { gallerySeverity: cls });
    span.addEventListener('click', go);
    span.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    return span;
  };

  const legendBtn = (label, status, count, color) => h('li', {},
    h('button', { type: 'button', class: 'legend-btn row between small', onclick: () => switchTab('shipments', { statusFilter: status, page: 1 }) },
      h('span', { class: 'row', style: 'gap: 6px;' }, h('span', { class: 'legend-dot', style: `background: ${color};` }), label),
      h('strong', { class: 'num' }, n(count))));

  return h('div', { class: 'stack', style: 'gap: 16px;' },
    h('section', { class: 'kpi-grid-8' },
      kpiCard({ id: 'totalShipments', label: 'Inspected Shipments', numVal: kpis.totalShipments, sub: `${n(kpis.totalPiecesInspected)} pieces sampled`, tone: 'brand', ic: 'shipments', stagger: 0, tip: 'View all inspected shipments', onclick: () => switchTab('shipments', { statusFilter: 'ALL', page: 1 }) }),
      kpiCard({ id: 'passedCount', label: 'Passed', numVal: kpis.passedCount, sub: kpis.overallPassRate !== null ? `${kpis.overallPassRate}% overall pass` : 'No closed lots', tone: 'good', ic: 'check', stagger: 1, tip: 'Filter shipments that passed inspection', onclick: () => switchTab('shipments', { statusFilter: 'PASS', page: 1 }) }),
      kpiCard({ id: 'failedCount', label: 'Failed', numVal: kpis.failedCount, sub: 'Blocked pending rework', tone: kpis.failedCount > 0 ? 'bad' : 'good', ic: 'x', stagger: 2, tip: 'Filter failed shipments', onclick: () => switchTab('shipments', { statusFilter: 'FAIL', page: 1 }) }),
      kpiCard({ id: 'inProgressCount', label: 'In Progress', numVal: kpis.inProgressCount, sub: 'Active open inspections', tone: kpis.inProgressCount > 0 ? 'warn' : 'brand', ic: 'clock', stagger: 3, tip: 'Filter open inspections', onclick: () => switchTab('shipments', { statusFilter: 'IN_PROGRESS', page: 1 }) }),
      kpiCard({ id: 'blockedCount', label: 'Blocked Now', numVal: kpis.blockedCount, sub: `${kpis.tamperedCount} tampered · ${kpis.failedCount} fail`, tone: kpis.blockedCount > 0 ? 'bad' : 'good', ic: 'lock', stagger: 4, tip: 'View all shipments blocked at the Jira gate', onclick: () => switchTab('shipments', { statusFilter: 'BLOCKED', page: 1 }) }),
      kpiCard({ id: 'firstPassYield', label: 'First-Pass Yield', numVal: kpis.firstPassYield, suffix: '%', sub: 'Closed Round 1 pass rate', tone: kpis.firstPassYield !== null && kpis.firstPassYield < 75 ? 'warn' : 'good', ic: 'inspections', stagger: 5, tip: 'Compare supplier first-pass yield', onclick: () => switchTab('suppliers') }),
      kpiCard({ id: 'totalDefects', label: 'Total Defects', numVal: kpis.totalDefects, sub: `${kpis.bySeverity.critical}C · ${kpis.bySeverity.major}M · ${kpis.bySeverity.minor}m`, tone: kpis.bySeverity.critical > 0 ? 'bad' : 'brand', ic: 'analytics', stagger: 6, tip: 'Open defect analytics breakdown', onclick: () => switchTab('analytics') }),
      kpiCard({ id: 'alertCount', label: 'Audit Alerts', numVal: kpis.alertCount, sub: `${kpis.quantityMismatchCount} qty diff · ${kpis.fastPassCount} fast`, tone: kpis.alertCount > 0 ? 'warn' : 'good', ic: 'alert', stagger: 7, tip: 'Jump to Audit & Integrity Watchlist', onclick: spotlightWatchlist })),

    h('div', { class: 'dash-grid-2' },
      h('section', { class: `dash-card stack ${staggerCls}`, style: '--stagger: 4;' },
        h('div', { class: 'row between' }, h('h2', {}, 'Inspection Outcomes'), h('span', { class: 'muted small num' }, `${n(kpis.totalPiecesOrdered)} pcs ordered`)),
        h('div', { class: 'donut-wrap' },
          statusDonutSvg(kpis),
          h('ul', { class: 'legend stack' },
            legendBtn('Passed', 'PASS', kpis.passedCount, 'var(--good)'),
            legendBtn('Failed', 'FAIL', kpis.failedCount, 'var(--bad)'),
            legendBtn('In progress', 'IN_PROGRESS', kpis.inProgressCount, 'var(--warnbold)'),
            legendBtn('Tampered seal', 'TAMPERED', kpis.tamperedCount, '#5d1f1a'))),
        h('div', { class: 'stack', style: 'gap: 6px;' },
          h('div', { class: 'row between small muted' }, h('span', {}, 'Defect severity distribution'), h('span', { class: 'num' }, `${n(kpis.totalDefects)} total`)),
          h('div', { class: 'sev-bar', role: 'group', 'aria-label': `Critical ${kpis.bySeverity.critical}, Major ${kpis.bySeverity.major}, Minor ${kpis.bySeverity.minor}` },
            sevSegment('critical', 'Critical defects', kpis.bySeverity.critical),
            sevSegment('major', 'Major defects', kpis.bySeverity.major),
            sevSegment('minor', 'Minor defects', kpis.bySeverity.minor)))),

      h('section', { class: `dash-card stack ${staggerCls}`, style: '--stagger: 5;' },
        h('div', { class: 'row between' }, h('h2', {}, 'Quality Index & Historical Trend'), h('span', { class: 'muted small' }, 'Real closed inspection dates')),
        h('div', { class: 'gauge-trend-wrap' },
          qualityGaugeSvg(kpis.overallPassRate),
          h('div', { style: 'flex: 1; min-width: 240px;' }, qualityTrendSvg(trend))))),

    h('div', { class: 'dash-grid-2' },
      h('section', { class: `dash-card stack ${staggerCls}`, style: '--stagger: 6;' },
        h('div', { class: 'row between' }, h('h2', {}, 'Top Recurring Defects (Pareto)'), button('Full analytics →', () => switchTab('analytics'), { class: 'link small' })),
        topDefects.length === 0
          ? h('p', { class: 'muted small' }, 'No defects recorded in the selected window.')
          : h('div', { class: 'pareto stack' }, topDefects.slice(0, 6).map((d) => {
            const fill = h('div', { class: 'fill', style: `background: ${d.bySeverity.critical > 0 ? '#5d1f1a' : d.bySeverity.major > 0 ? 'var(--bad)' : 'var(--warnbold)'};` });
            animateBarWidth(fill, (d.count / maxDefect) * 100);
            const row = h('div', { class: 'pareto-row', tabindex: 0, role: 'button' },
              h('div', { class: 'row between small' }, h('strong', {}, d.type), h('span', { class: 'muted num' }, `${d.count} (${d.share}%)`)),
              h('div', { class: 'track' }, fill));
            bindTooltip(row, `${d.type}: ${d.count} marks (${d.share}%) · ${d.bySeverity.critical}C/${d.bySeverity.major}M/${d.bySeverity.minor}m · ${d.shipments.slice(0, 5).join(', ')}`);
            const go = () => switchTab('analytics');
            row.addEventListener('click', go);
            row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
            return row;
          }))),

      h('section', { class: `dash-card stack ${staggerCls}`, style: '--stagger: 7;' },
        h('div', { class: 'row between' }, h('h2', {}, 'Supplier First-Pass Comparison'), button('All suppliers →', () => switchTab('suppliers'), { class: 'link small' })),
        suppliers.length === 0
          ? h('p', { class: 'muted small' }, 'No supplier data in the selected window.')
          : h('div', { class: 'pareto stack' }, suppliers.slice(0, 6).map((s) => {
            const fill = h('div', { class: 'fill', style: `background: ${s.riskLevel === 'HIGH' ? 'var(--bad)' : s.riskLevel === 'MEDIUM' ? 'var(--warnbold)' : 'var(--good)'};` });
            animateBarWidth(fill, s.firstPassRate ?? 0);
            const supKey = `ov-sup-${s.supplier}`;
            const row = h('div', { class: 'pareto-row', tabindex: 0, role: 'button', 'data-focus-id': supKey },
              h('div', { class: 'row between small' }, h('strong', {}, s.supplier), h('span', { class: 'muted num' }, `${s.firstPassRate !== null ? `${s.firstPassRate}%` : '—'} (${s.shipments} lots)`)),
              h('div', { class: 'track' }, fill));
            bindTooltip(row, `${s.supplier}: ${s.riskReason}`);
            const go = () => openSupplierDrawer(s.supplier, `[data-focus-id="${CSS.escape(supKey)}"]`);
            row.addEventListener('click', go);
            row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
            return row;
          })))),

    h('section', { id: 'audit-watchlist', class: `dash-card stack ${staggerCls}`, style: '--stagger: 8;' },
      h('div', { class: 'row between' }, h('h2', {}, 'Audit & Integrity Watchlist'), h('span', { class: 'muted small num' }, `${alerts.length} active signal${alerts.length === 1 ? '' : 's'}`)),
      alerts.length === 0
        ? h('p', { class: 'muted small' }, 'All closed inspection seals are intact with no fast-pass or quantity-mismatch flags.')
        : h('ul', { class: 'list' }, alerts.slice(0, 12).map((a) => h('li', {},
          h('span', { class: `pill ${a.severity === 'critical' ? 'bad' : 'warn'}` }, a.type.replace('_', ' ')),
          h('div', {}, h('strong', {}, `${a.key} · ${a.supplier}`), h('div', { class: 'muted small' }, a.message)),
          button('Inspect', () => openShipmentDrawer(a.key, `[data-focus-id="${CSS.escape(`alert-${a.key}`)}"]`), { class: 'link', 'data-focus-id': `alert-${a.key}` }))))));
}

// Debounced search that updates table container in-place without losing input focus!
let searchTimer = null;
function shipmentsTab(vm) {
  const tableContainer = h('div', { class: 'stack' });
  const resetBtn = button('Reset table filters', () => { ui.search = ''; ui.statusFilter = 'ALL'; ui.page = 1; render(); }, { class: 'link' });
  const syncResetBtn = () => { resetBtn.hidden = !(ui.search || ui.statusFilter !== 'ALL'); };
  const statuses = [['ALL', 'All'], ['BLOCKED', 'Blocked'], ['FAIL', 'Failed'], ['IN_PROGRESS', 'In progress'], ['PASS', 'Passed'], ['TAMPERED', 'Tampered']];

  const sortHeader = (col, label) => {
    const active = ui.sortBy === col;
    const arrow = active ? (ui.sortDir === 'asc' ? ' ↑' : ' ↓') : '';
    return h('th', {}, h('button', {
      type: 'button',
      class: `sort-btn ${active ? 'is-sorted' : ''}`,
      onclick: () => {
        if (ui.sortBy === col) ui.sortDir = ui.sortDir === 'asc' ? 'desc' : 'asc';
        else { ui.sortBy = col; ui.sortDir = 'asc'; }
        ui.page = 1;
        renderTableBody();
      },
    }, `${label}${arrow}`));
  };

  const renderTableBody = () => {
    syncResetBtn();
    const paged = queryShipments(vm.shipments, {
      search: ui.search,
      status: ui.statusFilter,
      sortBy: ui.sortBy,
      sortDir: ui.sortDir,
      page: ui.page,
      pageSize: ui.pageSize,
    });
    ui.page = paged.currentPage;

    if (paged.totalItems === 0) {
      tableContainer.replaceChildren(h('p', { class: 'muted small' }, 'No shipments match the current filters.'));
      return;
    }

    tableContainer.replaceChildren(
      h('div', { class: 'row between small muted' },
        h('span', { class: 'num' }, `Showing ${(paged.currentPage - 1) * paged.pageSize + 1}–${Math.min(paged.currentPage * paged.pageSize, paged.totalItems)} of ${paged.totalItems} shipments`),
        h('span', {}, 'Click any row to open the full inspection drawer')),
      h('div', { class: 'table-wrap' }, h('table', { class: 'dash-table' },
        h('thead', {}, h('tr', {},
          sortHeader('key', 'Ticket'),
          sortHeader('supplier', 'Shipment & Supplier'),
          sortHeader('status', 'Status'),
          sortHeader('progress', 'Sample Progress'),
          sortHeader('defects', 'Defects (C/M/m)'),
          h('th', {}, 'Actions'))),
        h('tbody', {}, paged.items.map((s, idx) => {
          const pct = s.sampleSize > 0 ? Math.min(100, Math.round((s.inspectedPieces / s.sampleSize) * 100)) : 0;
          const rowKey = `ship-${s.key}`;
          const rowSel = `[data-focus-id="${CSS.escape(rowKey)}"]`;
          return h('tr', {
            class: `table-row ${ui.animateEntrance ? 'stagger-in' : ''}`,
            style: `--stagger: ${Math.min(idx, 10)};`,
            tabindex: 0,
            'data-focus-id': rowKey,
            onclick: () => openShipmentDrawer(s.key, rowSel),
            onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openShipmentDrawer(s.key, rowSel); } },
          },
          h('td', {}, h('strong', { class: 'num' }, s.key), s.projectKey && h('div', { class: 'muted small' }, s.projectKey)),
          h('td', {}, h('strong', {}, s.summary), h('div', { class: 'muted small' }, `${s.supplier} · ${n(s.lotSize)} pcs · Round ${s.roundsCount}`)),
          h('td', {}, statusPill(s.status)),
          h('td', { class: 'num small', style: 'min-width: 145px;' },
            h('div', { class: 'row between' }, h('span', {}, `${s.inspectedPieces}/${s.sampleSize}`), h('span', { class: 'muted' }, `${pct}%`)),
            h('div', { class: 'track', style: 'margin: 3px 0;' }, h('div', { class: 'fill', style: `width: ${pct}%; background: ${s.status === 'FAIL' || s.status === 'TAMPERED' ? 'var(--bad)' : s.status === 'PASS' ? 'var(--good)' : 'var(--brand)'};` })),
            h('div', { class: 'muted' }, `${s.selectedCartons} of ${n(s.cartonCount)} cartons`)),
          h('td', { class: 'num small' }, `${s.bySeverity.critical} / ${s.bySeverity.major} / ${s.bySeverity.minor}`,
            h('div', { class: 'row', style: 'gap: 4px; margin-top: 4px;' },
              s.quantityMismatch && h('span', { class: 'pill warn' }, 'Qty diff'),
              s.fastPass && h('span', { class: 'pill warn' }, 'Fast'),
              !s.sealsIntact && h('span', { class: 'pill bad' }, 'Tampered'))),
          h('td', {}, h('div', { class: 'row row-actions', style: 'gap: 4px;' },
            button('Details', (e) => { e.stopPropagation(); openShipmentDrawer(s.key, rowSel); }, { class: 'chip' }),
            button('Jira', (e) => { e.stopPropagation(); router.open(`/browse/${s.key}`); }, { class: 'chip', title: `Open ${s.key} in Jira` }))));
        })))),
      paged.totalPages > 1 && h('div', { class: 'row between pagination no-print' },
        button('Previous', () => { ui.page = Math.max(1, paged.currentPage - 1); renderTableBody(); }, { disabled: paged.currentPage <= 1 }),
        h('span', { class: 'muted small num' }, `Page ${paged.currentPage} of ${paged.totalPages}`),
        button('Next', () => { ui.page = Math.min(paged.totalPages, paged.currentPage + 1); renderTableBody(); }, { disabled: paged.currentPage >= paged.totalPages })));
  };

  renderTableBody();

  return h('section', { class: 'dash-card stack' },
    h('div', { class: 'row between' },
      h('h2', {}, 'Shipment Inspection Queue'),
      resetBtn),
    h('div', { class: 'row no-print' },
      h('input', {
        type: 'search',
        style: 'flex: 1; min-width: 220px;',
        value: ui.search,
        placeholder: 'Search ticket key, summary, supplier, or project…',
        oninput: (e) => {
          ui.search = e.target.value;
          ui.page = 1;
          clearTimeout(searchTimer);
          searchTimer = setTimeout(renderTableBody, 140);
        },
      })),
    h('div', { class: 'row no-print' }, statuses.map(([id, label]) => button(label, () => { ui.statusFilter = id; ui.page = 1; render(); }, {
      class: `chip ${ui.statusFilter === id ? 'primary' : ''}`,
    }))),
    tableContainer);
}

function inspectionsTab(vm) {
  const rows = vm.inspections ?? [];
  const pageSize = 25;
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const currentPage = Math.min(Math.max(1, ui.inspectionsPage), totalPages);
  ui.inspectionsPage = currentPage;
  const start = (currentPage - 1) * pageSize;
  const visibleRows = rows.slice(start, start + pageSize);

  return h('section', { class: 'dash-card stack' },
    h('div', { class: 'row between' },
      h('h2', {}, 'All Inspection Rounds'),
      h('span', { class: 'muted small num' }, rows.length > 0 ? `Showing ${start + 1}–${Math.min(start + pageSize, rows.length)} of ${rows.length} rounds` : '0 rounds recorded')),
    rows.length === 0
      ? h('p', { class: 'muted small' }, 'No inspection rounds match the active filters.')
      : h('div', { class: 'table-wrap' }, h('table', { class: 'dash-table' },
        h('thead', {}, h('tr', {},
          h('th', {}, 'Ticket & Round'), h('th', {}, 'Supplier'), h('th', {}, 'Outcome'),
          h('th', {}, 'Checked'), h('th', {}, 'Defects (C/M/m)'), h('th', {}, 'Date & Seal'))),
        h('tbody', {}, visibleRows.map((r) => {
          const rowId = `insp-${r.key}-${r.roundNo}`;
          const rowSel = `[data-focus-id="${CSS.escape(rowId)}"]`;
          const noteText = r.fixNote && r.fixNote.length > 60 ? `${r.fixNote.slice(0, 59)}…` : r.fixNote;
          return h('tr', {
            class: 'table-row',
            tabindex: 0,
            'data-focus-id': rowId,
            onclick: () => openShipmentDrawer(r.key, rowSel),
            onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openShipmentDrawer(r.key, rowSel); } },
          },
          h('td', {}, h('strong', {}, `${r.key} · Round ${r.roundNo}`), r.fixNote && h('div', { class: 'muted small', title: r.fixNote }, `Fix: ${noteText}`)),
          h('td', {}, r.supplier),
          h('td', {}, statusPill(r.result)),
          h('td', { class: 'num small' }, `${r.inspected} / ${r.sampleSize}`),
          h('td', { class: 'num small' }, `${r.counts.critical} / ${r.counts.major} / ${r.counts.minor}`),
          h('td', { class: 'num small muted' }, r.updatedAt ? new Date(r.updatedAt).toLocaleDateString() : '—', r.sealPreview && h('div', {}, r.sealPreview)));
        })))),
    totalPages > 1 && h('div', { class: 'row between pagination no-print' },
      button('Previous', () => { ui.inspectionsPage = Math.max(1, currentPage - 1); render(); }, { disabled: currentPage <= 1 }),
      h('span', { class: 'muted small num' }, `Page ${currentPage} of ${totalPages}`),
      button('Next', () => { ui.inspectionsPage = Math.min(totalPages, currentPage + 1); render(); }, { disabled: currentPage >= totalPages })));
}

function suppliersTab(vm) {
  const { suppliers } = vm;
  if (!suppliers.length) return h('p', { class: 'muted' }, 'No supplier inspection data in the selected window.');
  const staggerCls = ui.animateEntrance ? 'stagger-in' : '';
  return h('section', { class: 'supplier-grid' }, suppliers.map((s, idx) => {
    const fill = h('div', { class: 'fill', style: `background: ${s.riskLevel === 'HIGH' ? 'var(--bad)' : s.riskLevel === 'MEDIUM' ? 'var(--warnbold)' : 'var(--good)'};` });
    animateBarWidth(fill, s.firstPassRate ?? 0);
    const supId = `sup-${s.supplier}`;
    const supSel = `[data-focus-id="${CSS.escape(supId)}"]`;
    const toneCls = s.riskLevel === 'HIGH' ? 'tone-bad' : s.riskLevel === 'MEDIUM' ? 'tone-warn' : 'tone-good';
    return h('article', {
      class: `dash-card supplier-card ${toneCls} stack ${staggerCls}`,
      style: `--stagger: ${Math.min(idx, 10)};`,
      tabindex: 0,
      'data-focus-id': supId,
      onclick: () => openSupplierDrawer(s.supplier, supSel),
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSupplierDrawer(s.supplier, supSel); } },
    },
    h('div', { class: 'row between' }, h('h3', {}, s.supplier), riskPill(s.riskLevel)),
    h('p', { class: 'muted small' }, s.riskReason),
    h('div', { class: 'stack', style: 'gap: 4px;' },
      h('div', { class: 'row between small' }, h('span', { class: 'muted' }, 'First-Pass Yield'), h('strong', { class: 'num' }, s.firstPassRate !== null ? `${s.firstPassRate}%` : '—')),
      h('div', { class: 'track' }, fill)),
    h('div', { class: 'sup-stats small num' },
      h('div', {}, h('span', { class: 'muted' }, 'Shipments'), h('strong', {}, `${s.shipments} (${s.passed} pass · ${s.failed} fail)`)),
      h('div', {}, h('span', { class: 'muted' }, 'Latest pass rate'), h('strong', {}, s.latestPassRate !== null ? `${s.latestPassRate}%` : '—')),
      h('div', {}, h('span', { class: 'muted' }, 'Defects'), h('strong', {}, `${s.totalDefects} (${s.bySeverity.critical}C / ${s.bySeverity.major}M / ${s.bySeverity.minor}m)`)),
      h('div', {}, h('span', { class: 'muted' }, 'Top defect'), h('strong', {}, s.topDefect))),
    h('div', { class: 'row between no-print' },
      h('span', { class: 'muted small' }, s.blockedCount ? `${s.blockedCount} blocked now` : 'No open blocks'),
      button('View profile →', (e) => { e.stopPropagation(); openSupplierDrawer(s.supplier, supSel); }, { class: 'link' })));
  }));
}

function analyticsTab(vm) {
  const { kpis, topDefects, trend } = vm;
  const maxDefect = Math.max(1, topDefects[0]?.count ?? 1);
  return h('div', { class: 'stack', style: 'gap: 16px;' },
    h('div', { class: 'dash-grid-2' },
      h('section', { class: 'dash-card stack' },
        h('h2', {}, 'Defect Pareto Analysis'),
        topDefects.length === 0
          ? h('p', { class: 'muted small' }, 'No defects logged in the selected filter window.')
          : h('div', { class: 'pareto stack' }, topDefects.map((d) => {
            const fill = h('div', { class: 'fill', style: `background: ${d.bySeverity.critical > 0 ? '#5d1f1a' : d.bySeverity.major > 0 ? 'var(--bad)' : 'var(--warnbold)'};` });
            animateBarWidth(fill, (d.count / maxDefect) * 100);
            const row = h('div', { class: 'pareto-row' },
              h('div', { class: 'row between small' }, h('strong', {}, d.type), h('span', { class: 'muted num' }, `${d.count} (${d.share}%) · ${d.bySeverity.critical}C / ${d.bySeverity.major}M / ${d.bySeverity.minor}m`)),
              h('div', { class: 'track' }, fill),
              h('div', { class: 'muted small' }, `Suppliers: ${d.suppliers.join(', ')}`));
            bindTooltip(row, `Shipments: ${d.shipments.join(', ')}`);
            return row;
          }))),
      h('section', { class: 'dash-card stack' },
        h('h2', {}, 'Quality Trend Over Time'),
        qualityTrendSvg(trend),
        h('div', { class: 'sup-stats small num' },
          h('div', {}, h('span', { class: 'muted' }, 'Critical defects'), h('strong', {}, n(kpis.bySeverity.critical))),
          h('div', {}, h('span', { class: 'muted' }, 'Major defects'), h('strong', {}, n(kpis.bySeverity.major))),
          h('div', {}, h('span', { class: 'muted' }, 'Minor defects'), h('strong', {}, n(kpis.bySeverity.minor)))))));
}

function galleryCardCanvas(item, large = false) {
  const k = photoCacheKey(item);
  const loaded = bitmaps.has(k);
  const status = photoLoads.get(k);
  if (!loaded && !status) fetchPhoto(item);
  if (!loaded) {
    return h('div', { class: `photo ${large ? 'lightbox-photo' : 'gallery-photo'}`, 'data-photo-slot': k, 'data-photo-large': String(large) },
      status === 'error'
        ? h('div', { class: 'photo-status muted small' },
          h('p', {}, 'Photo unavailable'),
          button('Retry', (e) => { e.stopPropagation(); photoLoads.delete(k); fetchPhoto(item); refreshPhotoSlots(item); }, { class: 'link' }))
        : h('div', { class: 'photo-skeleton muted small' }, 'Loading photo…'));
  }
  const canvas = h('canvas', { role: 'img', 'aria-label': `Defect photo for ${item.key}` });
  paint(canvas, bitmaps.get(k));
  const stage = h('div', { class: 'zoom-stage' }, canvas);
  item.defects.forEach((d, i) => {
    const p = h('span', { class: `pin ${d.severity}`, title: `${d.type} (${d.severity}, piece ${d.piece})` }, String(i + 1));
    p.style.left = `${d.x * 100}%`;
    p.style.top = `${d.y * 100}%`;
    stage.append(p);
  });
  if (large) {
    stage.style.transform = `translate(${ui.panX}px, ${ui.panY}px) scale(${ui.zoom})`;
    stage.style.transformOrigin = 'center center';
  }
  const box = h('div', { class: `photo ${large ? `lightbox-photo ${ui.zoom > 1 ? 'zoomable' : ''}` : 'gallery-photo'}`, 'data-photo-slot': k, 'data-photo-large': String(large) }, stage);
  if (large) {
    let dragging = false;
    let sx = 0; let sy = 0;
    const stopDrag = () => {
      if (!dragging) return;
      dragging = false;
      stage.style.transition = '';
    };
    box.addEventListener('pointerdown', (e) => {
      if (ui.zoom <= 1 || (e.button !== 0 && e.pointerType === 'mouse')) return;
      dragging = true; sx = e.clientX - ui.panX; sy = e.clientY - ui.panY;
      stage.style.transition = 'none';
      box.setPointerCapture?.(e.pointerId);
    });
    box.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const maxX = Math.max(0, ((ui.zoom - 1) * box.clientWidth) / 2);
      const maxY = Math.max(0, ((ui.zoom - 1) * box.clientHeight) / 2);
      ui.panX = Math.min(maxX, Math.max(-maxX, e.clientX - sx));
      ui.panY = Math.min(maxY, Math.max(-maxY, e.clientY - sy));
      stage.style.transform = `translate(${ui.panX}px, ${ui.panY}px) scale(${ui.zoom})`;
    });
    box.addEventListener('pointerup', stopDrag);
    box.addEventListener('pointercancel', stopDrag);
  }
  return box;
}

function galleryTab(vm) {
  const filtered = vm.gallery.filter((g) => ui.gallerySeverity === 'ALL' || g.severities[ui.gallerySeverity] > 0);
  const staggerCls = ui.animateEntrance ? 'stagger-in' : '';

  return h('section', { class: 'dash-card stack' },
    h('div', { class: 'row between' },
      h('h2', {}, 'Defect Evidence Gallery'),
      h('span', { class: 'muted small num' }, `${filtered.length} photo${filtered.length === 1 ? '' : 's'}`)),
    h('div', { class: 'row no-print' },
      ['ALL', 'critical', 'major', 'minor'].map((sev) => button(sev === 'ALL' ? 'All severities' : sev[0].toUpperCase() + sev.slice(1), () => { ui.gallerySeverity = sev; render(); }, {
        class: `chip ${ui.gallerySeverity === sev ? 'primary' : ''}`,
      }))),
    filtered.length === 0
      ? h('p', { class: 'muted small' }, 'No defect photos match the selected filters.')
      : h('div', { class: 'gallery-grid' }, filtered.map((item, idx) => {
        const gId = `gal-${photoCacheKey(item)}`;
        const gSel = `[data-focus-id="${CSS.escape(gId)}"]`;
        const gTone = item.roundResult === 'FAIL' ? 'tone-bad' : item.roundResult === 'PASS' ? 'tone-good' : 'tone-warn';
        return h('article', {
          class: `gallery-card ${gTone} stack ${staggerCls}`,
          style: `--stagger: ${Math.min(idx, 10)};`,
          tabindex: 0,
          role: 'button',
          'data-focus-id': gId,
          onclick: () => openLightbox(filtered, idx, gSel),
          onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openLightbox(filtered, idx, gSel); } },
        },
        galleryCardCanvas(item, false),
        h('div', { class: 'stack', style: 'gap: 4px;' },
          h('div', { class: 'row between' }, h('strong', {}, `${item.key} · Round ${item.roundNo}`), statusPill(item.roundResult)),
          h('span', { class: 'muted small' }, item.supplier),
          h('span', { class: 'muted small num' }, `${item.defects.length} defect pin${item.defects.length === 1 ? '' : 's'} (${item.severities.critical}C / ${item.severities.major}M / ${item.severities.minor}m)`)));
      })));
}

function lightboxModal() {
  if (ui.lightboxIndex < 0 || !ui.lightboxList[ui.lightboxIndex]) return null;
  const item = ui.lightboxList[ui.lightboxIndex];
  const count = ui.lightboxList.length;
  const step = (d) => { ui.lightboxIndex = (ui.lightboxIndex + d + count) % count; ui.zoom = 1; ui.panX = 0; ui.panY = 0; render(); app.querySelector('[role="dialog"]')?.focus(); };

  return h('div', { class: 'lightbox-backdrop', onclick: (e) => { if (e.target === e.currentTarget) closeOverlays(); } },
    h('div', { class: 'lightbox-modal stack', role: 'dialog', 'aria-modal': 'true', tabindex: -1, 'aria-label': `Evidence viewer for ${item.key}` },
      h('div', { class: 'row between' },
        h('div', {}, h('h2', {}, `${item.key}: ${item.summary}`), h('p', { class: 'muted small' }, `${item.supplier} · Round ${item.roundNo} · Photo ${ui.lightboxIndex + 1} of ${count}`)),
        h('div', { class: 'row' },
          h('button', { type: 'button', title: 'Zoom out', disabled: ui.zoom <= 1, onclick: () => { ui.zoom = Math.max(1, +(ui.zoom - 0.5).toFixed(1)); if (ui.zoom === 1) { ui.panX = 0; ui.panY = 0; } else { ui.panX *= 0.6; ui.panY *= 0.6; } render(); app.querySelector('[role="dialog"] button[title="Zoom out"], [role="dialog"]')?.focus(); } }, icon('zoomOut', 14)),
          h('span', { class: 'muted small num' }, `${Math.round(ui.zoom * 100)}%`),
          h('button', { type: 'button', title: 'Zoom in', disabled: ui.zoom >= 3, onclick: () => { ui.zoom = Math.min(3, +(ui.zoom + 0.5).toFixed(1)); render(); app.querySelector('[role="dialog"] button[title="Zoom in"], [role="dialog"]')?.focus(); } }, icon('zoomIn', 14)),
          count > 1 && h('button', { type: 'button', title: 'Previous photo', onclick: () => step(-1) }, icon('chevronLeft', 14)),
          count > 1 && h('button', { type: 'button', title: 'Next photo', onclick: () => step(1) }, icon('chevronRight', 14)),
          button(`Open ${item.key}`, () => router.open(`/browse/${item.key}`)),
          button('Close', closeOverlays, { class: 'primary' }))),
      galleryCardCanvas(item, true),
      ui.zoom > 1 && h('p', { class: 'muted small' }, 'Drag the zoomed photo to pan. Defect pins stay locked to their original coordinates.'),
      count > 1 && h('div', { class: 'thumb-strip row' }, ui.lightboxList.map((t, i) => button(`${t.key} R${t.roundNo}`, () => { ui.lightboxIndex = i; ui.zoom = 1; ui.panX = 0; ui.panY = 0; render(); }, { class: `chip ${i === ui.lightboxIndex ? 'primary' : ''}` }))),
      item.defects.length > 0 && h('ol', { class: 'list' }, item.defects.map((d, i) => h('li', {},
        h('span', { class: `pin ${d.severity}` }, String(i + 1)),
        h('div', {}, h('strong', {}, d.type), h('div', { class: 'muted small' }, `${d.severity}, piece ${d.piece}`)))))));
}

function shipmentDetailDrawer() {
  if (!ui.selectedShipmentKey || !ui.data) return null;
  const s = ui.data.shipments.find((x) => x.key === ui.selectedShipmentKey);
  if (!s) return null;
  const photos = (ui.data.gallery ?? []).filter((g) => g.key === s.key);

  return h('div', { class: 'drawer-backdrop', onclick: (e) => { if (e.target === e.currentTarget) closeOverlays(); } },
    h('aside', { class: 'drawer-panel stack', role: 'dialog', 'aria-modal': 'true', tabindex: -1, 'aria-label': `Shipment ${s.key} details` },
      h('div', { class: 'row between drawer-head' },
        h('div', {},
          h('div', { class: 'row', style: 'gap: 8px;' }, h('h2', {}, s.key), statusPill(s.status)),
          h('p', { class: 'muted small' }, s.summary)),
        h('div', { class: 'row' },
          button('Print Report', () => { ui.reportShipmentKey = s.key; ui.selectedShipmentKey = null; switchTab('reports'); }, { class: 'chip' }),
          h('button', { type: 'button', class: 'primary', onclick: () => router.open(`/browse/${s.key}`) }, icon('external', 14), 'Open in Jira'),
          button('Close', closeOverlays))),
      s.whyBlocked && h('p', { class: 'notice small' }, s.whyBlocked),
      s.quantityMismatch && h('p', { class: 'notice small' },
        `Shipment summary listed ${n(s.quantityMismatch.detectedQuantity)} pieces. Confirmed order quantity: ${n(s.quantityMismatch.enteredQuantity)} pieces (confirmed by ${s.quantityMismatch.confirmedBy} on ${new Date(s.quantityMismatch.confirmedAt).toLocaleString()}).`),
      h('div', { class: 'sup-stats small num' },
        h('div', {}, h('span', { class: 'muted' }, 'Supplier'), h('strong', {}, s.supplier)),
        h('div', {}, h('span', { class: 'muted' }, 'Order & Cartons'), h('strong', {}, `${n(s.lotSize)} pcs · ${s.selectedCartons} of ${n(s.cartonCount)} cartons selected`)),
        h('div', {}, h('span', { class: 'muted' }, 'AQL Standard'), h('strong', {}, `Level ${s.level} · Major ${s.majorAql} (Ac ${s.limits.major.accept}) · Minor ${s.minorAql} (Ac ${s.limits.minor.accept})`)),
        h('div', {}, h('span', { class: 'muted' }, 'Sample Progress'), h('strong', {}, `${s.inspectedPieces} / ${s.sampleSize} pieces checked`)),
        h('div', {}, h('span', { class: 'muted' }, 'Seals Integrity'), h('strong', {}, s.sealsIntact ? `Intact (${s.sealPreview ?? 'open'})` : 'Tampered — admin review required'))),
      s.fixTicket && h('div', { class: 'row' }, h('span', { class: 'muted small' }, 'Corrective action ticket:'), button(`${s.fixTicket} ↗`, () => router.open(`/browse/${s.fixTicket}`), { class: 'chip' })),
      h('div', { class: 'stack' },
        h('h3', {}, `Inspection Timeline (${s.rounds.length} round${s.rounds.length === 1 ? '' : 's'})`),
        h('ol', { class: 'list' }, s.rounds.map((r) => h('li', {},
          statusPill(r.result),
          h('div', {},
            h('strong', {}, `Round ${r.no}: ${r.inspected}/${r.sampleSize} pieces · ${r.counts.critical}C / ${r.counts.major}M / ${r.counts.minor}m`),
            r.fixNote && h('div', { class: 'muted small' }, `Fix note: ${r.fixNote}`),
            r.fast && h('div', { class: 'muted small' }, `Fast pass (${r.fast.seconds}s): ${r.fast.note}`),
            h('div', { class: 'muted small num' }, `${r.startedAt ? new Date(r.startedAt).toLocaleString() : ''}${r.seal ? ` · Seal ${r.seal.slice(0, 12)}` : ''}`)))))),
      photos.length > 0 && h('div', { class: 'stack' },
        h('h3', {}, `Photo Evidence (${photos.length})`),
        h('div', { class: 'row' }, photos.map((p, idx) => button(`Round ${p.roundNo} (${p.defects.length} pins)`, () => {
          ui.selectedShipmentKey = null;
          openLightbox(photos, idx, ui.returnFocusSelector);
        }, { class: 'chip' }))))));
}

function supplierProfileDrawer(vm) {
  if (!ui.selectedSupplierName) return null;
  const sup = vm.suppliers.find((s) => s.supplier === ui.selectedSupplierName);
  if (!sup) return null;
  return h('div', { class: 'drawer-backdrop', onclick: (e) => { if (e.target === e.currentTarget) closeOverlays(); } },
    h('aside', { class: 'drawer-panel stack', role: 'dialog', 'aria-modal': 'true', tabindex: -1, 'aria-label': `Supplier profile for ${sup.supplier}` },
      h('div', { class: 'row between drawer-head' },
        h('div', {}, h('div', { class: 'row', style: 'gap: 8px;' }, h('h2', {}, sup.supplier), riskPill(sup.riskLevel)), h('p', { class: 'muted small' }, sup.riskReason)),
        button('Close', closeOverlays)),
      h('div', { class: 'sup-stats small num' },
        h('div', {}, h('span', { class: 'muted' }, 'Inspected shipments'), h('strong', {}, `${sup.shipments} (${sup.passed} pass, ${sup.failed} fail, ${sup.inProgress} open)`)),
        h('div', {}, h('span', { class: 'muted' }, 'First-pass yield'), h('strong', {}, sup.firstPassRate !== null ? `${sup.firstPassRate}%` : '—')),
        h('div', {}, h('span', { class: 'muted' }, 'Latest pass rate'), h('strong', {}, sup.latestPassRate !== null ? `${sup.latestPassRate}%` : '—')),
        h('div', {}, h('span', { class: 'muted' }, 'Total defects'), h('strong', {}, `${sup.totalDefects} (${sup.bySeverity.critical}C / ${sup.bySeverity.major}M / ${sup.bySeverity.minor}m)`))),
      h('div', { class: 'stack' }, h('h3', {}, 'Historical Quality Trend'), qualityTrendSvg(sup.trend)),
      sup.defectBreakdown.length > 0 && h('div', { class: 'stack' },
        h('h3', {}, 'Defect Breakdown'),
        h('ul', { class: 'list' }, sup.defectBreakdown.map((d) => h('li', {}, h('div', {}, d.label), h('strong', { class: 'num' }, String(d.count)))))),
      h('div', { class: 'row' },
        button('Filter shipments by this supplier →', () => {
          ui.selectedSupplierName = null;
          ui.supplierFilter = sup.supplier;
          switchTab('shipments', { statusFilter: 'ALL', page: 1 });
        }, { class: 'primary' }))));
}

function reportsTab(vm) {
  const { shipments, suppliers } = vm;
  const exportShipments = () => {
    downloadCsv(
      `qc-shipments-${new Date().toISOString().slice(0, 10)}.csv`,
      ['Ticket', 'Project', 'Summary', 'Supplier', 'Status', 'Order Qty', 'Cartons Selected', 'Total Cartons', 'Sample Size', 'Inspected', 'Rounds', 'Critical', 'Major', 'Minor', 'Fix Ticket', 'Seal Intact', 'Qty Mismatch'],
      shipments.map((s) => [
        s.key, s.projectKey ?? '', s.summary, s.supplier, s.status, s.lotSize, s.selectedCartons, s.cartonCount, s.sampleSize,
        s.inspectedPieces, s.roundsCount, s.bySeverity.critical, s.bySeverity.major, s.bySeverity.minor,
        s.fixTicket ?? '', s.sealsIntact ? 'Yes' : 'No',
        s.quantityMismatch ? `${s.quantityMismatch.detectedQuantity} -> ${s.quantityMismatch.enteredQuantity}` : '',
      ]),
    );
  };
  const exportSuppliers = () => {
    downloadCsv(
      `qc-suppliers-${new Date().toISOString().slice(0, 10)}.csv`,
      ['Supplier', 'Risk', 'Risk Explanation', 'Shipments', 'Passed', 'Failed', 'Blocked Now', 'First-Pass Yield %', 'Latest Pass Rate %', 'Total Defects', 'Top Defect', 'Qty Mismatches', 'Fast Passes'],
      suppliers.map((s) => [
        s.supplier, s.riskLevel, s.riskReason, s.shipments, s.passed, s.failed, s.blockedCount,
        s.firstPassRate ?? '', s.latestPassRate ?? '', s.totalDefects, s.topDefect, s.quantityMismatches, s.fastPasses,
      ]),
    );
  };

  const selected = shipments.find((s) => s.key === ui.reportShipmentKey) ?? shipments[0] ?? null;
  if (selected) ui.reportShipmentKey = selected.key;

  return h('div', { class: 'stack', style: 'gap: 16px;' },
    h('section', { class: 'dash-card stack no-print' },
      h('h2', {}, 'Data Exports & Printable Inspection Report'),
      h('p', { class: 'muted small' }, 'Export spreadsheet-safe CSV tables or print an individual shipment inspection report below.'),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'primary', onclick: exportShipments }, icon('download', 14), 'Export Shipments CSV'),
        h('button', { type: 'button', onclick: exportSuppliers }, icon('download', 14), 'Export Suppliers CSV'),
        selected && h('button', { type: 'button', onclick: () => window.print() }, icon('print', 14), `Print ${selected.key} Report`)),
      shipments.length > 0 && h('label', { style: 'max-width: 420px;' }, 'Select shipment for printable inspection report',
        h('select', { onchange: (e) => { ui.reportShipmentKey = e.target.value; render(); } },
          shipments.map((s) => h('option', { value: s.key, selected: s.key === ui.reportShipmentKey }, `${s.key} — ${s.summary} (${s.status})`))))),
    selected && individualReportCard(selected));
}

function individualReportCard(s) {
  const latest = s.rounds.at(-1);
  return h('article', { class: 'dash-card report-sheet stack' },
    h('div', { class: 'row between', style: 'border-bottom: 2px solid var(--line); padding-bottom: 12px;' },
      h('div', {},
        h('span', { class: 'muted small' }, 'FINAL INSPECTION FOR JIRA · INDIVIDUAL SHIPMENT REPORT'),
        h('h2', {}, `${s.key}: ${s.summary}`)),
      statusPill(s.status)),
    h('div', { class: 'report-grid small num' },
      h('div', {}, h('span', { class: 'muted' }, 'Supplier'), h('strong', {}, s.supplier)),
      h('div', {}, h('span', { class: 'muted' }, 'Order Quantity'), h('strong', {}, `${n(s.lotSize)} pieces`)),
      h('div', {}, h('span', { class: 'muted' }, 'Cartons Drawn'), h('strong', {}, `${s.selectedCartons} of ${n(s.cartonCount)} cartons`)),
      h('div', {}, h('span', { class: 'muted' }, 'ISO 2859-1 Standard'), h('strong', {}, `Level ${s.level} · Sample ${s.sampleSize}`)),
      h('div', {}, h('span', { class: 'muted' }, 'AQL Acceptance Limits'), h('strong', {}, `Critical 0 · Major ${s.limits.major.accept} (AQL ${s.majorAql}) · Minor ${s.limits.minor.accept} (AQL ${s.minorAql})`)),
      h('div', {}, h('span', { class: 'muted' }, 'Record Seal'), h('strong', {}, s.sealsIntact ? (s.sealPreview ?? 'Open inspection') : 'Tampered — review required'))),
    s.quantityMismatch && h('p', { class: 'notice small' },
      `Audit Note — Shipment summary listed ${n(s.quantityMismatch.detectedQuantity)} pieces. Confirmed order quantity: ${n(s.quantityMismatch.enteredQuantity)} pieces (confirmed by ${s.quantityMismatch.confirmedBy} on ${new Date(s.quantityMismatch.confirmedAt).toLocaleString()}).`),
    s.fixTicket && h('p', { class: 'small' }, h('strong', {}, 'Corrective Action Ticket: '), s.fixTicket),
    h('div', { class: 'stack' },
      h('h3', {}, 'Inspection History'),
      h('table', { class: 'dash-table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Round'), h('th', {}, 'Result'), h('th', {}, 'Sample Checked'), h('th', {}, 'Counts (C/M/m)'), h('th', {}, 'Fix Note / Audit'))),
        h('tbody', {}, s.rounds.map((r) => h('tr', {},
          h('td', { class: 'num' }, `Round ${r.no}`),
          h('td', {}, r.result),
          h('td', { class: 'num' }, `${r.inspected} / ${r.sampleSize}`),
          h('td', { class: 'num' }, `${r.counts.critical} / ${r.counts.major} / ${r.counts.minor}`),
          h('td', { class: 'small' }, [r.fixNote && `Fix: ${r.fixNote}`, r.fast && `Fast pass (${r.fast.seconds}s): ${r.fast.note}`, r.removedCount > 0 && `${r.removedCount} removed`].filter(Boolean).join(' · ') || '—')))))),
    latest?.defects?.length > 0 && h('div', { class: 'stack' },
      h('h3', {}, `Recorded Defects — Round ${latest.no} (${latest.defects.length})`),
      h('table', { class: 'dash-table' },
        h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Defect'), h('th', {}, 'Severity'), h('th', {}, 'Piece'), h('th', {}, 'Carton'))),
        h('tbody', {}, latest.defects.map((d, i) => h('tr', {},
          h('td', { class: 'num' }, String(i + 1)),
          h('td', {}, d.type),
          h('td', {}, d.severity),
          h('td', { class: 'num' }, String(d.piece)),
          h('td', { class: 'num' }, d.carton ?? '—')))))),
    h('p', { class: 'muted small' }, `Generated ${new Date().toLocaleString()} from Jira Forge storage. Note: record seals verify tamper detection within Forge storage and are not a legal third-party certificate.`));
}

const MCP_TOOLS = [
  { key: 'get-shipment-inspection', desc: 'Fetch full ISO 2859-1 inspection rounds, AQL limits, defect counts, and seal integrity for a shipment.' },
  { key: 'list-blocked-shipments', desc: 'List shipments currently blocked at the Jira release gate with exact failure or open-round reasons.' },
  { key: 'find-defect-patterns', desc: 'Identify recurring defect types, severity mix, and affected suppliers across inspected lots.' },
  { key: 'get-supplier-quality-report', desc: 'Compare supplier first-pass yields, risk tiers, defect volumes, and audit signals.' },
  { key: 'get-shipment-readiness', desc: 'Evaluate whether a shipment satisfies release-gate criteria and list any remaining blockers.' },
];

function examplePrompts() {
  const sampleKey = ui.data?.shipments?.find((s) => !s.canShip)?.key ?? ui.data?.shipments?.[0]?.key ?? 'SHIP-1';
  return [
    'Which shipments are blocked and why?',
    `Is ${sampleKey} eligible for release?`,
    'Compare supplier first-pass yields.',
    'Which defects occur most frequently?',
    'Which shipments require corrective action?',
  ];
}

const FORGE_MCP_DOCS_URL = 'https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/';

function copyPromptText(text, btn) {
  const markCopied = () => {
    btn.textContent = 'Copied';
    btn.classList.add('copied');
    clearTimeout(btn._copyTimer);
    btn._copyTimer = setTimeout(() => {
      btn.textContent = 'Copy prompt';
      btn.classList.remove('copied');
    }, 1800);
  };
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(markCopied).catch(() => fallbackCopy(text, markCopied));
  } else {
    fallbackCopy(text, markCopied);
  }
}

function fallbackCopy(text, onDone) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    onDone();
  } catch { /* ignore */ }
}

function graphTab(vm) {
  return renderImpactExplorer({
    graph: ui.graphData,
    loading: ui.graphLoading,
    error: ui.graphError,
    shipments: vm.shipments,
    focusKey: ui.graphFocusKey,
    onFocusChange: (key) => loadImpactGraph(key || null),
    onOpenJira: (k) => router.open(`/browse/${k}`),
    onRefresh: () => loadImpactGraph(),
  });
}

function integrationsTab() {
  const staggerCls = ui.animateEntrance ? 'stagger-in' : '';

  return h('div', { class: 'stack', style: 'gap: 16px;' },
    h('div', { class: 'int-grid' },
      h('section', { class: `dash-card int-card stack ${staggerCls}`, style: '--stagger: 0;' },
        h('div', { class: 'row between int-head' },
          h('div', { class: 'stack', style: 'gap: 2px;' },
            h('h2', {}, 'Final Inspection Analyst'),
            h('span', { class: 'muted small' }, 'Rovo Agent · 5 read-only quality actions')),
          h('span', { class: 'pill good' }, h('span', { class: 'pill-dot' }), 'Read-only')),
        h('p', { class: 'muted small' }, 'Ask natural-language questions about shipment readiness, AQL failures, supplier risk, and recurring defects directly inside Atlassian Rovo.'),
        h('div', { class: 'int-guarantee small' },
          icon('shield', 14),
          h('span', {}, h('strong', {}, 'Safety guarantee: '), 'Never approves or releases goods. All actions are strictly read-only and enforce the signed-in user’s Jira permissions.')),
        h('ul', { class: 'int-tool-list' }, MCP_TOOLS.map((t) => h('li', { class: 'int-tool-row' },
          h('code', { class: 'int-tool-key' }, t.key),
          h('span', { class: 'muted small' }, t.desc))))),

      h('section', { class: `dash-card int-card stack ${staggerCls}`, style: '--stagger: 1;' },
        h('div', { class: 'row between int-head' },
          h('div', { class: 'stack', style: 'gap: 2px;' },
            h('h2', {}, 'Atlassian MCP (rovo:mcp)'),
            h('span', { class: 'muted small' }, 'Model Context Protocol · 5 read-only tools')),
          h('span', { class: 'pill' }, 'rovo:mcp')),
        h('p', { class: 'muted small' }, 'Exposes the same 5 read-only inspection tools to external MCP-compatible AI clients through Atlassian’s managed MCP gateway.'),
        h('ul', { class: 'int-tool-list' }, MCP_TOOLS.map((t) => h('li', { class: 'int-tool-row' },
          h('code', { class: 'int-tool-key' }, t.key),
          h('span', { class: 'muted small' }, t.desc)))),
        h('div', { class: 'int-setup stack' },
          h('h3', {}, 'Admin Setup & Access Model'),
          h('p', { class: 'muted small' }, 'Organization admins enable external MCP tool access per installation in Atlassian Administration. Every tool execution runs as the signed-in user, honoring Jira project and issue permissions.'),
          h('a', {
            class: 'int-doc-link small',
            href: FORGE_MCP_DOCS_URL,
            target: '_blank',
            rel: 'noopener noreferrer',
          }, icon('external', 13), 'Atlassian Forge rovo:mcp documentation')))),

    h('div', { class: 'int-grid' },
      h('section', { class: `dash-card int-card stack ${staggerCls}`, style: '--stagger: 2;' },
        h('div', { class: 'row between' },
          h('h2', {}, 'Example Prompts'),
          h('span', { class: 'muted small' }, '1-click copy for Rovo or MCP clients')),
        h('ul', { class: 'int-prompt-list' }, examplePrompts().map((prompt) => {
          const copyBtn = h('button', {
            type: 'button',
            class: 'chip int-copy-btn',
            onclick: (e) => copyPromptText(prompt, e.currentTarget),
          }, 'Copy prompt');
          return h('li', { class: 'int-prompt-row' },
            h('span', { class: 'int-prompt-text' }, `“${prompt}”`),
            copyBtn);
        }))),

      h('section', { class: `dash-card int-card stack ${staggerCls}`, style: '--stagger: 3;' },
        h('div', { class: 'row between int-head' },
          h('div', { class: 'stack', style: 'gap: 2px;' },
            h('h2', {}, 'Teamwork Graph · Shipment Impact Explorer'),
            h('span', { class: 'muted small' }, 'Cross-entity relationship mapping')),
          h('span', { class: 'pill' }, 'Graph API')),
        h('p', { class: 'muted small' }, 'Traces how suppliers, Jira projects, inspected shipments, corrective fix tickets, and assignees connect so quality leads can spot blast radius and unblock stalled lots.'),
        h('div', { class: 'row int-scopes' },
          h('code', { class: 'int-tool-key' }, 'read:graph:issue:jira'),
          h('code', { class: 'int-tool-key' }, 'read:graph:user:atlassian')),
        h('p', { class: 'muted small' }, 'Queries run as the signed-in user and fall back transparently to authorized Jira data if Teamwork Graph scopes are not yet enabled on the site.'),
        h('div', { class: 'row', style: 'margin-top: auto;' },
          button('Open Impact Graph →', () => switchTab('graph'), { class: 'primary' })))));
}

function skeletonView() {
  return h('div', { class: 'stack', 'aria-busy': 'true', 'aria-label': 'Loading Quality Control Dashboard' },
    h('div', { class: 'kpi-grid-8' }, Array.from({ length: 8 }, () => h('div', { class: 'skeleton-card' }, h('div', { class: 'skeleton-line sm' }), h('div', { class: 'skeleton-line lg' }), h('div', { class: 'skeleton-line md' })))),
    h('div', { class: 'dash-grid-2' }, h('div', { class: 'skeleton-block' }), h('div', { class: 'skeleton-block' })));
}

function emptyState() {
  return h('section', { class: 'dash-card empty' },
    h('h2', {}, 'No inspected shipments yet'),
    h('p', { class: 'muted' }, 'Start an inspection inside any Jira shipment ticket, or seed example shipments from Jira Settings → Apps → Final Inspection.'),
    button('Refresh', () => loadDashboard(), { class: 'primary' }));
}

function render() {
  clearTimeout(searchTimer);
  cancelAllAnimations();
  if (!ui.data) {
    app.replaceChildren(...[
      headerView(),
      ui.busy && skeletonView(),
      ui.error && h('p', { class: 'notice', role: 'alert' }, ui.error),
      !ui.busy && h('div', {}, button('Try again', () => loadDashboard(), { class: 'primary' })),
    ].filter(Boolean));
    return;
  }

  const vm = computeViewModel();
  const hasAnyData = (ui.data.shipments?.length ?? 0) > 0;
  const content = !hasAnyData
    ? emptyState()
    : h('div', { class: `tab-panel ${ui.tabChanged ? 'tab-enter' : ''}` },
      ui.tab === 'overview' ? overviewTab(vm)
        : ui.tab === 'shipments' ? shipmentsTab(vm)
          : ui.tab === 'inspections' ? inspectionsTab(vm)
            : ui.tab === 'suppliers' ? suppliersTab(vm)
              : ui.tab === 'analytics' ? analyticsTab(vm)
                : ui.tab === 'gallery' ? galleryTab(vm)
                  : ui.tab === 'graph' ? graphTab(vm)
                    : ui.tab === 'integrations' ? integrationsTab()
                      : reportsTab(vm));

  app.replaceChildren(...[
    headerView(),
    ui.busy && h('div', { class: 'busy-bar' }),
    ui.error && h('p', { class: 'notice', role: 'alert' }, ui.error),
    ui.data.partial && h('p', { class: 'notice small' }, ui.data.partial),
    hasAnyData && globalFilterBar(),
    hasAnyData && tabsView(vm),
    content,
    shipmentDetailDrawer(),
    supplierProfileDrawer(vm),
    lightboxModal(),
  ].filter(Boolean));

  ui.animateEntrance = false;
  ui.tabChanged = false;
  ui.changedKpis.clear();
}

// Delegated cursor spotlight & click glint feedback on interactive cards and bars.
app.addEventListener('pointermove', (e) => {
  const card = e.target?.closest?.('.kpi-card.kpi-btn, .supplier-card, .gallery-card');
  if (!card) return;
  const r = card.getBoundingClientRect();
  card.style.setProperty('--mx', `${(e.clientX - r.left).toFixed(1)}px`);
  card.style.setProperty('--my', `${(e.clientY - r.top).toFixed(1)}px`);
}, { passive: true });
app.addEventListener('pointerdown', (e) => {
  const el = e.target?.closest?.('.kpi-card.kpi-btn, .supplier-card, .gallery-card, .pareto-row');
  if (!el || reducedMotion()) return;
  el.classList.remove('glint-click');
  void el.offsetWidth;
  el.classList.add('glint-click');
  setTimeout(() => el.classList.remove('glint-click'), 480);
});

(async () => {
  mountAmbientCanvas();
  try { await view.theme.enable(); } catch { /* fallback tokens apply */ }
  await loadDashboard();
})();
