import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEMO, buildDemo } from '../src/core/demo.js';
import { buildDashboardData, csvCell, filterByGlobalCriteria, buildQualityTrend, queryShipments, summarizeFilteredShipments } from '../src/core/dashboard.js';
import { emptyState, startRound, setCartonDone, closeRound } from '../src/core/inspection.js';

let seq = 0;
const baseShipments = DEMO.map((demo, i) => ({
  issueId: String(100 + i),
  key: `SHIP-${i + 1}`,
  summary: demo.summary,
  projectKey: 'SHIP',
  state: buildDemo(demo, {
    photo: demo.photo && { id: `p${i}`, sha256: `h${i}`, dhash: null },
    by: 'inspector-1',
    now: Date.UTC(2026, 11, 22),
    newId: () => `id-${seq += 1}`,
  }),
}));

test('buildDashboardData computes KPIs, supplier risk, pareto defects, gallery, and alerts', () => {
  const withMismatch = emptyState();
  startRound(withMismatch, {
    setup: { supplier: 'northwind apparel', lotSize: 2500, cartonCount: 400 },
    seed: 'dash-1',
    by: 'acct-9',
    at: '2026-12-22T09:00:00Z',
    detectedQuantity: 2400,
    confirmQuantityMismatch: { detectedQuantity: 2400, enteredQuantity: 2500 },
  });
  withMismatch.rounds[0].cartons.forEach((c) => setCartonDone(withMismatch, { cartonId: c.id, done: true }));
  closeRound(withMismatch, { by: 'acct-9', at: '2026-12-22T09:20:00Z' });

  const data = buildDashboardData([
    ...baseShipments,
    { issueId: '199', key: 'SHIP-9', summary: 'Demo PO-2046: 2,400 hoodies', projectKey: 'SHIP', state: withMismatch },
  ]);

  // 4 inspected demos + 1 mismatch shipment = 5 (unstarted SHIP-5 excluded)
  assert.equal(data.kpis.totalShipments, 5);
  assert.equal(data.kpis.passedCount, 3);
  assert.equal(data.kpis.failedCount, 1);
  assert.equal(data.kpis.inProgressCount, 1);
  assert.equal(data.kpis.blockedCount, 2);
  assert.equal(data.kpis.quantityMismatchCount, 1);

  // Case-insensitive supplier grouping merges "Northwind Apparel" + "northwind apparel"
  const northwind = data.suppliers.find((s) => s.supplier === 'Northwind Apparel');
  assert.ok(northwind);
  assert.equal(northwind.shipments, 3);
  assert.equal(northwind.riskLevel, 'HIGH');
  assert.equal(northwind.quantityMismatches, 1);

  // Top recurring defect
  assert.equal(data.topDefects[0].type, 'Open seam');
  assert.equal(data.topDefects[0].count, 15);

  // Gallery contains photos from SHIP-1 and SHIP-3
  assert.equal(data.gallery.length, 2);
  assert.ok(data.gallery.every((g) => g.defects.length > 0));

  // Alerts include the confirmed quantity mismatch
  assert.equal(data.alerts.length, 1);
  assert.equal(data.alerts[0].type, 'QUANTITY_MISMATCH');
  assert.equal(data.alerts[0].key, 'SHIP-9');
});

test('csvCell neutralizes spreadsheet formula injection and escapes quotes/commas', () => {
  assert.equal(csvCell('=SUM(A1:A5)'), "'=SUM(A1:A5)");
  assert.equal(csvCell('+cmd'), "'+cmd");
  assert.equal(csvCell('-100'), "'-100");
  assert.equal(csvCell('@evil'), "'@evil");
  assert.equal(csvCell('Shirts, "Blue"'), '"Shirts, ""Blue"""');
  assert.equal(csvCell('Normal text'), 'Normal text');
});

