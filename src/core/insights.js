// Counting for reports and for the Rovo agent. The agent explains these numbers; it never works them out.
import { gateDecision, inspectedPieces, judgeRound, lastRound, sealsIntact } from './inspection.js';
import { buildDashboardData, filterByGlobalCriteria } from './dashboard.js';

export const RELEASE_DISCLAIMER = 'Inspection eligibility reflects ISO 2859-1 AQL status only; actual shipping release also depends on Jira workflow configuration and authorized shipping sign-off. This tool is read-only and cannot approve or release goods.';

const normalizeVisibleFixKeys = (visibleFixKeys) => {
  if (visibleFixKeys == null) return null;
  const set = new Set();
  for (const k of visibleFixKeys) {
    if (typeof k === 'string' && k.trim()) set.add(k.trim().toUpperCase());
  }
  return set;
};

const filterFixKey = (fixKey, visibleSet) => {
  if (!fixKey || typeof fixKey !== 'string') return null;
  if (!visibleSet) return fixKey;
  return visibleSet.has(fixKey.trim().toUpperCase()) ? fixKey : null;
};

const mapDefects = (round, limit) => (round?.defects ?? []).slice(0, limit).map((d) => ({
  type: d.type,
  severity: d.severity,
  piece: d.piece,
  carton: round.cartons.find((c) => d.piece >= c.first && d.piece <= c.last)?.id ?? null,
}));

export function shipmentReport({ key, summary, state, visibleFixKeys = null }) {
  const round = lastRound(state);
  const decision = gateDecision(state);
  const visibleSet = normalizeVisibleFixKeys(visibleFixKeys);
  return {
    key, summary,
    supplier: state.setup?.supplier || null,
    orderQuantity: state.setup?.lotSize ?? null,
    ...(state.setup?.quantityMismatch && { quantityMismatch: state.setup.quantityMismatch }),
    canShip: decision.allow,
    whyBlocked: decision.reason ?? null,
    sealsIntact: sealsIntact(state),
    inspections: state.rounds.map((r) => {
      const fixKey = filterFixKey(state.fixes?.[r.no]?.key, visibleSet);
      return {
        number: r.no,
        result: r.result ?? 'still open',
        piecesToCheck: r.plan.sampleSize,
        piecesChecked: r.inspected ?? inspectedPieces(r),
        limits: Object.fromEntries(Object.entries(r.plan.limits).map(([s, l]) => [s, l.accept])),
        defectivePieces: r.counts ?? judgeRound(r).counts,
        totalDefects: r.defects.length,
        ...(r.fixNote && { fixedBefore: r.fixNote }),
        ...(fixKey && { fixTicket: fixKey }),
        ...(r.removed?.length && { removedDefectsCount: r.removed.length }),
        ...(r.fast && { checkedTooFast: { pieces: r.inspected, seconds: r.fast.seconds, reasonGiven: r.fast.note } }),
        defects: mapDefects(r, 25),
      };
    }),
    defects: mapDefects(round, 50),
  };
}

const tally = (map, key, label) => {
  const entry = map.get(key) ?? { label, count: 0, bySeverity: { critical: 0, major: 0, minor: 0 } };
  entry.count += 1;
  map.set(key, entry);
  return entry;
};

