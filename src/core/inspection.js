// The whole life of one shipment's inspection, as plain functions on plain data.
// state: { rev, setup, rounds: [round] }. Rounds are never removed or replaced.
import { inspectionPlan } from './aql.js';
import { drawCartons } from './sampling.js';
import { judge, SEVERITIES } from './verdict.js';
import { seal, firstBrokenSeal, findReusedPhotos } from './integrity.js';

export class RuleError extends Error {}
const must = (ok, message) => { if (!ok) throw new RuleError(message); };
const whole = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;

export const emptyState = () => ({ rev: 0, setup: null, rounds: [] });
export const MAX_ROUNDS = 8;
export const lastRound = (state) => state.rounds[state.rounds.length - 1] ?? null;

function openRound(state) {
  const round = lastRound(state);
  must(round && !round.result, 'There is no open inspection.');
  return round;
}

// Pieces are numbered 1..sampleSize in carton order, so a piece number
// always tells which carton it came from.
function numberPieces(cartons) {
  let next = 1;
  return cartons.map(({ id, take }) => {
    const first = next;
    next += take;
    return { id, take, first, last: next - 1, done: false };
  });
}

function splitIntoCartons(lotSize, count) {
  const base = Math.floor(lotSize / count);
  const extra = lotSize % count;
  return Array.from({ length: count }, (_, i) => ({ id: i + 1, pieces: base + (i < extra ? 1 : 0) }));
}

export function startRound(state, { setup, fixNote, seed, by, at, detectedQuantity = null, confirmQuantityMismatch = null }) {
  const previous = lastRound(state);
  let quantityMismatch = null;
  let nextSetup = state.setup;
  if (previous) {
    must(previous.result, 'An inspection is already open.');
    must(previous.result === 'FAIL', 'This shipment has already passed.');
    must(typeof fixNote === 'string' && fixNote.trim().length >= 5, 'Describe what was fixed before inspecting again.');
    must(state.rounds.length < MAX_ROUNDS, `This shipment has failed ${MAX_ROUNDS} inspections. Create a new shipment ticket for the reworked goods.`);
  } else {
    must(setup && whole(setup.lotSize, 2, 5_000_000), 'Order quantity must be a whole number of 2 or more.');
    must(whole(setup.cartonCount, 1, 5000) && setup.cartonCount <= setup.lotSize, 'Carton count must be between 1 and 5,000, and not more than the pieces.');
    const { lotSize, cartonCount, level = 'II', majorAql = 2.5, minorAql = 4.0 } = setup;
    must(majorAql <= minorAql, 'Major AQL cannot be looser (higher) than minor AQL.');
    if (whole(detectedQuantity, 2, 5_000_000) && lotSize !== detectedQuantity) {
      const confirmed = confirmQuantityMismatch
        && typeof confirmQuantityMismatch === 'object'
        && confirmQuantityMismatch.detectedQuantity === detectedQuantity
        && confirmQuantityMismatch.enteredQuantity === lotSize;
      must(
        confirmed,
        `This shipment lists ${detectedQuantity.toLocaleString('en-US')} pieces, but you entered ${lotSize.toLocaleString('en-US')}. Confirm the quantity difference before starting.`,
      );
      quantityMismatch = { detectedQuantity, enteredQuantity: lotSize, confirmedBy: by, confirmedAt: at };
    }
    const supplier = String(setup.supplier ?? '').trim().slice(0, 80);
    nextSetup = { supplier, lotSize, cartonCount, level, majorAql, minorAql, ...(quantityMismatch && { quantityMismatch }) };
  }
  // The quantity is fixed by the first round: shrinking it later would shrink the sample.
  let plan;
  let cartons;
  try {
    plan = inspectionPlan(nextSetup);
    cartons = numberPieces(drawCartons({ cartons: splitIntoCartons(nextSetup.lotSize, nextSetup.cartonCount), sampleSize: plan.sampleSize, seed }));
  } catch (e) {
    throw new RuleError(e.message);
  }
  if (!previous) state.setup = nextSetup;
  state.rounds.push({
    no: state.rounds.length + 1, plan, seed, cartons, defects: [], photos: [],
    startedBy: by, startedAt: at,
    ...(previous && { fixNote: fixNote.trim().slice(0, 1000) }),
    ...(quantityMismatch && { quantityMismatch }),
  });
}

export function setCartonDone(state, { cartonId, done }) {
  const carton = openRound(state).cartons.find((c) => c.id === cartonId);
  must(carton, 'That carton is not part of the sample.');
  carton.done = done === true;
}

