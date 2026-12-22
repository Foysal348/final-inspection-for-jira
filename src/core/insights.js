// Counting for reports and for the Rovo agent. The agent explains these numbers; it never works them out.
import { gateDecision, inspectedPieces, judgeRound, lastRound, sealsIntact } from './inspection.js';

const mapDefects = (round, limit) => (round?.defects ?? []).slice(0, limit).map((d) => ({
  type: d.type,
  severity: d.severity,
  piece: d.piece,
  carton: round.cartons.find((c) => d.piece >= c.first && d.piece <= c.last)?.id ?? null,
}));

export function shipmentReport({ key, summary, state }) {
  const round = lastRound(state);
  const decision = gateDecision(state);
  return {
    key, summary,
    supplier: state.setup?.supplier || null,
    orderQuantity: state.setup?.lotSize ?? null,
    ...(state.setup?.quantityMismatch && { quantityMismatch: state.setup.quantityMismatch }),
    canShip: decision.allow,
    whyBlocked: decision.reason ?? null,
    sealsIntact: sealsIntact(state),
    inspections: state.rounds.map((r) => ({
      number: r.no,
      result: r.result ?? 'still open',
      piecesToCheck: r.plan.sampleSize,
      piecesChecked: r.inspected ?? inspectedPieces(r),
      limits: Object.fromEntries(Object.entries(r.plan.limits).map(([s, l]) => [s, l.accept])),
      defectivePieces: r.counts ?? judgeRound(r).counts,
      totalDefects: r.defects.length,
      ...(r.fixNote && { fixedBefore: r.fixNote }),
      ...(state.fixes?.[r.no] && { fixTicket: state.fixes[r.no].key }),
      ...(r.removed?.length && { removedDefectsCount: r.removed.length }),
      ...(r.fast && { checkedTooFast: { pieces: r.inspected, seconds: r.fast.seconds, reasonGiven: r.fast.note } }),
      defects: mapDefects(r, 25),
    })),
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
  const chosen = shipments.filter(({ state }) => state.rounds.length && (!wanted || state.setup.supplier?.toLowerCase().includes(wanted)));
  const types = new Map();
  const suppliers = new Map();
  for (const { key, state } of chosen) {
    const name = (state.setup.supplier || 'No supplier recorded').trim();
    const sKey = name.toLowerCase();
    const s = suppliers.get(sKey) ?? { supplier: name, shipments: 0, failedFirstInspection: 0, totalFailedRounds: 0, blockedNow: [] };
    s.shipments += 1;
    if (state.rounds[0].result === 'FAIL') s.failedFirstInspection += 1;
    s.totalFailedRounds += state.rounds.filter((r) => r.result === 'FAIL').length;
    if (!gateDecision(state).allow) s.blockedNow.push(key);
    suppliers.set(sKey, s);
    for (const d of state.rounds.flatMap((r) => r.defects)) {
      const entry = tally(types, d.type.trim().toLowerCase(), d.type.trim());
      if (d.severity in entry.bySeverity) entry.bySeverity[d.severity] += 1;
      (entry.in ??= new Set()).add(key);
    }
  }
  return {
    shipmentsCounted: chosen.length,
    suppliers: [...suppliers.values()].sort((a, b) => b.failedFirstInspection - a.failedFirstInspection || b.totalFailedRounds - a.totalFailedRounds),
    topDefects: [...types.values()].sort((a, b) => b.count - a.count).slice(0, 10).map((t) => ({ type: t.label, timesMarked: t.count, bySeverity: t.bySeverity, shipments: [...t.in] })),
    passedTooFast: chosen.filter(({ state }) => state.rounds.some((r) => r.fast)).map(({ key }) => key),
    tamperedShipments: chosen.filter(({ state }) => !sealsIntact(state)).map(({ key }) => key),
  };
}

const BLOCK_ORDER = { TAMPERED: 0, FAIL: 1, IN_PROGRESS: 2 };
export function blockedShipmentsReport(shipments) {
  const blocked = [];
  for (const { key, summary, state } of shipments) {
    if (!state.rounds.length) continue;
    const decision = gateDecision(state);
    if (decision.allow) continue;
    const round = lastRound(state);
    const status = !sealsIntact(state) ? 'TAMPERED' : round.result === 'FAIL' ? 'FAIL' : 'IN_PROGRESS';
    blocked.push({
      key,
      summary: summary ?? null,
      supplier: state.setup?.supplier || null,
      status,
      reason: decision.reason,
      fixTicket: state.fixes?.[round.no]?.key ?? null,
    });
  }
  blocked.sort((a, b) => (BLOCK_ORDER[a.status] ?? 9) - (BLOCK_ORDER[b.status] ?? 9) || a.key.localeCompare(b.key));
  return { blockedCount: blocked.length, shipments: blocked.slice(0, 50) };
}