export function defectPatterns(shipments, supplier) {
  const wanted = supplier?.trim().toLowerCase();
  const chosen = (Array.isArray(shipments) ? shipments : []).filter(
    ({ state }) => Array.isArray(state?.rounds) && state.rounds.length > 0
      && (!wanted || String(state.setup?.supplier ?? '').toLowerCase().includes(wanted)),
  );
  const types = new Map();
  const suppliers = new Map();
  const severityDistribution = { critical: 0, major: 0, minor: 0 };
  let totalRoundsCounted = 0;
  let totalDefectsCounted = 0;
  for (const { key, state } of chosen) {
    totalRoundsCounted += state.rounds.length;
    const name = String(state.setup?.supplier || 'No supplier recorded').trim() || 'No supplier recorded';
    const sKey = name.toLowerCase();
    const s = suppliers.get(sKey) ?? { supplier: name, shipments: 0, failedFirstInspection: 0, totalFailedRounds: 0, blockedNow: [] };
    s.shipments += 1;
    if (state.rounds[0]?.result === 'FAIL') s.failedFirstInspection += 1;
    s.totalFailedRounds += state.rounds.filter((r) => r?.result === 'FAIL').length;
    if (!gateDecision(state).allow) s.blockedNow.push(key);
    suppliers.set(sKey, s);
    for (const d of state.rounds.flatMap((r) => (Array.isArray(r?.defects) ? r.defects : []))) {
      const defectType = typeof d?.type === 'string' ? d.type.trim() : '';
      if (!defectType) continue;
      totalDefectsCounted += 1;
      const entry = tally(types, defectType.toLowerCase(), defectType);
      if (Object.hasOwn(entry.bySeverity, d.severity)) entry.bySeverity[d.severity] += 1;
      if (Object.hasOwn(severityDistribution, d.severity)) severityDistribution[d.severity] += 1;
      (entry.in ??= new Set()).add(key);
    }
  }
  return {
    shipmentsCounted: chosen.length,
    totalRoundsCounted,
    totalDefectsCounted,
    severityDistribution,
    suppliers: [...suppliers.values()].sort((a, b) => b.failedFirstInspection - a.failedFirstInspection || b.totalFailedRounds - a.totalFailedRounds),
    topDefects: [...types.values()].sort((a, b) => b.count - a.count).slice(0, 10).map((t) => ({ type: t.label, timesMarked: t.count, bySeverity: t.bySeverity, shipments: [...t.in] })),
    passedTooFast: chosen.filter(({ state }) => state.rounds.some((r) => r.fast)).map(({ key }) => key),
    tamperedShipments: chosen.filter(({ state }) => !sealsIntact(state)).map(({ key }) => key),
  };
}

const BLOCK_ORDER = { TAMPERED: 0, FAIL: 1, IN_PROGRESS: 2 };
const VALID_BLOCK_STATUSES = new Set(['TAMPERED', 'FAIL', 'IN_PROGRESS']);

export function blockedShipmentsReport(shipments, { supplier = null, status = null, limit = 25, visibleFixKeys = null } = {}) {
  const wantedSupplier = typeof supplier === 'string' && supplier.trim() ? supplier.trim().toLowerCase() : null;
  const wantedStatus = typeof status === 'string' && status.trim() ? status.trim().toUpperCase() : null;
  const parsedLimit = Number(limit);
  const safeLimit = Number.isFinite(parsedLimit) && parsedLimit >= 1 ? Math.min(Math.floor(parsedLimit), 50) : 25;
  const visibleSet = normalizeVisibleFixKeys(visibleFixKeys);

  const blocked = [];
  for (const { key, summary, state } of shipments) {
    if (!state?.rounds?.length) continue;
    const decision = gateDecision(state);
    if (decision.allow) continue;
    const round = lastRound(state);
    const itemStatus = !sealsIntact(state) ? 'TAMPERED' : round.result === 'FAIL' ? 'FAIL' : 'IN_PROGRESS';
    if (wantedStatus && VALID_BLOCK_STATUSES.has(wantedStatus) && itemStatus !== wantedStatus) continue;
    const supplierName = state.setup?.supplier || null;
    if (wantedSupplier && !(supplierName || '').toLowerCase().includes(wantedSupplier)) continue;
    blocked.push({
      key,
      summary: summary ?? null,
      supplier: supplierName,
      status: itemStatus,
      reason: decision.reason,
      inspectedPieces: round.inspected ?? inspectedPieces(round),
      sampleSize: round.plan.sampleSize,
      fixTicket: filterFixKey(state.fixes?.[round.no]?.key, visibleSet),
    });
  }
  blocked.sort((a, b) => (BLOCK_ORDER[a.status] ?? 9) - (BLOCK_ORDER[b.status] ?? 9) || a.key.localeCompare(b.key));
  const returned = blocked.slice(0, safeLimit);
  return { blockedCount: blocked.length, returnedCount: returned.length, shipments: returned };
}