export function addPhoto(state, { id, sha256, dhash, by, at }) {
  const round = openRound(state);
  must(typeof id === 'string' && id.trim().length > 0, 'Photo id is required.');
  must(typeof sha256 === 'string' && sha256.trim().length > 0, 'Photo hash is required.');
  must(round.photos.length < 40, 'This inspection already has 40 photos.');
  const earlier = state.rounds.flatMap((r) => r.photos);
  must(!earlier.some((p) => p.id === id), 'That photo was already added.');
  const hits = findReusedPhotos({ id, sha256, dhash }, earlier);
  must(!hits.some((h) => h.match === 'same'), 'This exact photo was already used on this shipment. Take a new one.');
  round.photos.push({ id, sha256, dhash, by, at, ...(hits.length && { similarTo: hits[0].id }) });
}

export function addDefect(state, { id, photoId, x, y, piece, severity, type, by, at }) {
  const round = openRound(state);
  must(round.photos.some((p) => p.id === photoId), 'Add a photo first.');
  must([x, y].every((v) => Number.isFinite(v) && v >= 0 && v <= 1), 'Mark the defect on the photo.');
  must(whole(piece, 1, round.plan.sampleSize), `Piece number must be between 1 and ${round.plan.sampleSize}.`);
  must(SEVERITIES.includes(severity), 'Choose a severity.');
  must(typeof type === 'string' && type.trim(), 'Say what the defect is.');
  must(round.defects.length < 500, 'This inspection already has 500 defects.');
  round.defects.push({ id, photoId, x, y, piece, severity, type: type.trim().slice(0, 80), by, at });
}

// A removed defect is kept (with who and when) in the sealed report,
// so a FAIL cannot quietly be turned into a PASS by deleting defects.
export function removeDefect(state, { id, by, at }) {
  const round = openRound(state);
  must((round.removed?.length ?? 0) < 100, 'Too many defects have been removed in this inspection.');
  const index = round.defects.findIndex((d) => d.id === id);
  must(index >= 0, 'That defect no longer exists.');
  const [gone] = round.defects.splice(index, 1);
  round.removed = [...(round.removed ?? []), { ...gone, removedBy: by, removedAt: at }];
}

export const inspectedPieces = (round) => (round?.cartons ?? []).reduce((sum, c) => sum + (c?.done ? c.take : 0), 0);
export const judgeRound = (round) => judge({ plan: round.plan, inspected: inspectedPieces(round), defects: round.defects });

// Nobody can check a piece properly in under 3 seconds. The app cannot see the
// inspector's hands, so a quicker pass is not refused: it needs a written reason,
// and the speed and reason are sealed into the report for everyone to see.
export const MIN_SECONDS_PER_PIECE = 3;
export function pace(round, at) {
  const elapsed = (Date.parse(at) - Date.parse(round.startedAt)) / 1000;
  const seconds = Number.isFinite(elapsed) ? Math.max(0, Math.round(elapsed)) : 0;
  const pieces = inspectedPieces(round);
  return { seconds, pieces, tooFast: seconds < pieces * MIN_SECONDS_PER_PIECE };
}

export function closeRound(state, { paceNote, by, at }) {
  const round = openRound(state);
  const verdict = judgeRound(round);
  must(verdict.result !== 'IN_PROGRESS', `${verdict.remaining} pieces are still unchecked.`);
  const speed = pace(round, at);
  if (verdict.result === 'PASS' && speed.tooFast) {
    must(typeof paceNote === 'string' && paceNote.trim().length >= 10, `${speed.pieces} pieces in ${speed.seconds} seconds is too fast for one inspector. Explain how they were checked (at least 10 characters).`);
    round.fast = { seconds: speed.seconds, note: paceNote.trim().slice(0, 500) };
  }
  Object.assign(round, { result: verdict.result, counts: verdict.counts, broken: verdict.broken, inspected: inspectedPieces(round), closedBy: by, closedAt: at });
  round.seal = seal(sealable(round), state.rounds.at(-2)?.seal ?? '');
}

const sealable = ({ seal: _, ...report }) => report;
export function sealsIntact(state) {
  const closed = state.rounds.filter((r) => r.result);
  return firstBrokenSeal(closed.map((r) => ({ report: sealable(r), seal: r.seal }))) === -1;
}

// The only question the Jira transition asks.
export function gateDecision(state) {
  const round = state && lastRound(state);
  if (!round) return { allow: false, reason: 'This shipment has no final inspection yet. Open the Final Inspection panel to start one.' };
  if (!sealsIntact(state)) return { allow: false, reason: 'An inspection record was changed after it was closed. Ask a Jira admin to review it.' };
  if (!round.result) return { allow: false, reason: `Final inspection is still open: ${inspectedPieces(round)} of ${round.plan?.sampleSize ?? 0} pieces checked.` };
  if (round.result === 'FAIL') {
    const why = round.broken.map((s) => `${round.counts[s]} ${s} (limit ${round.plan.limits[s].accept})`).join(', ');
    return { allow: false, reason: `Final inspection failed: ${why}. Fix the goods and inspect again.` };
  }
  if (round.result === 'PASS') return { allow: true };
  return { allow: false, reason: 'Final inspection has an unrecognized result. Ask a Jira admin to review it.' };
}
