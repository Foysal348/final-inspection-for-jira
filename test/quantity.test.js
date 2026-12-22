import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractOrderQuantity } from '../src/core/quantity.js';
import { emptyState, startRound, setCartonDone, closeRound, sealsIntact, RuleError } from '../src/core/inspection.js';
import { shipmentReport } from '../src/core/insights.js';
import { detectSummaryQuantity } from '../src/panel.js';

test('extractOrderQuantity: "Order 2,400 polo shirts" extracts 2400 without partial fragments', () => {
  const res = extractOrderQuantity('Order 2,400 polo shirts');
  assert.equal(res.quantity, 2400);
  assert.equal(res.ambiguous, false);
});

test('extractOrderQuantity: "PO-2045: 2,400 polo shirts" extracts 2400 and ignores PO ID', () => {
  const res = extractOrderQuantity('PO-2045: 2,400 polo shirts');
  assert.equal(res.quantity, 2400);
  assert.equal(res.ambiguous, false);
});

test('extractOrderQuantity: "100 dozen shirts" falls back to manual entry (null)', () => {
  const res = extractOrderQuantity('100 dozen shirts');
  assert.equal(res.quantity, null);
  assert.equal(res.ambiguous, true);
});

test('extractOrderQuantity: "400 cartons x 6 pcs" falls back to manual entry (null)', () => {
  const res = extractOrderQuantity('400 cartons x 6 pcs');
  assert.equal(res.quantity, null);
  assert.equal(res.ambiguous, true);
});

test('extractOrderQuantity: "400 cartons × 6 pieces" falls back to manual entry (null)', () => {
  const res = extractOrderQuantity('400 cartons × 6 pieces');
  assert.equal(res.quantity, null);
  assert.equal(res.ambiguous, true);
});

test('extractOrderQuantity: "500 pcs and 700 blue shirts" returns null, ambiguous: true', () => {
  const res = extractOrderQuantity('500 pcs and 700 blue shirts');
  assert.equal(res.quantity, null);
  assert.equal(res.ambiguous, true);
});

test('extractOrderQuantity: "Qty: 2500, 400 cartons" extracts 2500 and ignores cartons', () => {
  const res = extractOrderQuantity('Qty: 2500, 400 cartons');
  assert.equal(res.quantity, 2500);
  assert.equal(res.ambiguous, false);
});

test('extractOrderQuantity: "Qty: 500 pcs" deduplicates overlapping matches on the same occurrence', () => {
  const res = extractOrderQuantity('Qty: 500 pcs');
  assert.equal(res.quantity, 500);
  assert.equal(res.ambiguous, false);
});

test('extractOrderQuantity: "500 shirts + 500 mugs" returns null, ambiguous: true', () => {
  const res = extractOrderQuantity('500 shirts + 500 mugs');
  assert.equal(res.quantity, null);
  assert.equal(res.ambiguous, true);
});

test('extractOrderQuantity: "500 red shirts and 500 blue shirts" returns null, ambiguous: true', () => {
  const res = extractOrderQuantity('500 red shirts and 500 blue shirts');
  assert.equal(res.quantity, null);
  assert.equal(res.ambiguous, true);
});

test('extractOrderQuantity: "500 pcs + 500 pcs" returns null, ambiguous: true', () => {
  const res = extractOrderQuantity('500 pcs + 500 pcs');
  assert.equal(res.quantity, null);
  assert.equal(res.ambiguous, true);
});

test('extractOrderQuantity detects other unambiguous summaries while ignoring POs, dates, prices, and cartons', () => {
  const cases = [
    ['Demo PO-2045: 2,400 polo shirts (try this one yourself)', 2400],
    ['Demo PO-2041: 3,000 denim jackets', 3000],
    ['Demo PO-2042: 1,200 ceramic mugs', 1200],
    ['Demo PO-2043: 5,000 cotton shirts', 5000],
    ['Demo PO-2044: 800 desk lamps', 800],
    ['2,500 pcs in 400 cartons (PO-8821, 2026-12-22)', 2500],
    ['Order #4500 - 1,200 units @ $15', 1200],
    ['Qty: 600 cotton hoodies (SHIP-11, 15 Dec 2026)', 600],
    ['2400pcs polo shirts, 60 ctns, 15kg, AQL 2.5', 2400],
  ];
  for (const [summary, expected] of cases) {
    const res = extractOrderQuantity(summary);
    assert.equal(res.quantity, expected, summary);
    assert.equal(res.ambiguous, false, summary);
  }
});

test('extractOrderQuantity returns null for PO-only, date-only, carton-only, and ambiguous summaries', () => {
  const none = [
    '',
    '   ',
    'PO-2045 shipment from Northwind',
    'Shipment 2026-12-22 — PO #9981',
    'Spring 2026 collection shipment',
    '15 Dec 2026 - INV-9001 - $2,400',
    '60 cartons from Northwind Apparel',
    'SKU-4020 Round 2 inspection',
  ];
  for (const summary of none) {
    const res = extractOrderQuantity(summary);
    assert.equal(res.quantity, null, summary);
  }

  const ambiguous = [
    '500 red shirts and 700 blue shirts',
    '1,000 pcs / 1,500 pcs assorted',
    '2,400 shirts, 1,200 shorts',
  ];
  for (const summary of ambiguous) {
    const res = extractOrderQuantity(summary);
    assert.equal(res.quantity, null, summary);
    assert.equal(res.ambiguous, true, summary);
  }
});

