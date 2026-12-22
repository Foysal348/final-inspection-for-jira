import resolverPackage from '@forge/resolver';
import { route } from '@forge/api';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import * as rules from './core/inspection.js';
import { extractOrderQuantity } from './core/quantity.js';
import { loadState, saveState, fitsState, loadPhoto, claimPhotoHash, releasePhotoHash, savePhotoWithState, saveFixTicket, markFixTicket, claimRevision, releaseRevision } from './store.js';
import { canEdit, createFixTicket, issueSummary, jira } from './jira.js';
import { collectFixTicketIds, filterVisibleFixKeys } from './visibility.js';

const MAX_PHOTO_CHARS = 235_000; // one stored value may hold 240 KiB
const JPEG_BASE64 = /^\/9j\/[A-Za-z0-9+/]+=*$/;
// These are CommonJS packages: from an ES module the class sits one level down.
const Resolver = resolverPackage.default ?? resolverPackage;
const resolver = new Resolver();

function view(state) {
  const round = rules.lastRound(state);
  return { state, live: round && !round.result ? { ...rules.judgeRound(round), inspected: rules.inspectedPieces(round), tooFast: rules.pace(round, new Date().toISOString()).tooFast } : null, intact: rules.sealsIntact(state) };
}

async function visibleView(state) {
  const fixIds = collectFixTicketIds([{ state }]);
  if (!fixIds.length) return view(state);
  const { visibleKeys, visibleById } = await filterVisibleFixKeys(fixIds);
  const upperVisibleKeys = new Set([...visibleKeys].map((k) => k.toUpperCase()));
  const filteredFixes = {};
  for (const [roundNo, fix] of Object.entries(state.fixes ?? {})) {
    const liveKey = fix?.id != null ? visibleById.get(String(fix.id).trim()) : null;
    if (liveKey) {
      filteredFixes[roundNo] = { ...fix, key: liveKey };
      continue;
    }
    const key = typeof fix?.key === 'string' ? fix.key.trim().toUpperCase() : '';
    if (key && upperVisibleKeys.has(key)) filteredFixes[roundNo] = fix;
  }
  return view({ ...state, fixes: filteredFixes });
}

// Who and which ticket always come from Jira's context, never from the page.
// Every change names the revision it was based on, so two inspectors
// (or a retry after a lost connection) cannot overwrite each other.
function change(name, apply) {
  resolver.define(name, async ({ payload, context } = {}) => {
    const data = payload && typeof payload === 'object' ? payload : {};
    const issueId = context.extension.issue.id;
    const [state, allowed] = await Promise.all([loadState(issueId), canEdit(issueId)]);
    if (!allowed) return { ...(await visibleView(state)), error: 'You need permission to edit this ticket to change its inspection.' };
    if (data.rev !== state.rev) return { ...(await visibleView(state)), error: 'This inspection was updated somewhere else. Here is the latest version.' };
    const meta = { by: context.accountId, at: new Date().toISOString() };
    const next = structuredClone(state);
    next.rev += 1;
    // Only one change may turn revision N into N+1. A double click or a second
    // inspector loses here instead of silently overwriting the first change.
    if (!(await claimRevision(issueId, next.rev))) return { ...(await visibleView(await loadState(issueId))), error: 'This inspection was updated somewhere else. Here is the latest version.' };
    try {
      const saved = await apply(next, data, meta, issueId);
      if (!saved) await saveState(issueId, next);
      return await visibleView(next);
    } catch (e) {
      await releaseRevision(issueId, next.rev);
      if (!(e instanceof rules.RuleError)) throw e;
      return { ...(await visibleView(state)), ...(e.extra ?? {}), error: e.message };
    }
  });
}

async function addFixTicket(state, issueId) {
  const round = rules.lastRound(state);
  // Verify state size fits KVS before creating a real Jira issue so we never orphan a ticket.
  fitsState({ ...state, fixes: { ...state.fixes, [round.no]: { id: '0000000000', key: 'PLACEHOLDER-99999' } } });
  const ticket = await createFixTicket(issueId, round);
  const next = structuredClone(state);
  next.fixes = { ...next.fixes, [round.no]: ticket };
  try {
    await saveFixTicket(issueId, next, ticket.id);
    state.fixes = next.fixes;
  } catch (e) {
    await markFixTicket(ticket.id, issueId).catch(() => {});
    throw e;
  }
}

