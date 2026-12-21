import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as r from '../src/core/inspection.js';

const meta = { by: 'u1', at: '2026-12-17T00:00:00Z' };
const setup = { lotSize: 3000, cartonCount: 60 };
const photo = (n) => ({ id: `p${n}`, sha256: `hash${n}`, dhash: null, ...meta });
function started() {
  const s = r.emptyState();
  r.startRound(s, { setup, seed: 'a', ...meta });
  r.addPhoto(s, photo(1));
  return s;
}
const mark = (s, piece, severity = 'major') => r.addDefect(s, { id: `d${piece}${severity}`, photoId: 'p1', x: 0.5, y: 0.5, piece, severity, type: 'Stain', ...meta });
const later = { by: 'u1', at: '2026-12-17T01:00:00Z' };
const checkAll = (s) => r.lastRound(s).cartons.forEach((c) => r.setCartonDone(s, { cartonId: c.id, done: true }));

test('sample pieces are numbered 1..125 across the drawn cartons', () => {
  const { cartons, plan } = r.lastRound(started());
  assert.equal(plan.sampleSize, 125);
  assert.equal(cartons[0].first, 1);
  assert.equal(cartons.at(-1).last, 125);
});

test('gate: none, open, pass', () => {
  assert.match(r.gateDecision(r.emptyState()).reason, /no final inspection/);
  const s = started();
  assert.match(r.gateDecision(s).reason, /0 of 125/);
  assert.throws(() => r.closeRound(s, meta), /125 pieces are still unchecked/);
  for (let i = 1; i <= 7; i += 1) mark(s, i);
  checkAll(s);
  r.closeRound(s, later);
  assert.deepEqual(r.gateDecision(s), { allow: true });
  assert.throws(() => mark(s, 9), /no open inspection/);
  assert.throws(() => r.startRound(s, { fixNote: 'again please', seed: 'b', ...meta }), /already passed/);
});

test('fail blocks, re-inspection needs a fix note, then releases', () => {
  const s = started();
  for (let i = 1; i <= 8; i += 1) mark(s, i);
  r.closeRound(s, meta);
  assert.match(r.gateDecision(s).reason, /8 major \(limit 7\)/);
  assert.throws(() => r.startRound(s, { seed: 'b', ...meta }), /what was fixed/);
  r.startRound(s, { setup: { lotSize: 10, cartonCount: 1 }, fixNote: 'Resewn all collars', seed: 'b', ...meta });
  assert.equal(r.lastRound(s).plan.sampleSize, 125, 'quantity cannot be shrunk');
  assert.throws(() => r.addPhoto(s, { ...photo(1), id: 'p9' }), /already used/);
  checkAll(s);
  r.closeRound(s, later);
  assert.equal(r.gateDecision(s).allow, true);
  s.rounds[0].defects.pop();
  assert.match(r.gateDecision(s).reason, /changed after it was closed/);
});

test('seals survive a JSON round trip', () => {
  const s = started();
  mark(s, 1, 'critical');
  r.closeRound(s, meta);
  assert.equal(r.sealsIntact(JSON.parse(JSON.stringify(s))), true);
});

test('a pass that was too fast needs a reason, which is sealed', () => {
  const s = started();
  checkAll(s);
  const quick = { by: 'u1', at: '2026-12-17T00:00:40Z' };
  assert.throws(() => r.closeRound(s, quick), /125 pieces in 40 seconds is too fast/);
  r.closeRound(s, { ...quick, paceNote: 'Four inspectors worked together' });
  assert.equal(r.gateDecision(s).allow, true);
  s.rounds[0].fast.note = 'nothing to see';
  assert.equal(r.sealsIntact(s), false);
});

test('a removed defect stays in the sealed report, and tampering with it breaks the seal', () => {
  const s = started();
  for (let i = 1; i <= 8; i += 1) mark(s, i);
  r.removeDefect(s, { id: 'd8major', ...later });
  const round = r.lastRound(s);
  assert.equal(round.defects.length, 7);
  assert.deepEqual(round.removed.map((d) => [d.piece, d.removedBy]), [[8, 'u1']]);
  checkAll(s);
  r.closeRound(s, { paceNote: 'Several inspectors worked together', ...later });
  assert.equal(r.gateDecision(s).allow, true);
  round.removed = [];
  assert.match(r.gateDecision(s).reason, /changed after it was closed/);
});

test('re-inspection stops after the round limit', () => {
  const s = r.emptyState();
  for (let n = 0; n < r.MAX_ROUNDS; n += 1) {
    r.startRound(s, { setup, seed: `s${n}`, fixNote: 'Seams resewn', ...meta });
    r.addPhoto(s, photo(n));
    r.addDefect(s, { id: `c${n}`, photoId: `p${n}`, x: 0.1, y: 0.1, piece: 1, severity: 'critical', type: 'Needle', ...meta });
    checkAll(s);
    r.closeRound(s, later);
  }
  assert.throws(() => r.startRound(s, { setup, seed: 'z', fixNote: 'Seams resewn', ...meta }), /failed 8 inspections/);
});
