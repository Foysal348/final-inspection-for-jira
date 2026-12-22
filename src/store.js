import { kvs, WhereConditions } from '@forge/kvs';
import { emptyState, RuleError } from './core/inspection.js';

const stateKey = (issueId) => `shipment:${issueId}`;
const photoKey = (issueId, photoId) => `photo:${issueId}:${photoId}`;
const hashKey = (sha256) => `photohash:${sha256}`;

export const loadState = async (issueId) => (await kvs.get(stateKey(issueId))) ?? emptyState();
// A stored value may hold 240 KiB UTF-8; refuse clearly before Forge refuses vaguely.
const MAX_STATE_BYTES = 200_000;
function fits(state) {
  if (Buffer.byteLength(JSON.stringify(state), 'utf8') > MAX_STATE_BYTES) throw new RuleError('This inspection record is full. Remove some defects or close the inspection.');
  return state;
}
export const fitsState = fits;
export const saveState = (issueId, state) => kvs.set(stateKey(issueId), fits(state));

const isAlreadyExistsError = (e) => /ALREADY_EXISTS|FAIL_IF_EXISTS|already exists/i.test(`${e?.code ?? ''} ${e?.name ?? ''} ${e?.message ?? ''}`);

const revKey = (issueId, rev) => `rev:${issueId}:${rev}`;
export async function claimRevision(issueId, rev) {
  try {
    await kvs.set(revKey(issueId, rev), 1, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: 5, unit: 'MINUTES' } });
    return true;
  } catch (e) {
    if (isAlreadyExistsError(e) || await kvs.get(revKey(issueId, rev)) !== undefined) return false;
    throw e;
  }
}
export const releaseRevision = (issueId, rev) => kvs.delete(revKey(issueId, rev)).catch(() => {});
export const loadPhoto = (issueId, photoId) => kvs.get(photoKey(issueId, photoId));
export const photoUsedOn = (sha256) => kvs.get(hashKey(sha256));
export async function claimPhotoHash(sha256, issueId) {
  try {
    await kvs.set(hashKey(sha256), String(issueId), { keyPolicy: 'FAIL_IF_EXISTS' });
    return { claimed: true, owner: String(issueId) };
  } catch (e) {
    const owner = await kvs.get(hashKey(sha256));
    if (owner !== undefined) return { claimed: false, owner: String(owner) };
    if (isAlreadyExistsError(e)) {
      // Narrow rollback race: prior claimant released between set() and get(); retry once.
      await kvs.set(hashKey(sha256), String(issueId), { keyPolicy: 'FAIL_IF_EXISTS' });
      return { claimed: true, owner: String(issueId) };
    }
    throw e;
  }
}
export const releasePhotoHash = (sha256) => kvs.delete(hashKey(sha256)).catch(() => {});

// Fix tickets can share the shipment's workflow, so the gate must recognise them.
const fixKey = (issueId) => `fixticket:${issueId}`;
export const isFixTicket = async (issueId) => (await kvs.get(fixKey(issueId))) !== undefined;
export const markFixTicket = (fixIssueId, issueId) => kvs.set(fixKey(fixIssueId), String(issueId));
export const saveFixTicket = (issueId, state, fixIssueId) => kvs.transact()
  .set(stateKey(issueId), fits(state))
  .set(fixKey(fixIssueId), String(issueId))
  .execute();

// State, image and fingerprint are written together or not at all.
export const savePhotoWithState = (issueId, state, photoId, sha256, base64) => kvs.transact()
  .set(stateKey(issueId), fits(state))
  .set(photoKey(issueId, photoId), base64)
  .set(hashKey(sha256), String(issueId))
  .execute();

// Demo photos never write to the global photohash index, so they cannot overwrite real photo ownership.
export const saveDemoPhotoWithState = (issueId, state, photoId, base64) => kvs.transact()
  .set(stateKey(issueId), fits(state))
  .set(photoKey(issueId, photoId), base64)
  .execute();

// Newest storage reads can lag by a moment here; only reports use this, never the gate.
export async function allShipments(max = 500) {
  const found = [];
  let cursor;
  do {
    let query = kvs.query().where('key', WhereConditions.beginsWith('shipment:')).limit(100);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany();
    found.push(...page.results.map(({ key, value }) => ({ issueId: key.slice('shipment:'.length), state: value })));
    cursor = page.nextCursor;
  } while (cursor && found.length < max);
  return { items: found.slice(0, max), hasMore: Boolean(cursor) || found.length > max };
}
