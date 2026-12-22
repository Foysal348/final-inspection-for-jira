// Pure deterministic analytics engine for the Quality Control Dashboard (jira:globalPage).
// Computes KPIs, date/project/supplier filters, real historical quality trends,
// sortable & paginated shipment queues, supplier risk profiles, defect pareto,
// photo evidence gallery metadata, individual inspection reports, and integrity alerts.
import { gateDecision, inspectedPieces, judgeRound, lastRound, sealsIntact } from './inspection.js';

const STATUS_ORDER = { TAMPERED: 0, FAIL: 1, IN_PROGRESS: 2, PASS: 3 };
const RISK_ORDER = { HIGH: 0, MEDIUM: 1, LOW: 2 };

function countSeverities(defects) {
  const counts = { critical: 0, major: 0, minor: 0 };
  for (const d of defects ?? []) {
    if (d && Object.hasOwn(counts, d.severity)) counts[d.severity] += 1;
  }
  return counts;
}

function classifyStatus(state, decision) {
  if (!sealsIntact(state)) return 'TAMPERED';
  if (decision.allow) return 'PASS';
  const latest = lastRound(state);
  return latest?.result === 'FAIL' ? 'FAIL' : 'IN_PROGRESS';
}

function supplierRisk({ shipments, failed, blockedCount, firstPassRate, tamperedCount }) {
  if (tamperedCount > 0) {
    return { level: 'HIGH', reason: `${tamperedCount} closed record${tamperedCount === 1 ? '' : 's'} modified after sealing.` };
  }
  if (shipments < 2) {
    if (blockedCount > 0) return { level: 'MEDIUM', reason: `Limited sample (${shipments} shipment) — currently blocked.` };
    if (firstPassRate !== null && firstPassRate < 100) {
      return { level: 'MEDIUM', reason: `Limited sample (${shipments} shipment) — failed first-pass inspection (${firstPassRate}% first-pass yield).` };
    }
    return { level: 'LOW', reason: `Limited sample (${shipments} shipment) — no failures recorded yet.` };
  }
  if (blockedCount >= 2 || (firstPassRate !== null && firstPassRate < 60)) {
    return { level: 'HIGH', reason: `First-pass yield ${firstPassRate ?? 0}% across ${shipments} shipments (${blockedCount} currently blocked).` };
  }
  if (failed > 0 || blockedCount > 0 || (firstPassRate !== null && firstPassRate < 85)) {
    return { level: 'MEDIUM', reason: `${failed} failed / ${blockedCount} blocked across ${shipments} shipments (${firstPassRate ?? 0}% first-pass yield).` };
  }
  return { level: 'LOW', reason: `${firstPassRate ?? 100}% first-pass yield across ${shipments} shipments with no open blocks.` };
}

