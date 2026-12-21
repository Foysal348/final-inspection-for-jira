import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEMO, buildDemo } from '../src/core/demo.js';
import { defectPatterns, shipmentReport } from '../src/core/insights.js';

let n = 0;
const shipments = DEMO.map((demo, i) => ({ key: `SHIP-${i + 1}`, summary: demo.summary, state: buildDemo(demo, { photo: demo.photo && { id: 'p', sha256: `h${i}`, dhash: null }, by: 'me', now: Date.UTC(2026, 11, 18), newId: () => `id${n += 1}` }) }));

test('demo shipments show one of each situation', () => {
  const reports = shipments.map(shipmentReport);
  assert.deepEqual(reports.map((r) => r.canShip), [false, true, true, false, false]);
  assert.match(reports[0].whyBlocked, /8 major \(limit 7\)/);
  assert.match(reports[3].whyBlocked, /still open/);
  assert.equal(reports[2].inspections.length, 2);
  assert.ok(reports.every((r) => r.inspections.every((i) => !i.checkedTooFast)));
});

test('defect patterns count across shipments and by supplier', () => {
  const all = defectPatterns(shipments);
  assert.equal(all.shipmentsCounted, 4);
  assert.deepEqual(all.topDefects[0], { type: 'Open seam', timesMarked: 15, shipments: ['SHIP-1', 'SHIP-3'] });
  assert.deepEqual(all.suppliers[0], { supplier: 'Northwind Apparel', shipments: 2, failedFirstInspection: 2, blockedNow: ['SHIP-1'] });
  assert.equal(defectPatterns(shipments, 'lumen').shipmentsCounted, 1);
  assert.equal(defectPatterns([], 'x').shipmentsCounted, 0);
});
