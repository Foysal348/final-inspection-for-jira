import test from 'node:test';
import assert from 'node:assert/strict';
import { validate, createValidator } from '../src/gate.js';
import { emptyState, startRound, setCartonDone, addPhoto, addDefect, closeRound } from '../src/core/inspection.js';

function makeCompletedState({ fail = false } = {}) {
  const state = emptyState();
  startRound(state, {
    setup: { supplier: 'Northwind Apparel', lotSize: 100, cartonCount: 10, level: 'II', majorAql: 2.5, minorAql: 4.0 },
    seed: 'gate-test-seed',
    by: 'u1',
    at: '2026-12-20T00:00:00Z',
  });
  const round = state.rounds[0];
  for (const c of round.cartons) setCartonDone(state, { cartonId: c.id, done: true });
  if (fail) {
    addPhoto(state, { id: 'p1', sha256: 'a'.repeat(64), dhash: '0'.repeat(16), by: 'u1', at: '2026-12-20T00:05:00Z' });
    addDefect(state, { id: 'd1', photoId: 'p1', x: 0.5, y: 0.5, piece: 1, severity: 'critical', type: 'Broken needle', by: 'u1', at: '2026-12-20T00:05:01Z' });
  }
  closeRound(state, { by: 'u1', at: '2026-12-20T01:00:00Z' });
  return state;
}

test('gate fails closed on missing issue', async () => {
  const res = await validate({});
  assert.equal(res.result, false);
  assert.match(res.errorMessage, /could not be identified/i);
});

test('gate fails closed on missing issue ID', async () => {
  const res = await validate({ issue: {} });
  assert.equal(res.result, false);
  assert.match(res.errorMessage, /could not be identified/i);
});

test('gate fails closed on invalid issue context', async () => {
  for (const bad of [null, undefined, 'bad', { issue: null }, { issue: 'SHIP-1' }, { issue: { id: '' } }, { issue: { id: '   ' } }, { issue: { id: 0 } }, { issue: { id: -5 } }, { issue: { id: {} } }, { issue: {}, transition: { from: { id: '1' }, to: { id: '2' } } }]) {
    const res = await validate(bad);
    assert.equal(res.result, false, `expected fail-closed for ${JSON.stringify(bad)}`);
    assert.ok(res.errorMessage);
  }
});

test('gate allows legitimate Jira initial create transition without persisted issue ID', async () => {
  const res = await validate({ issue: {}, transition: { to: { id: '10000' } } });
  assert.deepEqual(res, { result: true });
});

test('gate allows valid passing shipment', async () => {
  const passing = makeCompletedState({ fail: false });
  const run = createValidator({
    readState: async () => passing,
    checkFixTicket: async () => false,
  });
  const res = await run({ issue: { id: '10001', key: 'SHIP-8' } });
  assert.deepEqual(res, { result: true });
});

test('gate blocks failed shipment with AQL reason', async () => {
  const failed = makeCompletedState({ fail: true });
  const run = createValidator({
    readState: async () => failed,
    checkFixTicket: async () => false,
  });
  const res = await run({ issue: { id: '10002', key: 'SHIP-6' } });
  assert.equal(res.result, false);
  assert.match(res.errorMessage, /Final inspection failed/i);
});

test('gate blocks incomplete inspection', async () => {
  const open = emptyState();
  startRound(open, {
    setup: { supplier: 'Northwind Apparel', lotSize: 100, cartonCount: 10 },
    seed: 'gate-open-seed',
    by: 'u1',
    at: '2026-12-20T00:00:00Z',
  });
  const run = createValidator({
    readState: async () => open,
    checkFixTicket: async () => false,
  });
  const res = await run({ issue: { id: '10003', key: 'SHIP-10' } });
  assert.equal(res.result, false);
  assert.match(res.errorMessage, /still open/i);
});

test('gate preserves authorized corrective-action fix ticket exemption only when uninspected', async () => {
  const runEmpty = createValidator({
    readState: async () => emptyState(),
    checkFixTicket: async (id) => id === '20001',
  });
  assert.deepEqual(await runEmpty({ issue: { id: '20001', key: 'SHIP-99' } }), { result: true });
  // Non-fix uninspected shipment stays blocked
  const blocked = await runEmpty({ issue: { id: '20002', key: 'SHIP-11' } });
  assert.equal(blocked.result, false);

  // A fix ticket that HAS its own failed inspection is NO LONGER exempt
  const runInspectedFix = createValidator({
    readState: async () => makeCompletedState({ fail: true }),
    checkFixTicket: async () => true,
  });
  const inspectedFixRes = await runInspectedFix({ issue: { id: '20001', key: 'SHIP-99' } });
  assert.equal(inspectedFixRes.result, false);
});

test('gate fails closed on storage read failure', async () => {
  const run = createValidator({
    readState: async () => { throw new Error('KVS timeout'); },
    checkFixTicket: async () => false,
  });
  const res = await run({ issue: { id: '10004', key: 'SHIP-12' } });
  assert.equal(res.result, false);
  assert.match(res.errorMessage, /could not be read/i);
});