function toDayKey(iso) {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

// Filters raw or processed shipments by date range, project, and supplier using real timestamps.
export function filterByGlobalCriteria(shipments, { dateRange = 'all', customFrom = '', customTo = '', project = 'ALL', supplier = 'ALL', now = Date.now() } = {}) {
  let minMs = null;
  let maxMs = null;
  if (dateRange === '7d') minMs = now - 7 * 86_400_000;
  else if (dateRange === '30d') minMs = now - 30 * 86_400_000;
  else if (dateRange === '90d') minMs = now - 90 * 86_400_000;
  else if (dateRange === 'custom') {
    if (customFrom) {
      const f = Date.parse(`${customFrom}T00:00:00Z`);
      if (Number.isFinite(f)) minMs = f;
    }
    if (customTo) {
      const t = Date.parse(`${customTo}T23:59:59.999Z`);
      if (Number.isFinite(t)) maxMs = t;
    }
  }

  const wantedSupplier = supplier && supplier !== 'ALL' ? String(supplier).trim().toLowerCase() : null;
  return shipments.filter((item) => {
    if (project && project !== 'ALL' && (item.projectKey ?? 'UNASSIGNED') !== project) return false;
    if (wantedSupplier && String(item.supplier ?? '').trim().toLowerCase() !== wantedSupplier) return false;
    if (minMs !== null || maxMs !== null) {
      const ts = Date.parse(item.updatedAt ?? '');
      if (!Number.isFinite(ts)) return false;
      if (minMs !== null && ts < minMs) return false;
      if (maxMs !== null && ts > maxMs) return false;
    }
    return true;
  });
}

// Builds real historical daily quality trend buckets (never fabricates missing dates).
export function buildQualityTrend(shipments) {
  const byDay = new Map();
  for (const s of shipments) {
    const day = toDayKey(s.updatedAt);
    if (!day) continue;
    const entry = byDay.get(day) ?? { date: day, total: 0, passed: 0, failed: 0, inProgress: 0, defects: 0 };
    entry.total += 1;
    if (s.status === 'PASS') entry.passed += 1;
    else if (s.status === 'FAIL' || s.status === 'TAMPERED') entry.failed += 1;
    else entry.inProgress += 1;
    entry.defects += s.totalDefectsAllRounds ?? s.defectsCount ?? 0;
    byDay.set(day, entry);
  }
  return [...byDay.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((d) => {
      const closed = d.passed + d.failed;
      return { ...d, passRate: closed > 0 ? Math.round((d.passed / closed) * 100) : null };
    });
}

// Sorts, filters, and paginates shipments cleanly for the interactive table.
export function queryShipments(shipments, {
  search = '',
  status = 'ALL',
  supplier = 'ALL',
  project = 'ALL',
  sortBy = 'urgency',
  sortDir = 'asc',
  page = 1,
  pageSize = 10,
} = {}) {
  const q = String(search ?? '').trim().toLowerCase();
  const wantedSupplier = supplier && supplier !== 'ALL' ? String(supplier).trim().toLowerCase() : null;
  const filtered = shipments.filter((s) => {
    if (status === 'BLOCKED' && s.canShip) return false;
    if (status !== 'ALL' && status !== 'BLOCKED' && s.status !== status) return false;
    if (wantedSupplier && String(s.supplier ?? '').trim().toLowerCase() !== wantedSupplier) return false;
    if (project && project !== 'ALL' && (s.projectKey ?? 'UNASSIGNED') !== project) return false;
    if (q && !`${s.key ?? ''} ${s.summary ?? ''} ${s.supplier ?? ''} ${s.projectKey ?? ''}`.toLowerCase().includes(q)) return false;
    return true;
  });

  const dir = sortDir === 'desc' ? -1 : 1;
  const sorted = [...filtered].sort((a, b) => {
    switch (sortBy) {
      case 'key': return dir * String(a.key ?? '').localeCompare(String(b.key ?? ''), undefined, { numeric: true });
      case 'supplier': return dir * String(a.supplier ?? '').localeCompare(String(b.supplier ?? ''));
      case 'status': return dir * ((STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9));
      case 'progress': {
        const pa = Number(a.sampleSize) > 0 ? (Number(a.inspectedPieces) || 0) / Number(a.sampleSize) : 0;
        const pb = Number(b.sampleSize) > 0 ? (Number(b.inspectedPieces) || 0) / Number(b.sampleSize) : 0;
        return dir * (pa - pb);
      }
      case 'defects': return dir * ((Number(a.defectsCount) || 0) - (Number(b.defectsCount) || 0));
      case 'updatedAt': return dir * String(a.updatedAt ?? '').localeCompare(String(b.updatedAt ?? ''));
      default:
        return (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9)
          || String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''))
          || String(a.key ?? '').localeCompare(String(b.key ?? ''), undefined, { numeric: true });
    }
  });

  const rawSize = Number(pageSize);
  const safeSize = Number.isFinite(rawSize) && rawSize >= 1 ? Math.floor(rawSize) : 10;
  const totalItems = sorted.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const rawPage = Number(page);
  const currentPage = Math.min(Math.max(1, Number.isFinite(rawPage) ? Math.floor(rawPage) : 1), totalPages);
  const start = (currentPage - 1) * safeSize;
  return {
    items: sorted.slice(start, start + safeSize),
    totalItems,
    totalPages,
    currentPage,
    pageSize: safeSize,
  };
}

