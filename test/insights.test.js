import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEMO, buildDemo } from '../src/core/demo.js';
import { blockedShipmentsReport, defectPatterns, shipmentReport } from '../src/core/insights.js';
import { emptyState, startRound, addPhoto, addDefect, removeDefect, RuleError } from '../src/core/inspection.js';

let n = 0;
const shipments = DEMO.map((demo, i) => ({ key: `SHIP-${i + 1}`, summary: demo.summary, state: buildDemo(demo, { photo: demo.photo && { id: 'p', sha256: `h${i}`, dhash: null }, by: 'me', now: Date.UTC(2026, 11, 18), newId: () => `id${n += 1}` }) }));

test('demo shipments show one of each situation', () => {
  const reports = shipments.map(shipmentReport);
  assert.deepEqual(reports.map((r) => r.canShip), [false, true, true, false, false]);
  assert.match(reports[0].whyBlocked, /8 major \(limit 7\)/);
  assert.match(reports[3].whyBlocked, /still open/);
  assert.equal(reports[2].inspections.length, 2);
  assert.equal(reports[2].inspections[0].defects.length, 12);
  assert.ok(reports.every((r) => r.sealsIntact));
  assert.ok(reports.every((r) => r.inspections.every((i) => !i.checkedTooFast)));
});

test('defect patterns count across shipments, normalize suppliers, and include severity', () => {
  const all = defectPatterns(shipments);
  assert.equal(all.shipmentsCounted, 4);
  assert.deepEqual(all.topDefects[0], { type: 'Open seam', timesMarked: 15, bySeverity: { critical: 0, major: 15, minor: 0 }, shipments: ['SHIP-1', 'SHIP-3'] });
  assert.deepEqual(all.suppliers[0], { supplier: 'Northwind Apparel', shipments: 2, failedFirstInspection: 2, totalFailedRounds: 2, blockedNow: ['SHIP-1'] });
  assert.deepEqual(all.tamperedShipments, []);
  assert.equal(defectPatterns(shipments, 'lumen').shipmentsCounted, 1);
  assert.equal(defectPatterns([], 'x').shipmentsCounted, 0);

  // Case-insensitive supplier grouping
  const mixed = structuredClone(shipments[0]);
  mixed.key = 'SHIP-99';
  mixed.state.setup.supplier = 'northwind apparel';
  const grouped = defectPatterns([shipments[0], mixed]);
  assert.equal(grouped.suppliers.length, 1);
  assert.equal(grouped.suppliers[0].shipments, 2);
});

test('blockedShipmentsReport prioritizes tampered, then failed, then in-progress', () => {
  const tampered = structuredClone(shipments[1]);
  tampered.key = 'SHIP-9';
  tampered.state.rounds[0].counts.major = 99;
  const report = blockedShipmentsReport([...shipments, tampered]);
  assert.equal(report.blockedCount, 3);
  assert.deepEqual(report.shipments.map((s) => [s.key, s.status]), [
    ['SHIP-9', 'TAMPERED'],
    ['SHIP-1', 'FAIL'],
    ['SHIP-4', 'IN_PROGRESS'],
  ]);
});

test('major AQL cannot be looser than minor AQL and removal cap protects audit trail', () => {
  const s = emptyState();
  assert.throws(() => startRound(s, { setup: { lotSize: 100, cartonCount: 5, majorAql: 4.0, minorAql: 2.5 }, seed: 's', by: 'u', at: '2026-12-18T00:00:00Z' }), RuleError);
  startRound(s, { setup: { lotSize: 100, cartonCount: 5, majorAql: 2.5, minorAql: 4.0 }, seed: 's', by: 'u', at: '2026-12-18T00:00:00Z' });
  addPhoto(s, { id: 'p1', sha256: 'abc', dhash: null, by: 'u', at: '2026-12-18T00:01:00Z' });
  for (let i = 0; i < 100; i += 1) {
    addDefect(s, { id: `d${i}`, photoId: 'p1', x: 0.5, y: 0.5, piece: 1, severity: 'minor', type: 'Loose thread', by: 'u', at: '2026-12-18T00:02:00Z' });
    removeDefect(s, { id: `d${i}`, by: 'u', at: '2026-12-18T00:02:01Z' });
  }
  addDefect(s, { id: 'd100', photoId: 'p1', x: 0.5, y: 0.5, piece: 1, severity: 'minor', type: 'Loose thread', by: 'u', at: '2026-12-18T00:02:02Z' });
  assert.throws(() => removeDefect(s, { id: 'd100', by: 'u', at: '2026-12-18T00:02:03Z' }), RuleError);
});
