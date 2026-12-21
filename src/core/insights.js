// Counting for reports and for the Rovo agent. The agent explains these numbers; it never works them out.
import { gateDecision, inspectedPieces, lastRound } from './inspection.js';

export function shipmentReport({ key, summary, state }) {
  const round = lastRound(state);
  const decision = gateDecision(state);
  return {
    key, summary,
    supplier: state.setup?.supplier || null,
    orderQuantity: state.setup?.lotSize ?? null,
    canShip: decision.allow,
    whyBlocked: decision.reason ?? null,
    inspections: state.rounds.map((r) => ({
      number: r.no,
      result: r.result ?? 'still open',
      piecesToCheck: r.plan.sampleSize,
      piecesChecked: r.inspected ?? inspectedPieces(r),
      limits: Object.fromEntries(Object.entries(r.plan.limits).map(([s, l]) => [s, l.accept])),
      ...(r.counts && { defectivePieces: r.counts }),
      ...(r.fixNote && { fixedBefore: r.fixNote }),
      ...(r.fast && { checkedTooFast: `${r.inspected} pieces in ${r.fast.seconds} seconds. Reason given: ${r.fast.note}` }),
    })),
    defects: (round?.defects ?? []).slice(0, 50).map((d) => ({ type: d.type, severity: d.severity, piece: d.piece, carton: round.cartons.find((c) => d.piece >= c.first && d.piece <= c.last).id })),
  };
}

const tally = (map, key, label) => { const entry = map.get(key) ?? { label, count: 0 }; entry.count += 1; map.set(key, entry); return entry; };

export function defectPatterns(shipments, supplier) {
  const wanted = supplier?.trim().toLowerCase();
  const chosen = shipments.filter(({ state }) => state.rounds.length && (!wanted || state.setup.supplier?.toLowerCase().includes(wanted)));
  const types = new Map();
  const suppliers = new Map();
  for (const { key, state } of chosen) {
    const name = state.setup.supplier || 'No supplier recorded';
    const s = suppliers.get(name) ?? { supplier: name, shipments: 0, failedFirstInspection: 0, blockedNow: [] };
    s.shipments += 1;
    if (state.rounds[0].result === 'FAIL') s.failedFirstInspection += 1;
    if (!gateDecision(state).allow) s.blockedNow.push(key);
    suppliers.set(name, s);
    for (const d of state.rounds.flatMap((r) => r.defects)) {
      const entry = tally(types, d.type.trim().toLowerCase(), d.type.trim());
      (entry.in ??= new Set()).add(key);
    }
  }
  return {
    shipmentsCounted: chosen.length,
    suppliers: [...suppliers.values()].sort((a, b) => b.failedFirstInspection - a.failedFirstInspection),
    topDefects: [...types.values()].sort((a, b) => b.count - a.count).slice(0, 10).map((t) => ({ type: t.label, timesMarked: t.count, shipments: [...t.in] })),
    passedTooFast: chosen.filter(({ state }) => state.rounds.some((r) => r.fast)).map(({ key }) => key),
  };
}
