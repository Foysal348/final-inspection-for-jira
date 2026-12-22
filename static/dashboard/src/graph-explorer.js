// Interactive SVG Shipment Impact Explorer UI component.
// Renders Suppliers -> Projects -> Shipments -> Corrective Fix Tickets & Assignees
// with dark/light-mode support, animated dashed flow edges, hover tooltips,
// click-to-focus / click-to-open-Jira, and an accessible node list below the SVG.

import { h } from '../../shared/dom.js';
import { icon } from '../../shared/icons.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'fi-impact-explorer-styles';

const SOURCE_META = {
  'teamwork-graph': { label: 'Teamwork Graph API', cls: 'good' },
  'teamwork-graph-partial': { label: 'Teamwork Graph (Partial)', cls: 'warn' },
  'jira-authorized-fallback': { label: 'Jira Authorized Fallback', cls: 'warn' },
  'permission-denied': { label: 'Graph Permission Denied', cls: 'bad' },
  'api-error': { label: 'Graph API Error', cls: 'bad' },
  empty: { label: 'Empty', cls: '' },
  'local-preview': { label: 'Local Preview Fixture', cls: '' },
  'local-preview-fixture': { label: 'Local Preview Fixture', cls: '' },
  fixture: { label: 'Local Preview Fixture', cls: '' },
};

const EDGE_COLORS = {
  REQUIRES_FIX: '#06b6d4',
  ASSIGNED_TO: '#8b5cf6',
  IN_PROJECT: '#3b82f6',
  SUPPLIED_BY: '#64748b',
};

const EDGE_LABELS = {
  REQUIRES_FIX: 'Requires fix',
  ASSIGNED_TO: 'Assigned to',
  IN_PROJECT: 'In project',
  SUPPLIED_BY: 'Supplied by',
};

function ensureStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .fi-graph-shell { display: grid; gap: 14px; }
    .fi-graph-canvas-wrap {
      position: relative; overflow-x: auto; border-radius: 10px;
      border: 1px solid var(--line); background: var(--sunken);
      padding: 8px;
    }
    .fi-graph-svg { display: block; width: 100%; min-width: 760px; height: auto; }
    .fi-graph-col-title {
      font-size: 11px; font-weight: 700; letter-spacing: 0.06em;
      text-transform: uppercase; fill: var(--muted);
    }
    .fi-graph-edge {
      fill: none; stroke-width: 1.8; stroke-dasharray: 6 4;
      opacity: 0.72; transition: opacity 160ms ease, stroke-width 160ms ease;
      animation: fiGraphFlow 18s linear infinite;
    }
    .fi-graph-edge.is-dimmed { opacity: 0.16; }
    .fi-graph-edge.is-focus { stroke-width: 2.5; opacity: 0.96; }
    .fi-graph-node { cursor: pointer; transition: opacity 160ms ease, transform 140ms ease; }
    .fi-graph-node.is-dimmed { opacity: 0.3; }
    .fi-graph-node:focus-visible rect { stroke-width: 3; }
    .fi-graph-node-box {
      fill: var(--surface); stroke-width: 1.6;
      transition: filter 160ms ease, stroke-width 160ms ease;
    }
    .fi-graph-node:hover .fi-graph-node-box { stroke-width: 2.4; filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.16)); }
    .fi-graph-node-title { font-size: 12px; font-weight: 600; fill: var(--text); }
    .fi-graph-node-sub { font-size: 10.5px; fill: var(--muted); }
    .fi-graph-stats {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px;
    }
    .fi-graph-stat {
      padding: 8px 10px; border-radius: 7px; border: 1px solid var(--line);
      background: var(--sunken); display: grid; gap: 2px;
    }
    .fi-graph-tooltip {
      position: fixed; z-index: 9999; pointer-events: none;
      max-width: 300px; padding: 7px 10px; border-radius: 6px;
      background: var(--surface); color: var(--text);
      border: 1px solid var(--line); box-shadow: var(--shadow);
      font-size: 12px; line-height: 16px; opacity: 0;
      transform: translate(-50%, calc(-100% - 10px));
      transition: opacity 120ms ease;
    }
    .fi-graph-tooltip.is-visible { opacity: 1; }
    .fi-graph-groups {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px;
    }
    .fi-graph-group {
      padding: 10px 12px; border-radius: 8px; border: 1px solid var(--line);
      background: var(--sunken); display: grid; gap: 8px; align-content: start;
    }
    .fi-graph-list { list-style: none; display: grid; gap: 6px; }
    .fi-graph-list-item {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 6px 8px; border-radius: 6px; border: 1px solid var(--line);
      background: var(--surface);
    }
    .fi-graph-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
    @keyframes fiGraphFlow {
      from { stroke-dashoffset: 200; }
      to { stroke-dashoffset: 0; }
    }
    @media (prefers-reduced-motion: reduce) {
      .fi-graph-edge { animation: none; }
    }
  `;
  document.head.appendChild(style);
}

let sharedTooltip = null;
function getTooltip() {
  if (typeof document === 'undefined') return null;
  if (!sharedTooltip || !document.body.contains(sharedTooltip)) {
    sharedTooltip = document.createElement('div');
    sharedTooltip.className = 'fi-graph-tooltip';
    sharedTooltip.setAttribute('role', 'tooltip');
    document.body.appendChild(sharedTooltip);
  }
  return sharedTooltip;
}

function showGraphTooltip(text, x, y) {
  const tip = getTooltip();
  if (!tip) return;
  tip.textContent = text;
  const cx = Math.min(Math.max(140, x), Math.max(140, window.innerWidth - 140));
  const below = y < 70;
  tip.style.left = `${cx}px`;
  tip.style.top = `${below ? y + 18 : y}px`;
  tip.style.transform = below ? 'translate(-50%, 0%)' : 'translate(-50%, -115%)';
  tip.classList.add('is-visible');
}

function hideGraphTooltip() {
  if (sharedTooltip) sharedTooltip.classList.remove('is-visible');
}

function nodeAccent(node) {
  if (node.type === 'shipment') {
    if (node.status === 'FAIL' || node.status === 'TAMPERED') return '#e11d48';
    if (node.status === 'IN_PROGRESS') return '#f59e0b';
    return '#10b981';
  }
  if (node.type === 'fix') return '#06b6d4';
  if (node.type === 'assignee') return '#8b5cf6';
  if (node.type === 'project') return '#3b82f6';
  return '#64748b';
}

function truncate(text, max = 22) {
  const str = String(text ?? '');
  return str.length > max ? `${str.slice(0, max - 1)}…` : str;
}

function nodeSubtitle(node) {
  if (node.type === 'shipment') {
    const defects = Number(node.defectsCount ?? 0);
    return `${node.status} · ${defects} defect${defects === 1 ? '' : 's'}`;
  }
  if (node.type === 'fix') return node.status ? `Fix · ${node.status}` : 'Corrective fix';
  if (node.type === 'assignee') return `${node.itemCount ?? 1} linked item${node.itemCount === 1 ? '' : 's'}`;
  if (node.type === 'project') return `${node.shipmentCount ?? 0} shipment${node.shipmentCount === 1 ? '' : 's'}`;
  return `${node.shipmentCount ?? 0} lot${node.shipmentCount === 1 ? '' : 's'}${node.blockedCount ? ` · ${node.blockedCount} blocked` : ''}`;
}

function nodeTooltipText(node) {
  if (node.type === 'shipment') {
    const parts = [
      `${node.key}: ${node.summary || node.key}`,
      `Status: ${node.status}${node.jiraStatus ? ` (Jira: ${node.jiraStatus})` : ''}`,
      `Supplier: ${node.supplier}`,
      `Defects: ${node.defectsCount ?? 0}`,
      node.focused ? 'Click to open in Jira' : 'Click to focus subgraph',
    ];
    return parts.join(' · ');
  }
  if (node.type === 'fix') {
    return `${node.key}: ${node.summary || 'Corrective fix ticket'} · Click to open in Jira`;
  }
  if (node.type === 'assignee') {
    return `Assignee: ${node.label} (${node.itemCount ?? 1} linked)`;
  }
  if (node.type === 'project') {
    return `Project ${node.label}: ${node.shipmentCount ?? 0} shipments (${node.blockedCount ?? 0} blocked)`;
  }
  return `Supplier ${node.label}: ${node.shipmentCount ?? 0} shipments (${node.blockedCount ?? 0} blocked)`;
}

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== null && v !== undefined) el.setAttribute(k, String(v));
  }
  return el;
}

function buildLayeredSvg({ graph, focusKey, onFocusChange, onOpenJira }) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];

  const columns = [
    { title: 'Suppliers', items: nodes.filter((n) => n.type === 'supplier') },
    { title: 'Projects', items: nodes.filter((n) => n.type === 'project') },
    { title: 'Shipments', items: nodes.filter((n) => n.type === 'shipment') },
    { title: 'Fixes & Assignees', items: nodes.filter((n) => n.type === 'fix' || n.type === 'assignee') },
  ];

  const colW = 196;
  const colGap = 52;
  const padX = 20;
  const padRight = 44;
  const headerH = 38;
  const nodeH = 50;
  const rowGap = 14;
  const maxRows = Math.max(1, ...columns.map((c) => c.items.length));
  const width = padX + padRight + columns.length * colW + (columns.length - 1) * colGap;
  const height = Math.max(220, headerH + maxRows * (nodeH + rowGap) + 20);

  const svg = svgEl('svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'fi-graph-svg',
    role: 'group',
    'aria-label': `Shipment impact relationship graph with ${nodes.length} nodes and ${edges.length} edges`,
  });

  const positions = new Map();
  columns.forEach((col, colIdx) => {
    const x = padX + colIdx * (colW + colGap);
    const title = svgEl('text', { x: x + 4, y: 22, class: 'fi-graph-col-title' });
    title.textContent = `${col.title} (${col.items.length})`;
    svg.appendChild(title);

    const colHeight = col.items.length * nodeH + Math.max(0, col.items.length - 1) * rowGap;
    const availH = height - headerH - 16;
    const startY = headerH + Math.max(0, (availH - colHeight) / 2);

    col.items.forEach((node, rowIdx) => {
      const y = startY + rowIdx * (nodeH + rowGap);
      positions.set(node.id, { x, y, w: colW, h: nodeH, col: colIdx });
    });
  });

  const hasFocus = Boolean(focusKey && nodes.some((n) => n.focused));

  // Render edges first (behind nodes)
  const edgeGroup = svgEl('g', { class: 'fi-graph-edges' });
  for (const edge of edges) {
    const a = positions.get(edge.from);
    const b = positions.get(edge.to);
    if (!a || !b) continue;

    // Route cross-column curves left-to-right, and same-column edges cleanly along the right gutter
    let d;
    if (a.col === b.col) {
      const rx = a.x + a.w;
      const y1 = a.y + a.h / 2;
      const y2 = b.y + b.h / 2;
      d = `M ${rx} ${y1} C ${rx + 28} ${y1}, ${rx + 28} ${y2}, ${rx} ${y2}`;
    } else {
      const left = a.col < b.col ? a : b;
      const right = a.col < b.col ? b : a;
      const x1 = left.x + left.w;
      const y1 = left.y + left.h / 2;
      const x2 = right.x;
      const y2 = right.y + right.h / 2;
      const dx = Math.max(28, (x2 - x1) * 0.45);
      d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
    }

    const cls = [
      'fi-graph-edge',
      hasFocus && !edge.inFocusPath ? 'is-dimmed' : '',
      hasFocus && edge.inFocusPath ? 'is-focus' : '',
    ].filter(Boolean).join(' ');

    const path = svgEl('path', {
      d,
      class: cls,
      stroke: EDGE_COLORS[edge.type] || '#64748b',
    });

    const titleText = EDGE_LABELS[edge.type] || edge.type;
    path.addEventListener('mouseenter', (e) => showGraphTooltip(titleText, e.clientX, e.clientY));
    path.addEventListener('mousemove', (e) => showGraphTooltip(titleText, e.clientX, e.clientY));
    path.addEventListener('mouseleave', hideGraphTooltip);
    edgeGroup.appendChild(path);
  }
  svg.appendChild(edgeGroup);

  // Render nodes
  const nodeGroup = svgEl('g', { class: 'fi-graph-nodes' });
  for (const node of nodes) {
    const pos = positions.get(node.id);
    if (!pos) continue;
    const accent = nodeAccent(node);
    const dimmed = hasFocus && !node.inFocusPath;

    const actionable = node.type === 'shipment' || node.type === 'fix';
    const g = svgEl('g', {
      class: `fi-graph-node ${dimmed ? 'is-dimmed' : ''}`,
      tabindex: '0',
      ...(actionable ? { role: 'button' } : {}),
      'aria-label': nodeTooltipText(node),
    });
    if (!actionable) g.style.cursor = 'default';

    const box = svgEl('rect', {
      x: pos.x,
      y: pos.y,
      width: pos.w,
      height: pos.h,
      rx: 8,
      class: 'fi-graph-node-box',
      stroke: node.focused ? accent : 'var(--line)',
    });
    if (node.focused) box.setAttribute('stroke-width', '2.5');

    const stripe = svgEl('rect', {
      x: pos.x,
      y: pos.y,
      width: 5,
      height: pos.h,
      rx: 2,
      fill: accent,
    });

    const title = svgEl('text', {
      x: pos.x + 14,
      y: pos.y + 21,
      class: 'fi-graph-node-title',
    });
    title.textContent = truncate(node.label || node.key, 22);

    const sub = svgEl('text', {
      x: pos.x + 14,
      y: pos.y + 38,
      class: 'fi-graph-node-sub',
    });
    sub.textContent = truncate(nodeSubtitle(node), 26);

    g.append(box, stripe, title, sub);

    const tip = nodeTooltipText(node);
    g.addEventListener('mouseenter', (e) => showGraphTooltip(tip, e.clientX, e.clientY));
    g.addEventListener('mousemove', (e) => showGraphTooltip(tip, e.clientX, e.clientY));
    g.addEventListener('mouseleave', hideGraphTooltip);
    g.addEventListener('focus', () => {
      const r = g.getBoundingClientRect();
      showGraphTooltip(tip, r.left + r.width / 2, r.top);
    });
    g.addEventListener('blur', hideGraphTooltip);

    if (actionable) {
      const activate = () => {
        hideGraphTooltip();
        if (node.type === 'shipment') {
          if (node.focused && typeof onOpenJira === 'function') onOpenJira(node.key, node.webUrl);
          else if (typeof onFocusChange === 'function') onFocusChange(node.key);
        } else if (node.type === 'fix' && typeof onOpenJira === 'function') {
          onOpenJira(node.key, node.webUrl);
        }
      };
      g.addEventListener('click', activate);
      g.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activate();
        }
      });
    }

    nodeGroup.appendChild(g);
  }
  svg.appendChild(nodeGroup);
  return svg;
}

function sourceBadge(source) {
  const meta = SOURCE_META[source] ?? { label: String(source || 'Unknown source'), cls: '' };
  return h('span', { class: `pill ${meta.cls}` }, h('span', { class: 'pill-dot' }), meta.label);
}

function enrichmentCounter(enrichment) {
  if (!enrichment || typeof enrichment.queriedShipments !== 'number' || enrichment.queriedShipments <= 0) {
    return null;
  }
  const enriched = Number(enrichment.enrichedShipments ?? 0);
  const queried = Number(enrichment.queriedShipments);
  const failed = Number(enrichment.failedQueries ?? 0);
  const detail = failed > 0
    ? `${enriched} of ${queried} queried shipments enriched by Teamwork Graph (${failed} failed query${failed === 1 ? '' : 's'})`
    : `${enriched} of ${queried} queried shipments enriched by Teamwork Graph`;
  return h('span', { class: 'muted small num', title: detail }, `${enriched}/${queried} enriched`);
}

function accessibleListFallback({ graph, onFocusChange, onOpenJira }) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const groups = [
    { title: 'Suppliers', items: nodes.filter((n) => n.type === 'supplier') },
    { title: 'Projects', items: nodes.filter((n) => n.type === 'project') },
    { title: 'Shipments', items: nodes.filter((n) => n.type === 'shipment') },
    { title: 'Corrective Fixes', items: nodes.filter((n) => n.type === 'fix') },
    { title: 'Assignees', items: nodes.filter((n) => n.type === 'assignee') },
  ].filter((g) => g.items.length > 0);

  if (groups.length === 0) return null;

  return h('div', { class: 'fi-graph-groups', 'aria-label': 'Connected nodes list' },
    groups.map((group) => h('section', { class: 'fi-graph-group' },
      h('div', { class: 'row between' },
        h('h3', {}, group.title),
        h('span', { class: 'muted small num' }, String(group.items.length))),
      h('ul', { class: 'fi-graph-list' },
        group.items.map((node) => h('li', { class: 'fi-graph-list-item' },
          h('div', { class: 'row', style: 'gap: 8px; min-width: 0;' },
            h('span', { class: 'fi-graph-dot', style: `background: ${nodeAccent(node)};` }),
            h('div', { style: 'min-width: 0;' },
              h('strong', { class: 'small' }, node.label || node.key),
              h('div', { class: 'muted small' }, nodeSubtitle(node)))),
          h('div', { class: 'row', style: 'gap: 4px; flex: none;' },
            node.type === 'shipment' && typeof onFocusChange === 'function' && h('button', {
              type: 'button',
              class: 'link small',
              onclick: () => onFocusChange(node.focused ? null : node.key),
            }, node.focused ? 'Unfocus' : 'Focus'),
            (node.type === 'shipment' || node.type === 'fix') && typeof onOpenJira === 'function' && h('button', {
              type: 'button',
              class: 'link small',
              title: `Open ${node.key} in Jira`,
              onclick: () => onOpenJira(node.key, node.webUrl),
            }, icon('external', 13), 'Jira'))))))));
}

/**
 * Renders the interactive Shipment Impact Explorer section.
 */
export function renderImpactExplorer({
  graph = null,
  loading = false,
  error = '',
  shipments = [],
  focusKey = null,
  onFocusChange = null,
  onOpenJira = null,
  onRefresh = null,
} = {}) {
  ensureStyles();
  hideGraphTooltip();

  const effectiveFocus = focusKey ?? graph?.focusKey ?? null;
  const selectableShipments = (Array.isArray(shipments) && shipments.length > 0)
    ? shipments
    : (graph?.nodes ?? []).filter((n) => n.type === 'shipment');

  const stats = graph?.stats ?? {
    nodes: 0,
    edges: 0,
    blockedShipments: 0,
    linkedFixes: 0,
    projects: 0,
    assignees: 0,
  };

  const controls = h('div', { class: 'row', style: 'gap: 8px;' },
    h('select', {
      'aria-label': 'Focus shipment in impact graph',
      style: 'max-width: 220px;',
      disabled: loading,
      onchange: (e) => {
        if (typeof onFocusChange === 'function') onFocusChange(e.target.value || null);
      },
    },
    h('option', { value: '', selected: !effectiveFocus }, 'All priority shipments'),
    selectableShipments.map((s) => h('option', {
      value: s.key,
      selected: Boolean(effectiveFocus && s.key === effectiveFocus),
    }, `${s.key} · ${truncate(s.summary || s.label || s.key, 28)}`))),
    effectiveFocus && typeof onFocusChange === 'function' && h('button', {
      type: 'button',
      class: 'link small',
      onclick: () => onFocusChange(null),
    }, 'Show all'),
    typeof onRefresh === 'function' && h('button', {
      type: 'button',
      disabled: loading,
      onclick: () => onRefresh(),
    }, icon('refresh', 14, loading ? 'ui-icon spin' : 'ui-icon'), loading ? 'Loading…' : 'Refresh graph'));

  const header = h('div', { class: 'row between' },
    h('div', { class: 'stack', style: 'gap: 4px;' },
      h('div', { class: 'row', style: 'gap: 8px; flex-wrap: wrap;' },
        h('h2', {}, 'Shipment Impact Explorer'),
        graph?.source && sourceBadge(graph.source),
        enrichmentCounter(graph?.enrichment)),
      h('p', { class: 'muted small' }, 'Trace how suppliers, Jira projects, shipments, corrective fix tickets, and assignees connect.')),
    controls);

  const statItems = [
    ['Nodes', stats.nodes],
    ['Edges', stats.edges],
    ['Blocked Shipments', stats.blockedShipments],
    ['Linked Fixes', stats.linkedFixes],
    ['Projects', stats.projects],
    ['Assignees', stats.assignees],
  ];

  const statsStrip = h('div', { class: 'fi-graph-stats' },
    statItems.map(([label, val]) => h('div', { class: 'fi-graph-stat' },
      h('span', { class: 'muted small' }, label),
      h('strong', { class: 'num' }, String(val ?? 0)))));

  const body = [];
  if (error) {
    body.push(h('div', { class: 'notice', role: 'alert' }, error));
  }
  if (graph?.note) {
    body.push(h('div', { class: 'notice small' }, graph.note));
  }

  if (loading && !graph) {
    body.push(h('p', { class: 'muted small' }, 'Loading shipment relationship graph…'));
  } else if (!graph || !Array.isArray(graph.nodes) || graph.nodes.length === 0) {
    body.push(h('p', { class: 'muted small' }, 'No shipment relationships available yet. Start an inspection on a Jira shipment to populate the impact graph.'));
  } else {
    body.push(
      statsStrip,
      h('div', { class: 'fi-graph-canvas-wrap' },
        buildLayeredSvg({ graph, focusKey: effectiveFocus, onFocusChange, onOpenJira })),
      accessibleListFallback({ graph, onFocusChange, onOpenJira }),
    );
  }

  return h('section', { class: 'dash-card fi-graph-shell', 'aria-label': 'Shipment Impact Explorer' },
    header,
    ...body);
}