export function buildDashboardData(rawShipments, { visibleFixKeys = null } = {}) {
  const inspected = rawShipments.filter(({ state }) => state && Array.isArray(state.rounds) && state.rounds.length > 0);
  const hasFixVisibilityFilter = visibleFixKeys instanceof Set;
  const resolveFixTicket = (key) => {
    if (!key || typeof key !== 'string') return null;
    if (!hasFixVisibilityFilter) return key;
    return visibleFixKeys.has(key) || visibleFixKeys.has(key.trim().toUpperCase()) ? key : null;
  };
  const shipments = [];
  const inspections = [];
  const supplierMap = new Map();
  const defectMap = new Map();
  const gallery = [];
  const alerts = [];
  const projects = new Set();

  let passedCount = 0;
  let failedCount = 0;
  let inProgressCount = 0;
  let tamperedCount = 0;
  let firstRoundClosed = 0;
  let firstRoundPassed = 0;
  let totalPiecesOrdered = 0;
  let totalPiecesInspected = 0;
  let totalDefects = 0;
  let fastPassCount = 0;
  let quantityMismatchCount = 0;
  const globalSeverity = { critical: 0, major: 0, minor: 0 };

  for (const item of inspected) {
    const { issueId, key, summary, projectKey = null, state } = item;
    if (projectKey) projects.add(projectKey);
    const latest = lastRound(state);
    const decision = gateDecision(state);
    const intact = sealsIntact(state);
    const status = classifyStatus(state, decision);
    const supplierName = (state.setup?.supplier || 'Unassigned supplier').trim();
    const supplierKey = supplierName.toLowerCase();

    if (status === 'PASS') passedCount += 1;
    else if (status === 'FAIL') failedCount += 1;
    else if (status === 'TAMPERED') tamperedCount += 1;
    else inProgressCount += 1;

    if (state.rounds[0]?.result === 'PASS' || state.rounds[0]?.result === 'FAIL') {
      firstRoundClosed += 1;
      if (state.rounds[0].result === 'PASS') firstRoundPassed += 1;
    }

    const lotSize = Number(state.setup?.lotSize ?? latest.plan?.lotSize) || 0;
    const cartonCount = Number(state.setup?.cartonCount ?? latest.cartons?.length) || 0;
    const checkedPieces = Number(latest.inspected ?? inspectedPieces(latest)) || 0;
    totalPiecesOrdered += lotSize;
    totalPiecesInspected += state.rounds.reduce((sum, r) => sum + (Number(r?.inspected ?? inspectedPieces(r)) || 0), 0);

    const allDefects = state.rounds.flatMap((r) => r.defects ?? []);
    const sev = countSeverities(allDefects);
    const latestSev = latest.counts ?? (latest.plan ? judgeRound(latest).counts : countSeverities(latest.defects ?? []));
    totalDefects += allDefects.length;
    globalSeverity.critical += sev.critical;
    globalSeverity.major += sev.major;
    globalSeverity.minor += sev.minor;

    const fastRounds = state.rounds.filter((r) => r.fast);
    const mismatch = state.setup?.quantityMismatch ?? state.rounds[0]?.quantityMismatch ?? null;
    const removedTotal = state.rounds.reduce((sum, r) => sum + (r.removed?.length ?? 0), 0);
    if (fastRounds.length) fastPassCount += 1;
    if (mismatch) quantityMismatchCount += 1;

    const updatedAt = latest.closedAt ?? latest.startedAt ?? null;
    const fixTicket = resolveFixTicket(state.fixes?.[latest.no]?.key);

    const roundSummaries = state.rounds.map((r) => ({
      no: r.no,
      result: r.result ?? 'IN_PROGRESS',
      sampleSize: r.plan?.sampleSize ?? 0,
      inspected: Number(r.inspected ?? inspectedPieces(r)) || 0,
      limits: r.plan?.limits ?? { critical: { accept: 0 }, major: { accept: 0 }, minor: { accept: 0 } },
      counts: r.counts ?? (r.plan ? judgeRound(r).counts : { critical: 0, major: 0, minor: 0 }),
      cartons: (r.cartons ?? []).map((c) => ({ id: c.id, take: c.take, first: c.first, last: c.last, done: c.done })),
      defects: (r.defects ?? []).filter((d) => d && typeof d === 'object').map((d) => ({
        id: d.id,
        photoId: d.photoId,
        type: typeof d.type === 'string' ? d.type : '',
        severity: d.severity,
        piece: d.piece,
        x: d.x,
        y: d.y,
        carton: (r.cartons ?? []).find((c) => d.piece >= c.first && d.piece <= c.last)?.id ?? null,
      })),
      removedCount: r.removed?.length ?? 0,
      photos: (r.photos ?? []).map((p) => ({ id: p.id, at: p.at ?? r.startedAt ?? null, similarTo: p.similarTo ?? null })),
      fixNote: r.fixNote ?? null,
      fixTicket: resolveFixTicket(state.fixes?.[r.no]?.key),
      fast: r.fast ?? null,
      startedBy: r.startedBy ?? null,
      startedAt: r.startedAt ?? null,
      closedBy: r.closedBy ?? null,
      closedAt: r.closedAt ?? null,
      seal: r.seal ?? null,
    }));

    for (const rs of roundSummaries) {
      inspections.push({
        issueId: String(issueId ?? ''),
        key,
        summary: summary ?? key,
        projectKey,
        supplier: supplierName,
        roundNo: rs.no,
        result: rs.result,
        sampleSize: rs.sampleSize,
        inspected: rs.inspected,
        counts: rs.counts,
        fixNote: rs.fixNote,
        fixTicket: rs.fixTicket,
        startedAt: rs.startedAt,
        closedAt: rs.closedAt,
        updatedAt: rs.closedAt ?? rs.startedAt,
        sealPreview: rs.seal ? rs.seal.slice(0, 12) : null,
      });
    }

    shipments.push({
      issueId: String(issueId ?? ''),
      key,
      summary: summary ?? key,
      projectKey,
      supplier: supplierName,
      lotSize,
      cartonCount,
      level: state.setup?.level ?? latest.plan?.level ?? 'II',
      majorAql: state.setup?.majorAql ?? latest.plan?.limits?.major?.aql ?? 2.5,
      minorAql: state.setup?.minorAql ?? latest.plan?.limits?.minor?.aql ?? 4.0,
      limits: latest.plan?.limits ?? { critical: { accept: 0 }, major: { accept: 0 }, minor: { accept: 0 } },
      selectedCartons: (latest.cartons ?? []).length,
      sampleSize: latest.plan?.sampleSize ?? 0,
      inspectedPieces: checkedPieces,
      roundsCount: state.rounds.length,
      rounds: roundSummaries,
      status,
      canShip: decision.allow,
      whyBlocked: decision.reason ?? null,
      defectsCount: (latest.defects ?? []).length,
      totalDefectsAllRounds: allDefects.length,
      bySeverity: latestSev,
      fixTicket,
      fastPass: fastRounds.length > 0,
      quantityMismatch: mismatch,
      removedDefectsCount: removedTotal,
      sealsIntact: intact,
      sealPreview: latest.seal ? latest.seal.slice(0, 12) : null,
      updatedAt,
    });

    if (!intact) {
      alerts.push({ type: 'TAMPERED', severity: 'critical', key, supplier: supplierName, projectKey, updatedAt, message: 'Closed inspection record modified after sealing.' });
    }
    if (mismatch && Number.isFinite(mismatch.detectedQuantity) && Number.isFinite(mismatch.enteredQuantity)) {
      alerts.push({
        type: 'QUANTITY_MISMATCH',
        severity: 'warning',
        key,
        supplier: supplierName,
        projectKey,
        updatedAt,
        message: `Shipment summary listed ${mismatch.detectedQuantity.toLocaleString('en-US')} pieces. Confirmed order quantity: ${mismatch.enteredQuantity.toLocaleString('en-US')} pieces.`,
      });
    }
    for (const fr of fastRounds) {
      alerts.push({
        type: 'FAST_PASS',
        severity: 'warning',
        key,
        supplier: supplierName,
        projectKey,
        updatedAt: fr.closedAt ?? updatedAt,
        message: `Round ${fr.no} passed ${fr.inspected} pieces in ${fr.fast.seconds}s — reason: ${fr.fast.note}`,
      });
    }

    // Supplier scorecard aggregation
    const sup = supplierMap.get(supplierKey) ?? {
      supplier: supplierName,
      shipments: 0,
      passed: 0,
      failed: 0,
      inProgress: 0,
      tamperedCount: 0,
      firstClosed: 0,
      firstPassed: 0,
      blockedKeys: [],
      shipmentRecords: [],
      totalDefects: 0,
      bySeverity: { critical: 0, major: 0, minor: 0 },
      defectTypes: new Map(),
      fastPasses: 0,
      quantityMismatches: 0,
    };
    sup.shipments += 1;
    if (status === 'PASS') sup.passed += 1;
    else if (status === 'FAIL') sup.failed += 1;
    else if (status === 'TAMPERED') sup.tamperedCount += 1;
    else sup.inProgress += 1;
    if (!decision.allow) sup.blockedKeys.push(key);
    sup.shipmentRecords.push({ key, summary: summary ?? key, status, updatedAt, totalDefectsAllRounds: allDefects.length });
    if (state.rounds[0].result) {
      sup.firstClosed += 1;
      if (state.rounds[0].result === 'PASS') sup.firstPassed += 1;
    }
    sup.totalDefects += allDefects.length;
    sup.bySeverity.critical += sev.critical;
    sup.bySeverity.major += sev.major;
    sup.bySeverity.minor += sev.minor;
    if (fastRounds.length) sup.fastPasses += 1;
    if (mismatch) sup.quantityMismatches += 1;

    for (const d of allDefects) {
      const label = typeof d?.type === 'string' ? d.type.trim() : '';
      if (!label) continue;
      const dKey = label.toLowerCase();
      sup.defectTypes.set(dKey, { label, count: (sup.defectTypes.get(dKey)?.count ?? 0) + 1 });

      const globalEntry = defectMap.get(dKey) ?? {
        type: label,
        count: 0,
        bySeverity: { critical: 0, major: 0, minor: 0 },
        shipments: new Set(),
        suppliers: new Set(),
      };
      globalEntry.count += 1;
      if (Object.hasOwn(globalEntry.bySeverity, d.severity)) globalEntry.bySeverity[d.severity] += 1;
      globalEntry.shipments.add(key);
      globalEntry.suppliers.add(supplierName);
      defectMap.set(dKey, globalEntry);
    }
    supplierMap.set(supplierKey, sup);

    for (const r of state.rounds) {
      for (const p of r.photos ?? []) {
        const photoDefects = (r.defects ?? [])
          .filter((d) => d.photoId === p.id)
          .map((d) => ({ type: d.type, severity: d.severity, piece: d.piece, x: d.x, y: d.y }));
        gallery.push({
          issueId: String(issueId ?? ''),
          key,
          summary: summary ?? key,
          projectKey,
          supplier: supplierName,
          roundNo: r.no,
          roundResult: r.result ?? 'IN_PROGRESS',
          photoId: p.id,
          takenAt: p.at ?? r.startedAt ?? null,
          similarTo: p.similarTo ?? null,
          defects: photoDefects,
          severities: countSeverities(photoDefects),
        });
      }
    }
  }

  shipments.sort((a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9) || String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) || a.key.localeCompare(b.key, undefined, { numeric: true }));
  inspections.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) || b.roundNo - a.roundNo);

  const suppliers = [...supplierMap.values()].map((s) => {
    const firstPassRate = s.firstClosed > 0 ? Math.round((s.firstPassed / s.firstClosed) * 100) : null;
    const closedTotal = s.passed + s.failed + s.tamperedCount;
    const latestPassRate = closedTotal > 0 ? Math.round((s.passed / closedTotal) * 100) : null;
    const topEntry = [...s.defectTypes.values()].sort((a, b) => b.count - a.count)[0];
    const risk = supplierRisk({
      shipments: s.shipments,
      failed: s.failed,
      blockedCount: s.blockedKeys.length,
      firstPassRate,
      tamperedCount: s.tamperedCount,
    });
    return {
      supplier: s.supplier,
      shipments: s.shipments,
      passed: s.passed,
      failed: s.failed,
      inProgress: s.inProgress,
      blockedCount: s.blockedKeys.length,
      blockedKeys: s.blockedKeys,
      firstPassRate,
      latestPassRate,
      totalDefects: s.totalDefects,
      bySeverity: s.bySeverity,
      topDefect: topEntry ? `${topEntry.label} (${topEntry.count})` : 'None',
      defectBreakdown: [...s.defectTypes.values()].sort((a, b) => b.count - a.count).slice(0, 6),
      trend: buildQualityTrend(s.shipmentRecords),
      riskLevel: risk.level,
      riskReason: risk.reason,
      fastPasses: s.fastPasses,
      quantityMismatches: s.quantityMismatches,
      tamperedCount: s.tamperedCount,
    };
  }).sort((a, b) => (RISK_ORDER[a.riskLevel] ?? 9) - (RISK_ORDER[b.riskLevel] ?? 9) || b.blockedCount - a.blockedCount || (a.firstPassRate ?? 101) - (b.firstPassRate ?? 101));

  const topDefects = [...defectMap.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 12)
    .map((d) => ({
      type: d.type,
      count: d.count,
      share: totalDefects > 0 ? Math.round((d.count / totalDefects) * 100) : 0,
      bySeverity: d.bySeverity,
      shipments: [...d.shipments],
      suppliers: [...d.suppliers],
    }));

  gallery.sort((a, b) => String(b.takenAt ?? '').localeCompare(String(a.takenAt ?? '')) || b.defects.length - a.defects.length);

  const closedTotal = passedCount + failedCount + tamperedCount;
  return {
    kpis: {
      totalShipments: shipments.length,
      passedCount,
      failedCount,
      inProgressCount,
      tamperedCount,
      blockedCount: failedCount + inProgressCount + tamperedCount,
      firstPassYield: firstRoundClosed > 0 ? Math.round((firstRoundPassed / firstRoundClosed) * 100) : null,
      overallPassRate: closedTotal > 0 ? Math.round((passedCount / closedTotal) * 100) : null,
      totalPiecesOrdered,
      totalPiecesInspected,
      totalDefects,
      bySeverity: globalSeverity,
      fastPassCount,
      quantityMismatchCount,
      alertCount: alerts.length,
    },
    projects: [...projects].sort(),
    trend: buildQualityTrend(shipments),
    shipments,
    inspections,
    suppliers,
    topDefects,
    gallery: gallery.slice(0, 60),
    alerts,
  };
}

