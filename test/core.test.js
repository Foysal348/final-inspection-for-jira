import test from 'node:test';
import assert from 'node:assert/strict';
import { AQLS, LETTERS, codeLetter, singlePlan, inspectionPlan } from '../src/core/aql.js';
import { drawCartons } from '../src/core/sampling.js';
import { judge } from '../src/core/verdict.js';
import { seal, firstBrokenSeal, findReusedPhotos } from '../src/core/integrity.js';

test('code letters at lot size boundaries', () => {
  const cases = [[2, 'A'], [8, 'A'], [9, 'B'], [500, 'H'], [501, 'J'], [1200, 'J'], [1201, 'K'], [3200, 'K'], [3201, 'L'], [10000, 'L'], [10001, 'M'], [500001, 'Q']];
  for (const [lot, letter] of cases) assert.equal(codeLetter(lot), letter, `lot ${lot}`);
  assert.equal(codeLetter(3000, 'I'), 'H');
  assert.equal(codeLetter(3000, 'III'), 'L');
  for (const bad of [1, 0, -5, 2.5, NaN, '300']) assert.throws(() => codeLetter(bad));
  assert.throws(() => codeLetter(300, 'toString'));
});

test('acceptance numbers for AQL 2.5 and 4.0 written out by hand', () => {
  const expected = {
    2.5: { F: 1, G: 2, H: 3, J: 5, K: 7, L: 10, M: 14, N: 21 },
    4: { E: 1, F: 2, G: 3, H: 5, J: 7, K: 10, L: 14, M: 21 },
  };
  for (const [aql, row] of Object.entries(expected)) {
    for (const [letter, accept] of Object.entries(row)) {
      const plan = singlePlan(letter, Number(aql));
      assert.deepEqual([plan.letter, plan.accept, plan.reject], [letter, accept, accept + 1]);
    }
  }
});

test('arrows lead to the neighbouring plan', () => {
  assert.deepEqual(singlePlan('D', 2.5), { letter: 'C', sampleSize: 5, accept: 0, reject: 1 });
  assert.deepEqual(singlePlan('E', 2.5), { letter: 'F', sampleSize: 20, accept: 1, reject: 2 });
  assert.equal(singlePlan('R', 2.5).letter, 'N');
});

test('every letter and AQL gives a usable plan', () => {
  for (const letter of LETTERS) for (const aql of AQLS) assert.ok(singlePlan(letter, aql).sampleSize > 0);
  for (const lotSize of [2, 20, 60, 120, 300, 3000, 40000, 900000]) {
    for (const majorAql of AQLS) for (const minorAql of AQLS) {
      const plan = inspectionPlan({ lotSize, majorAql, minorAql });
      assert.ok(plan.sampleSize <= lotSize && plan.limits.major.accept >= 0 && plan.limits.minor.accept >= 0);
    }
  }
});

test('the demo order: 3,000 pieces', () => {
  const plan = inspectionPlan({ lotSize: 3000 });
  assert.equal(plan.sampleSize, 125);
  assert.equal(plan.limits.major.accept, 7);
  assert.equal(plan.limits.minor.accept, 10);
});

test('small lots stay strict under ISO 2859-1 UP arrows', () => {
  for (const lotSize of [2, 5, 8, 15, 25]) {
    const plan = inspectionPlan({ lotSize, majorAql: 2.5, minorAql: 4.0 });
    assert.equal(plan.sampleSize, Math.min(5, lotSize), `lot ${lotSize}`);
    assert.equal(plan.limits.major.accept, 0, `lot ${lotSize} major Ac`);
    assert.equal(plan.limits.minor.accept, 0, `lot ${lotSize} minor Ac`);
  }
});

test('carton draw is repeatable, exact and within carton contents', () => {
  const cartons = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, pieces: 30 }));
  const a = drawCartons({ cartons, sampleSize: 125, seed: 's1' });
  assert.deepEqual(a, drawCartons({ cartons, sampleSize: 125, seed: 's1' }));
  assert.notDeepEqual(a, drawCartons({ cartons, sampleSize: 125, seed: 's2' }));
  assert.equal(a.length, 10);
  assert.equal(a.reduce((s, c) => s + c.take, 0), 125);
  const tight = drawCartons({ cartons: [{ id: 1, pieces: 1 }, { id: 2, pieces: 9 }], sampleSize: 10, seed: 'x' });
  assert.deepEqual(tight.sort((x, y) => x.id - y.id), [{ id: 1, take: 1 }, { id: 2, take: 9 }]);
  assert.throws(() => drawCartons({ cartons: [{ id: 1, pieces: 5 }], sampleSize: 10, seed: 'x' }));
});

test('verdicts at the limit', () => {
  const plan = inspectionPlan({ lotSize: 3000 });
  const majors = (n) => Array.from({ length: n }, (_, i) => ({ piece: i + 1, severity: 'major' }));
  assert.equal(judge({ plan, inspected: 125, defects: majors(7) }).result, 'PASS');
  assert.equal(judge({ plan, inspected: 125, defects: majors(8) }).result, 'FAIL');
  assert.equal(judge({ plan, inspected: 124, defects: [] }).result, 'IN_PROGRESS');
  assert.equal(judge({ plan, inspected: 1, defects: [{ piece: 1, severity: 'critical' }] }).result, 'FAIL');
  const samePiece = [{ piece: 1, severity: 'minor' }, { piece: 1, severity: 'major' }];
  assert.deepEqual(judge({ plan, inspected: 125, defects: samePiece }).counts, { critical: 0, major: 1, minor: 0 });
  assert.throws(() => judge({ plan, inspected: 5, defects: [{ piece: 126, severity: 'minor' }] }));
});

test('editing a sealed report is detected', () => {
  const first = { result: 'FAIL', counts: { major: 8 } };
  const second = { result: 'PASS', counts: { major: 2 } };
  const s1 = seal(first);
  const chain = [{ report: first, seal: s1 }, { report: second, seal: seal(second, s1) }];
  assert.equal(firstBrokenSeal(chain), -1);
  assert.equal(seal({ counts: { major: 8 }, result: 'FAIL' }), s1);
  assert.equal(firstBrokenSeal([{ report: { ...first, result: 'PASS' }, seal: s1 }, chain[1]]), 0);
  assert.equal(firstBrokenSeal([chain[1]]), 0);
});

test('reused photos', () => {
  const old = [{ id: 'a', sha256: 'x', dhash: 'ffffffffffffffff' }, { id: 'b', sha256: 'y', dhash: '0000000000000000' }];
  assert.deepEqual(findReusedPhotos({ id: 'n', sha256: 'x', dhash: '00000000ffffffff' }, old), [{ id: 'a', match: 'same' }]);
  assert.deepEqual(findReusedPhotos({ id: 'n', sha256: 'z', dhash: '0000000000000003' }, old), [{ id: 'b', match: 'similar' }]);
  assert.deepEqual(findReusedPhotos({ id: 'n', sha256: 'z', dhash: '00000000ffffffff' }, old), []);
});
