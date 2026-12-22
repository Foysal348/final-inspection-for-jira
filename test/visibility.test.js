import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDashboardData } from '../src/core/dashboard.js';
import { emptyState, startRound, addPhoto, addDefect, setCartonDone, closeRound } from '../src/core/inspection.js';
import { collectFixTicketIds, filterVisibleFixKeys } from '../src/visibility.js';

function makeFailedShipment({ issueId, key, supplier, fixTickets = {} }) {
  const state = emptyState();
  startRound(state, {
    setup: { supplier, lotSize: 100, cartonCount: 5, majorAql: 2.5, minorAql: 4.0 },
    seed: `seed-${key}-1`,
    by: 'inspector-1',
    at: '2026-12-20T09:00:00Z',
  });
  addPhoto(state, { id: `p-${key}-1`, sha256: `sha-${key}-1`, dhash: null, by: 'inspector-1', at: '2026-12-20T09:05:00Z' });
  // One critical defect fails the round immediately under ISO 2859-1 (Ac=0).
  addDefect(state, {
    id: `d-${key}-1`,
    photoId: `p-${key}-1`,
    x: 0.4,
    y: 0.5,
    piece: 1,
    severity: 'critical',
    type: 'Broken needle',
    by: 'inspector-1',
    at: '2026-12-20T09:06:00Z',
  });
  state.rounds[0].cartons.forEach((c) => setCartonDone(state, { cartonId: c.id, done: true }));
  closeRound(state, { by: 'inspector-1', at: '2026-12-20T09:20:00Z' });

  if (fixTickets[2]) {
    startRound(state, {
      setup: { supplier, lotSize: 100, cartonCount: 5, majorAql: 2.5, minorAql: 4.0 },
      fixNote: 'Reworked goods',
      seed: `seed-${key}-2`,
      by: 'inspector-1',
      at: '2026-12-21T09:00:00Z',
    });
    addPhoto(state, { id: `p-${key}-2`, sha256: `sha-${key}-2`, dhash: null, by: 'inspector-1', at: '2026-12-21T09:05:00Z' });
    addDefect(state, {
      id: `d-${key}-2`,
      photoId: `p-${key}-2`,
      x: 0.5,
      y: 0.5,
      piece: 1,
      severity: 'critical',
      type: 'Broken needle',
      by: 'inspector-1',
      at: '2026-12-21T09:06:00Z',
    });
    state.rounds[1].cartons.forEach((c) => setCartonDone(state, { cartonId: c.id, done: true }));
    closeRound(state, { by: 'inspector-1', at: '2026-12-21T09:20:00Z' });
  }

  state.fixes = { ...fixTickets };
  return { issueId, key, summary: `Shipment ${key}`, projectKey: 'SHIP', state };
}

test('collectFixTicketIds deduplicates IDs and handles empty or malformed inputs', () => {
  assert.deepEqual(collectFixTicketIds([]), []);
  assert.deepEqual(collectFixTicketIds(null), []);
  assert.deepEqual(collectFixTicketIds([{}, { state: null }, { state: { fixes: null } }]), []);

  const ids = collectFixTicketIds([
    { state: { fixes: { 1: { id: '2001', key: 'FIX-1' }, 2: { id: 2002, key: 'FIX-2' } } } },
    { state: { fixes: { 1: { id: ' 2001 ', key: 'FIX-1' }, 2: { key: 'fix-3' }, 3: {} } } },
  ]);
  assert.deepEqual(ids, ['2001', '2002', 'FIX-3']);
});

test('filterVisibleFixKeys batches in chunks of 100 and returns only accessible keys', async () => {
  const fixIds = Array.from({ length: 205 }, (_, i) => String(10000 + i));
  const seenBatches = [];
  const result = await filterVisibleFixKeys(fixIds, async (batch) => {
    seenBatches.push(batch.length);
    return {
      issues: batch
        .filter((_, idx) => idx === 0)
        .map((id) => ({ id, key: `FIX-${id}` })),
    };
  });

  assert.deepEqual(seenBatches, [100, 100, 5]);
  assert.equal(result.lookupFailed, false);
  assert.deepEqual([...result.visibleKeys], ['FIX-10000', 'FIX-10100', 'FIX-10200']);
});