// Re-aggregates a filtered subset of pre-built shipment records for client-side date/project/supplier filters.
export function summarizeFilteredShipments(shipments, allGallery = [], allAlerts = []) {
  const keySet = new Set(shipments.map((s) => s.key));
  let passedCount = 0;
  let failedCount = 0;
  let inProgressCount = 0;
  let tamperedCount = 0;
  let firstClosed = 0;
  let firstPassed = 0;
  let totalPiecesOrdered = 0;
  let totalPiecesInspected = 0;
  let totalDefects = 0;
  let fastPassCount = 0;
  let quantityMismatchCount = 0;
  const bySeverity = { critical: 0, major: 0, minor: 0 };
  const defectMap = new Map();
  const supMap = new Map();

  for (const s of shipments) {
    if (s.status === 'PASS') passedCount += 1;
    else if (s.status === 'FAIL') failedCount += 1;
    else if (s.status === 'TAMPERED') tamperedCount += 1;
    else inProgressCount += 1;

    const r0 = s.rounds?.[0];
    if (r0 && (r0.result === 'PASS' || r0.result === 'FAIL')) {
      firstClosed += 1;
      if (r0.result === 'PASS') firstPassed += 1;
    }
    totalPiecesOrdered += Number(s.lotSize) || 0;
    totalPiecesInspected += (s.rounds ?? []).reduce((sum, r) => sum + (Number(r?.inspected) || 0), 0);
    if (s.fastPass) fastPassCount += 1;
    if (s.quantityMismatch) quantityMismatchCount += 1;

    const allDefs = (s.rounds ?? []).flatMap((r) => (Array.isArray(r?.defects) ? r.defects : []));
    totalDefects += allDefs.length;
    const sev = countSeverities(allDefs);
    bySeverity.critical += sev.critical;
    bySeverity.major += sev.major;
    bySeverity.minor += sev.minor;

    const supplierName = String(s.supplier ?? '').trim() || 'Unassigned supplier';
    const sKey = supplierName.toLowerCase();
    const sup = supMap.get(sKey) ?? {
      supplier: supplierName, shipments: 0, passed: 0, failed: 0, inProgress: 0, tamperedCount: 0,
      firstClosed: 0, firstPassed: 0, blockedKeys: [], shipmentRecords: [], totalDefects: 0,
      bySeverity: { critical: 0, major: 0, minor: 0 }, defectTypes: new Map(), fastPasses: 0, quantityMismatches: 0,
    };
    sup.shipments += 1;
    if (s.status === 'PASS') sup.passed += 1;
    else if (s.status === 'FAIL') sup.failed += 1;
    else if (s.status === 'TAMPERED') sup.tamperedCount += 1;
    else sup.inProgress += 1;
    if (!s.canShip) sup.blockedKeys.push(s.key);
    sup.shipmentRecords.push(s);
    if (r0 && (r0.result === 'PASS' || r0.result === 'FAIL')) {
      sup.firstClosed += 1;
      if (r0.result === 'PASS') sup.firstPassed += 1;
    }
    sup.totalDefects += allDefs.length;
    sup.bySeverity.critical += sev.critical;
    sup.bySeverity.major += sev.major;
    sup.bySeverity.minor += sev.minor;
    if (s.fastPass) sup.fastPasses += 1;
    if (s.quantityMismatch) sup.quantityMismatches += 1;
    for (const d of allDefs) {
      const label = typeof d?.type === 'string' ? d.type.trim() : '';
      if (!label) continue;
      const dKey = label.toLowerCase();
      sup.defectTypes.set(dKey, { label, count: (sup.defectTypes.get(dKey)?.count ?? 0) + 1 });
      const ge = defectMap.get(dKey) ?? { type: label, count: 0, bySeverity: { critical: 0, major: 0, minor: 0 }, shipments: new Set(), suppliers: new Set() };
      ge.count += 1;
      if (Object.hasOwn(ge.bySeverity, d.severity)) ge.bySeverity[d.severity] += 1;
      ge.shipments.add(s.key);
      ge.suppliers.add(supplierName);
      defectMap.set(dKey, ge);
    }
    supMap.set(sKey, sup);
  }

  const alerts = allAlerts.filter((a) => keySet.has(a.key));
  const gallery = allGallery.filter((g) => keySet.has(g.key));
  const closedTotal = passedCount + failedCount + tamperedCount;

  const suppliers = [...supMap.values()].map((s) => {
    const firstPassRate = s.firstClosed > 0 ? Math.round((s.firstPassed / s.firstClosed) * 100) : null;
    const cTot = s.passed + s.failed + s.tamperedCount;
    const latestPassRate = cTot > 0 ? Math.round((s.passed / cTot) * 100) : null;
    const topEntry = [...s.defectTypes.values()].sort((a, b) => b.count - a.count)[0];
    const risk = supplierRisk({ shipments: s.shipments, failed: s.failed, blockedCount: s.blockedKeys.length, firstPassRate, tamperedCount: s.tamperedCount });
    return {
      supplier: s.supplier, shipments: s.shipments, passed: s.passed, failed: s.failed, inProgress: s.inProgress,
      blockedCount: s.blockedKeys.length, blockedKeys: s.blockedKeys, firstPassRate, latestPassRate,
      totalDefects: s.totalDefects, bySeverity: s.bySeverity,
      topDefect: topEntry ? `${topEntry.label} (${topEntry.count})` : 'None',
      defectBreakdown: [...s.defectTypes.values()].sort((a, b) => b.count - a.count).slice(0, 6),
      trend: buildQualityTrend(s.shipmentRecords),
      riskLevel: risk.level, riskReason: risk.reason, fastPasses: s.fastPasses, quantityMismatches: s.quantityMismatches, tamperedCount: s.tamperedCount,
    };
  }).sort((a, b) => (RISK_ORDER[a.riskLevel] ?? 9) - (RISK_ORDER[b.riskLevel] ?? 9) || b.blockedCount - a.blockedCount || (a.firstPassRate ?? 101) - (b.firstPassRate ?? 101));

  const topDefects = [...defectMap.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 12)
    .map((d) => ({ type: d.type, count: d.count, share: totalDefects > 0 ? Math.round((d.count / totalDefects) * 100) : 0, bySeverity: d.bySeverity, shipments: [...d.shipments], suppliers: [...d.suppliers] }));

  return {
    kpis: {
      totalShipments: shipments.length,
      passedCount, failedCount, inProgressCount, tamperedCount,
      blockedCount: failedCount + inProgressCount + tamperedCount,
      firstPassYield: firstClosed > 0 ? Math.round((firstPassed / firstClosed) * 100) : null,
      overallPassRate: closedTotal > 0 ? Math.round((passedCount / closedTotal) * 100) : null,
      totalPiecesOrdered, totalPiecesInspected, totalDefects, bySeverity,
      fastPassCount, quantityMismatchCount, alertCount: alerts.length,
    },
    trend: buildQualityTrend(shipments),
    suppliers,
    topDefects,
    gallery,
    alerts,
  };
}

// Escapes CSV fields safely, neutralising spreadsheet formula injection (=, +, -, @, \t, \r, \n, or leading spaces before formula chars).
export function csvCell(value) {
  const str = String(value ?? '');
  const safe = /^(?:[\t\r\n]|[\s]*[=+\-@])/.test(str) ? `'${str}` : str;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