export function supplierQualityReport(rawShipments, { supplier, dateRange = 'all', now = Date.now(), hasMore = false, maxScan = 500 } = {}) {
  const trimmed = String(supplier ?? '').trim();
  const wanted = trimmed.toLowerCase();
  const full = buildDashboardData(rawShipments);
  const dateFiltered = filterByGlobalCriteria(full.shipments, { dateRange, now });

  const distinctByLower = new Map();
  for (const s of dateFiltered) {
    const name = String(s.supplier ?? '').trim();
    if (!name) continue;
    const lower = name.toLowerCase();
    if (!distinctByLower.has(lower)) distinctByLower.set(lower, name);
  }
  const distinctSuppliers = [...distinctByLower.values()];
  const exactMatches = distinctSuppliers.filter((name) => name.toLowerCase() === wanted);
  const matchedSuppliers = exactMatches.length
    ? exactMatches
    : distinctSuppliers.filter((name) => name.toLowerCase().includes(wanted));

  if (matchedSuppliers.length > 1) {
    return { error: 'Multiple suppliers matched that partial name. Provide the exact supplier name.' };
  }

  const partialNote = hasMore ? `Only the first ${maxScan} inspected shipments were scanned.` : null;
  const dataCompleteness = { complete: !hasMore, ...(partialNote && { partial: partialNote }) };

  if (matchedSuppliers.length === 0) {
    return {
      supplier: trimmed,
      dateRange,
      inspectedShipments: 0,
      firstPassYield: null,
      latestPassRate: null,
      passedShipments: 0,
      failedShipments: 0,
      inProgressShipments: 0,
      blockedShipments: 0,
      reInspectionCount: 0,
      reInspectionRate: null,
      totalDefects: 0,
      defectDistribution: {
        bySeverity: { critical: 0, major: 0, minor: 0 },
        defectBreakdown: [],
      },
      riskLevel: 'INSUFFICIENT_DATA',
      riskExplanation: 'No inspected shipments found for this supplier in the selected date range. Insufficient evidence to classify supplier reliability.',
      dataCompleteness,
      ...(partialNote && { partial: partialNote }),
    };
  }

  const canonicalSupplier = matchedSuppliers[0];
  const canonicalLower = canonicalSupplier.toLowerCase();
  const supplierShipments = dateFiltered.filter((s) => String(s.supplier ?? '').trim().toLowerCase() === canonicalLower);
  const matchedKeys = new Set(supplierShipments.map((s) => s.key));
  const scopedRaw = rawShipments.filter((s) => matchedKeys.has(s.key));
  const scopedDashboard = buildDashboardData(scopedRaw);
  const sup = scopedDashboard.suppliers[0];

  const inspectedShipments = sup.shipments;
  const reInspectionCount = scopedDashboard.shipments.filter((s) => s.roundsCount > 1).length;
  const reInspectionRate = inspectedShipments > 0 ? Math.round((reInspectionCount / inspectedShipments) * 100) : null;

  let riskLevel = sup.riskLevel;
  let riskExplanation = sup.riskReason;
  if (inspectedShipments < 3) {
    const sampleLabel = `Limited sample (${inspectedShipments} inspected shipment${inspectedShipments === 1 ? '' : 's'})`;
    if (sup.riskLevel === 'LOW') {
      riskLevel = 'INSUFFICIENT_DATA';
      riskExplanation = `${sampleLabel}. No failures or open blocks recorded yet, but at least 3 inspected shipments are required before classifying this supplier as reliable.`;
    } else if (!riskExplanation.toLowerCase().includes('limited sample')) {
      riskExplanation = `${sampleLabel} — ${riskExplanation}`;
    }
  }

  return {
    supplier: sup.supplier,
    dateRange,
    inspectedShipments,
    firstPassYield: sup.firstPassRate,
    latestPassRate: sup.latestPassRate,
    passedShipments: sup.passed,
    failedShipments: sup.failed,
    inProgressShipments: sup.inProgress,
    blockedShipments: sup.blockedCount,
    reInspectionCount,
    reInspectionRate,
    totalDefects: sup.totalDefects,
    defectDistribution: {
      bySeverity: sup.bySeverity,
      defectBreakdown: sup.defectBreakdown,
    },
    riskLevel,
    riskExplanation,
    dataCompleteness,
    ...(partialNote && { partial: partialNote }),
  };
}