test('filterByGlobalCriteria filters accurately by dateRange, custom dates, project, and supplier', () => {
  const now = Date.UTC(2026, 11, 22);
  const rows = [
    { key: 'SHIP-1', projectKey: 'SHIP', supplier: 'Northwind Apparel', updatedAt: '2026-12-20T10:00:00Z' },
    { key: 'GAR-1', projectKey: 'GAR', supplier: 'Atlas Knitwear', updatedAt: '2026-12-01T10:00:00Z' },
    { key: 'ELEC-1', projectKey: 'ELEC', supplier: 'Lumen Works', updatedAt: '2026-10-05T10:00:00Z' },
  ];
  assert.equal(filterByGlobalCriteria(rows, { dateRange: '7d', now }).length, 1);
  assert.equal(filterByGlobalCriteria(rows, { dateRange: '30d', now }).length, 2);
  assert.equal(filterByGlobalCriteria(rows, { dateRange: '90d', now }).length, 3);
  assert.equal(filterByGlobalCriteria(rows, { dateRange: 'custom', customFrom: '2026-12-01', customTo: '2026-12-10' }).length, 1);
  assert.equal(filterByGlobalCriteria(rows, { project: 'GAR' }).map((r) => r.key).join(','), 'GAR-1');
  assert.equal(filterByGlobalCriteria(rows, { supplier: 'Lumen Works' }).map((r) => r.key).join(','), 'ELEC-1');
});

test('queryShipments supports search, status filter, sorting, and pagination', () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({
    key: `SHIP-${i + 1}`,
    summary: `Order ${i + 1}`,
    supplier: i % 2 === 0 ? 'Northwind Apparel' : 'Blue Kiln Ceramics',
    projectKey: 'SHIP',
    status: i % 3 === 0 ? 'FAIL' : 'PASS',
    canShip: i % 3 !== 0,
    sampleSize: 80,
    inspectedPieces: i % 3 === 0 ? 40 : 80,
    defectsCount: i,
    updatedAt: `2026-12-${String((i % 20) + 1).padStart(2, '0')}T10:00:00Z`,
  }));

  const p1 = queryShipments(rows, { page: 1, pageSize: 10, sortBy: 'defects', sortDir: 'desc' });
  assert.equal(p1.totalItems, 25);
  assert.equal(p1.totalPages, 3);
  assert.equal(p1.items.length, 10);
  assert.equal(p1.items[0].defectsCount, 24);

  const p3 = queryShipments(rows, { page: 3, pageSize: 10, sortBy: 'defects', sortDir: 'desc' });
  assert.equal(p3.items.length, 5);

  const blocked = queryShipments(rows, { status: 'BLOCKED', pageSize: 50 });
  assert.ok(blocked.items.every((r) => !r.canShip));
});

test('buildQualityTrend groups real closed dates without fabricating missing days', () => {
  const trend = buildQualityTrend([
    { status: 'PASS', updatedAt: '2026-12-10T12:00:00Z', totalDefectsAllRounds: 1 },
    { status: 'FAIL', updatedAt: '2026-12-10T16:00:00Z', totalDefectsAllRounds: 9 },
    { status: 'PASS', updatedAt: '2026-12-15T10:00:00Z', totalDefectsAllRounds: 0 },
  ]);
  assert.equal(trend.length, 2);
  assert.deepEqual(trend[0], { date: '2026-12-10', total: 2, passed: 1, failed: 1, inProgress: 0, defects: 10, passRate: 50 });
  assert.deepEqual(trend[1], { date: '2026-12-15', total: 1, passed: 1, failed: 0, inProgress: 0, defects: 0, passRate: 100 });
});

test('summarizeFilteredShipments re-aggregates KPIs and notes limited supplier samples', () => {
  const full = buildDashboardData(baseShipments);
  const onlyBlueKiln = full.shipments.filter((s) => s.supplier === 'Blue Kiln Ceramics');
  const sub = summarizeFilteredShipments(onlyBlueKiln, full.gallery, full.alerts);
  assert.equal(sub.kpis.totalShipments, 1);
  assert.equal(sub.kpis.passedCount, 1);
  assert.equal(sub.suppliers.length, 1);
  assert.match(sub.suppliers[0].riskReason, /Limited sample/);
});