test('detectSummaryQuantity distinguishes detected, none, ambiguous, permission_denied, and unavailable', async () => {
  assert.deepEqual(
    await detectSummaryQuantity('1', async () => 'Order 2,400 polo shirts'),
    { status: 'detected', quantity: 2400, matchedText: '2,400 polo' },
  );
  assert.deepEqual(
    await detectSummaryQuantity('1', async () => 'PO-2045 shipment'),
    { status: 'none', quantity: null },
  );
  assert.deepEqual(
    await detectSummaryQuantity('1', async () => '500 pcs and 700 blue shirts'),
    { status: 'ambiguous', quantity: null },
  );
  const denied = await detectSummaryQuantity('1', async () => { throw new Error('Jira answered 403: Forbidden'); });
  assert.equal(denied.status, 'permission_denied');
  assert.equal(denied.quantity, null);
  assert.ok(denied.error);

  const unavailable = await detectSummaryQuantity('1', async () => { throw new Error('Jira answered 503: Service Unavailable'); });
  assert.equal(unavailable.status, 'unavailable');
  assert.equal(unavailable.quantity, null);
  assert.ok(unavailable.error);
});

test('startRound binds confirmation to exact detected and entered quantities (stale confirmation rejected)', () => {
  const setup = { supplier: 'Northwind Apparel', lotSize: 2500, cartonCount: 400, level: 'II', majorAql: 2.5, minorAql: 4.0 };

  // Bare boolean true is no longer accepted
  assert.throws(
    () => startRound(emptyState(), { setup, seed: 's', by: 'acct-1', at: '2026-12-22T09:00:00Z', detectedQuantity: 2400, confirmQuantityMismatch: true }),
    RuleError,
  );

  // Summary changed between form load (2400) and start (2600): stale confirmation rejected
  assert.throws(
    () => startRound(emptyState(), {
      setup, seed: 's', by: 'acct-1', at: '2026-12-22T09:00:00Z',
      detectedQuantity: 2600,
      confirmQuantityMismatch: { detectedQuantity: 2400, enteredQuantity: 2500 },
    }),
    RuleError,
  );

  // Changing entered quantity (2500 -> 2600) invalidates earlier confirmation
  assert.throws(
    () => startRound(emptyState(), {
      setup: { ...setup, lotSize: 2600 }, seed: 's', by: 'acct-1', at: '2026-12-22T09:00:00Z',
      detectedQuantity: 2400,
      confirmQuantityMismatch: { detectedQuantity: 2400, enteredQuantity: 2500 },
    }),
    RuleError,
  );
});

test('startRound enforces mismatch confirmation, records audit history, and seals discrepancy', () => {
  const s = emptyState();
  const setup = { supplier: 'Northwind Apparel', lotSize: 2500, cartonCount: 400, level: 'II', majorAql: 2.5, minorAql: 4.0 };

  // Without explicit confirmation, mismatch is refused
  assert.throws(
    () => startRound(s, { setup, seed: 'seed-1', by: 'acct-1', at: '2026-12-22T09:00:00Z', detectedQuantity: 2400, confirmQuantityMismatch: null }),
    RuleError,
  );
  assert.equal(s.rounds.length, 0);

  // With bound explicit confirmation, inspection starts and records audit details
  startRound(s, {
    setup, seed: 'seed-1', by: 'acct-1', at: '2026-12-22T09:00:00Z',
    detectedQuantity: 2400,
    confirmQuantityMismatch: { detectedQuantity: 2400, enteredQuantity: 2500 },
  });
  assert.equal(s.rounds.length, 1);
  assert.deepEqual(s.setup.quantityMismatch, {
    detectedQuantity: 2400,
    enteredQuantity: 2500,
    confirmedBy: 'acct-1',
    confirmedAt: '2026-12-22T09:00:00Z',
  });
  assert.deepEqual(s.rounds[0].quantityMismatch, s.setup.quantityMismatch);

  // Verify 2,500 pieces across 400 cartons selects 20/21 cartons and 125 sample pieces
  assert.equal(s.rounds[0].plan.sampleSize, 125);
  assert.ok(s.rounds[0].cartons.length >= 20 && s.rounds[0].cartons.length <= 21);
  assert.equal(s.rounds[0].cartons.reduce((sum, c) => sum + c.take, 0), 125);

  // Close and verify seal covers quantityMismatch
  s.rounds[0].cartons.forEach((c) => setCartonDone(s, { cartonId: c.id, done: true }));
  closeRound(s, { by: 'acct-1', at: '2026-12-22T09:15:00Z' });
  assert.equal(sealsIntact(s), true);

  // Rovo shipmentReport includes quantityMismatch
  const report = shipmentReport({ key: 'SHIP-11', summary: 'Demo PO-2045: 2,400 polo shirts', state: s });
  assert.deepEqual(report.quantityMismatch, s.setup.quantityMismatch);

  // Tampering with recorded discrepancy breaks the seal
  s.rounds[0].quantityMismatch.detectedQuantity = 2500;
  assert.equal(sealsIntact(s), false);
});

test('manual entry without detected quantity preserves normal workflow without mismatch record', () => {
  const s = emptyState();
  startRound(s, {
    setup: { supplier: 'Northwind Apparel', lotSize: 2500, cartonCount: 400 },
    seed: 'seed-2',
    by: 'acct-1',
    at: '2026-12-22T09:00:00Z',
    detectedQuantity: null,
  });
  assert.equal(s.setup.quantityMismatch, undefined);
  assert.equal(s.rounds[0].quantityMismatch, undefined);
});