test('filterVisibleFixKeys skips API calls when fixIds is empty', async () => {
  let called = false;
  const result = await filterVisibleFixKeys([], async () => {
    called = true;
    return { issues: [] };
  });
  assert.equal(called, false);
  assert.equal(result.lookupFailed, false);
  assert.equal(result.visibleKeys.size, 0);
});

test('filterVisibleFixKeys fails closed when Jira permission or API lookup throws', async () => {
  const originalError = console.error;
  console.error = () => {};
  try {
    const res1 = await filterVisibleFixKeys(['2001', '2002'], async () => {
      throw new Error('Jira answered 403: Forbidden');
    });
    assert.equal(res1.lookupFailed, true);
    assert.equal(res1.visibleKeys.size, 0);

    // Partial failure across batches also fails closed so no restricted keys leak.
    const ids = Array.from({ length: 150 }, (_, i) => String(3000 + i));
    let call = 0;
    const res2 = await filterVisibleFixKeys(ids, async (batch) => {
      call += 1;
      if (call === 2) throw new Error('Jira answered 503: Service Unavailable');
      return { issues: batch.map((id) => ({ id, key: `FIX-${id}` })) };
    });
    assert.equal(res2.lookupFailed, true);
    assert.equal(res2.visibleKeys.size, 0);
  } finally {
    console.error = originalError;
  }
});

test('buildDashboardData omits restricted fix tickets across shipments, rounds, and inspections', () => {
  const restricted = makeFailedShipment({
    issueId: '101',
    key: 'SHIP-1',
    supplier: 'Northwind Apparel',
    fixTickets: {
      1: { id: '9001', key: 'SEC-11' },
      2: { id: '9002', key: 'SEC-12' },
    },
  });

  // Fail-closed empty Set hides every restricted fix ticket.
  const hidden = buildDashboardData([restricted], { visibleFixKeys: new Set() });
  assert.equal(hidden.shipments[0].fixTicket, null);
  assert.deepEqual(hidden.shipments[0].rounds.map((r) => r.fixTicket), [null, null]);
  assert.deepEqual(hidden.inspections.map((i) => i.fixTicket), [null, null]);

  // Backward compatibility: omitting visibleFixKeys keeps fix tickets intact.
  const unfiltered = buildDashboardData([restricted]);
  assert.equal(unfiltered.shipments[0].fixTicket, 'SEC-12');
  assert.deepEqual(unfiltered.shipments[0].rounds.map((r) => r.fixTicket), ['SEC-11', 'SEC-12']);
  assert.deepEqual(unfiltered.inspections.map((i) => i.fixTicket), ['SEC-12', 'SEC-11']);
});

test('buildDashboardData handles mixed fix-ticket visibility in the same dataset', () => {
  const shipmentA = makeFailedShipment({
    issueId: '201',
    key: 'SHIP-10',
    supplier: 'Northwind Apparel',
    fixTickets: {
      1: { id: '8001', key: 'FIX-101' },
      2: { id: '8002', key: 'SEC-202' },
    },
  });
  const shipmentB = makeFailedShipment({
    issueId: '202',
    key: 'SHIP-11',
    supplier: 'Atlas Knitwear',
    fixTickets: {
      1: { id: '8003', key: 'FIX-103' },
    },
  });

  const data = buildDashboardData([shipmentA, shipmentB], {
    visibleFixKeys: new Set(['FIX-101', 'FIX-103']),
  });

  const sA = data.shipments.find((s) => s.key === 'SHIP-10');
  const sB = data.shipments.find((s) => s.key === 'SHIP-11');

  // Shipment A: latest round (2) is restricted -> shipment fixTicket is null; round 1 visible, round 2 hidden.
  assert.equal(sA.fixTicket, null);
  assert.deepEqual(sA.rounds.map((r) => [r.no, r.fixTicket]), [[1, 'FIX-101'], [2, null]]);

  // Shipment B: round 1 is accessible -> shown on shipment, round, and inspection.
  assert.equal(sB.fixTicket, 'FIX-103');
  assert.deepEqual(sB.rounds.map((r) => [r.no, r.fixTicket]), [[1, 'FIX-103']]);

  const inspByKeyRound = new Map(data.inspections.map((i) => [`${i.key}#${i.roundNo}`, i.fixTicket]));
  assert.equal(inspByKeyRound.get('SHIP-10#1'), 'FIX-101');
  assert.equal(inspByKeyRound.get('SHIP-10#2'), null);
  assert.equal(inspByKeyRound.get('SHIP-11#1'), 'FIX-103');
});