export function shipmentReadinessReport({ key, summary = null, state, visibleFixKeys = null, isFix = false }) {
  const visibleSet = normalizeVisibleFixKeys(visibleFixKeys);
  const supplier = state?.setup?.supplier || null;

  if (isFix && (!state || !state.rounds?.length)) {
    return {
      shipmentKey: key,
      summary,
      supplier,
      inspectionEligible: true,
      inspectionResult: 'FIX_TICKET',
      completion: { inspectedPieces: 0, sampleSize: 0, percent: null },
      criticalDefects: null,
      criticalLimit: null,
      majorDefects: null,
      majorLimit: null,
      minorDefects: null,
      minorLimit: null,
      sealsIntact: true,
      correctiveAction: null,
      reason: 'This is a corrective action fix ticket, not a shipment; it is not blocked by the final inspection gate.',
      nextSteps: [
        'Complete the defect repairs documented in this fix ticket.',
        'Return to the shipment ticket and start a new final inspection round with a fix note.',
      ],
      releaseDisclaimer: RELEASE_DISCLAIMER,
    };
  }

  const decision = gateDecision(state);
  const round = state ? lastRound(state) : null;

  if (!round) {
    return {
      shipmentKey: key,
      summary,
      supplier,
      inspectionEligible: decision.allow,
      inspectionResult: 'NOT_STARTED',
      completion: { inspectedPieces: 0, sampleSize: 0, percent: 0 },
      criticalDefects: 0,
      criticalLimit: null,
      majorDefects: 0,
      majorLimit: null,
      minorDefects: 0,
      minorLimit: null,
      sealsIntact: true,
      correctiveAction: null,
      reason: decision.reason,
      nextSteps: [
        'Open the Final Inspection panel on this Jira issue.',
        'Confirm order quantity, carton count, supplier, and AQL settings to start round 1.',
      ],
      releaseDisclaimer: RELEASE_DISCLAIMER,
    };
  }

  const intact = sealsIntact(state);
  const inspectionResult = !intact
    ? 'TAMPERED'
    : !round.result
      ? 'IN_PROGRESS'
      : round.result === 'FAIL'
        ? 'FAIL'
        : round.result === 'PASS' && decision.allow
          ? 'PASS'
          : 'UNKNOWN';

  const checked = round.inspected ?? inspectedPieces(round);
  const sampleSize = round.plan.sampleSize;
  const percent = sampleSize > 0 ? Math.round((checked / sampleSize) * 100) : 0;
  const counts = round.counts ?? judgeRound(round).counts;
  const limits = round.plan.limits;
  const correctiveAction = filterFixKey(state.fixes?.[round.no]?.key, visibleSet);

  let reason = decision.reason ?? 'Latest final inspection passed within ISO 2859-1 AQL limits with intact audit seals.';
  const nextSteps = [];

  if (inspectionResult === 'TAMPERED') {
    nextSteps.push('Hold the shipment and escalate to a Jira administrator to audit the tampered inspection record.');
    nextSteps.push('Re-verify the physical goods before any shipping release decision is made.');
  } else if (inspectionResult === 'IN_PROGRESS') {
    const remaining = Math.max(0, sampleSize - checked);
    if (remaining > 0) {
      nextSteps.push(`Inspect the remaining ${remaining} of ${sampleSize} sampled pieces in the Final Inspection panel.`);
    } else {
      nextSteps.push('All sampled pieces are checked; close the open inspection round in the Final Inspection panel to record the verdict.');
    }
    nextSteps.push('Ensure all defect photos and markings are recorded before closing the round.');
  } else if (inspectionResult === 'FAIL') {
    if (correctiveAction) {
      nextSteps.push(`Complete rework tracked in corrective action ticket ${correctiveAction}.`);
    } else {
      nextSteps.push('Rework the defective goods to resolve the failed AQL defect counts (create or link a fix ticket if needed).');
    }
    nextSteps.push('Start a new re-inspection round in the Final Inspection panel with a fix note once rework is complete.');
  } else if (inspectionResult === 'PASS') {
    if (round.fast) {
      nextSteps.push(`Review the fast-pass note (${checked} pieces checked in ${round.fast.seconds}s) before final sign-off.`);
    }
    nextSteps.push('Proceed with authorized shipping sign-off and Jira workflow transition according to your release process.');
  } else {
    nextSteps.push('Hold the shipment and ask a Jira administrator to inspect the unrecognized inspection result.');
  }

  return {
    shipmentKey: key,
    summary,
    supplier,
    inspectionEligible: decision.allow,
    inspectionResult,
    completion: { inspectedPieces: checked, sampleSize, percent },
    criticalDefects: counts.critical ?? 0,
    criticalLimit: limits.critical?.accept ?? 0,
    majorDefects: counts.major ?? 0,
    majorLimit: limits.major?.accept ?? null,
    minorDefects: counts.minor ?? 0,
    minorLimit: limits.minor?.accept ?? null,
    sealsIntact: intact,
    correctiveAction,
    reason,
    nextSteps,
    releaseDisclaimer: RELEASE_DISCLAIMER,
  };
}