export async function detectSummaryQuantity(issueId, readSummary = issueSummary) {
  let summary;
  try {
    summary = await readSummary(issueId);
  } catch (e) {
    console.error('summary lookup', e);
    if (/ 40[13]:/.test(e?.message ?? '')) {
      return { status: 'permission_denied', quantity: null, error: 'Could not verify the shipment summary because Jira denied permission to read this ticket.' };
    }
    return { status: 'unavailable', quantity: null, error: 'Could not verify the shipment summary from Jira right now. Please try again.' };
  }
  const parsed = extractOrderQuantity(summary);
  if (parsed.quantity !== null) return { status: 'detected', quantity: parsed.quantity, matchedText: parsed.matchedText };
  if (parsed.ambiguous) return { status: 'ambiguous', quantity: null };
  return { status: 'none', quantity: null };
}

resolver.define('load', async ({ context }) => {
  const issueId = context.extension.issue.id;
  const detection = await detectSummaryQuantity(issueId);
  if (detection.status === 'permission_denied') {
    return { state: rules.emptyState(), live: null, intact: true, detection, detectedQuantity: null, error: detection.error };
  }
  const state = await loadState(issueId);
  return { ...(await visibleView(state)), detection, detectedQuantity: detection.quantity };
});
resolver.define('photo', async ({ payload, context } = {}) => {
  const issueId = context.extension.issue.id;
  const photoId = String(payload?.id ?? '').trim();
  if (!photoId) return { base64: null };
  try {
    await jira(route`/rest/api/3/issue/${issueId}?fields=summary`);
    return { base64: (await loadPhoto(issueId, photoId)) ?? null };
  } catch (e) {
    console.error('panel photo', e);
    return { base64: null };
  }
});

change('start', async (s, { setup, fixNote, confirmQuantityMismatch }, meta, issueId) => {
  let detection = null;
  if (s.rounds.length === 0) {
    detection = await detectSummaryQuantity(issueId);
    if (detection.status === 'unavailable' || detection.status === 'permission_denied') {
      throw Object.assign(new rules.RuleError(detection.error), { extra: { detection, detectedQuantity: null } });
    }
  }
  try {
    rules.startRound(s, {
      setup,
      fixNote,
      seed: randomBytes(16).toString('hex'),
      detectedQuantity: detection?.quantity ?? null,
      confirmQuantityMismatch: confirmQuantityMismatch && typeof confirmQuantityMismatch === 'object' ? confirmQuantityMismatch : null,
      ...meta,
    });
  } catch (e) {
    if (e instanceof rules.RuleError && detection) e.extra = { detection, detectedQuantity: detection.quantity };
    throw e;
  }
});
change('cartonDone', (s, { cartonId, done }) => rules.setCartonDone(s, { cartonId, done }));
change('addDefect', (s, { photoId, x, y, piece, severity, type }, meta) => rules.addDefect(s, { id: randomUUID(), photoId, x, y, piece, severity, type, ...meta }));
change('removeDefect', (s, { id }, meta) => rules.removeDefect(s, { id, ...meta }));
change('close', async (s, { paceNote }, meta, issueId) => {
  rules.closeRound(s, { paceNote, ...meta });
  if (rules.lastRound(s).result === 'PASS') return false;
  try {
    await addFixTicket(s, issueId);
  } catch (e) {
    console.error('fix ticket', e);
    await saveState(issueId, s); // the result still stands even if Jira refuses the ticket
  }
  return true;
});
change('createFix', async (s, _, meta, issueId) => {
  const round = rules.lastRound(s);
  if (round?.result !== 'FAIL' || s.fixes?.[round.no]) throw new rules.RuleError('There is nothing to create a fix ticket for.');
  try { await addFixTicket(s, issueId); } catch (e) { console.error('fix ticket', e); throw new rules.RuleError('Jira did not accept the fix ticket. Check that you can create tickets in this space.'); }
  return true;
});
change('addPhoto', async (s, { base64, dhash }, meta, issueId) => {
  if (typeof base64 !== 'string' || base64.length > MAX_PHOTO_CHARS || !JPEG_BASE64.test(base64)) throw new rules.RuleError('That photo could not be read.');
  const id = randomUUID();
  const sha256 = createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex');
  rules.addPhoto(s, { id, sha256, dhash: /^[0-9a-f]{16}$/.test(dhash) ? dhash : null, ...meta });
  const claim = await claimPhotoHash(sha256, issueId);
  if (claim.owner !== String(issueId)) throw new rules.RuleError('This exact photo was already used on another shipment. Take a new one.');
  try {
    await savePhotoWithState(issueId, s, id, sha256, base64);
  } catch (e) {
    if (claim.claimed) await releasePhotoHash(sha256);
    throw e;
  }
  return true;
});

export const handler = resolver.getDefinitions();
