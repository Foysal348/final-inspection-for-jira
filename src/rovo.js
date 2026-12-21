import { route } from '@forge/api';
import { jira } from './jira.js';
import { allShipments, isFixTicket, loadState } from './store.js';
import { blockedShipmentsReport, defectPatterns, shipmentReport } from './core/insights.js';

const MAX_SCAN = 500;

async function fetchVisibleShipments(max = MAX_SCAN) {
  const { items: stored, hasMore } = await allShipments(max);
  const batches = [];
  for (let i = 0; i < stored.length; i += 100) batches.push(stored.slice(i, i + 100));
  const responses = await Promise.all(
    batches.map((batch) => jira(route`/rest/api/3/issue/bulkfetch`, { issueIdsOrKeys: batch.map((s) => s.issueId), fields: ['summary'] })),
  );
  const visible = new Map();
  for (const { issues = [] } of responses) {
    for (const issue of issues) visible.set(String(issue.id), { key: issue.key, summary: issue.fields?.summary ?? null });
  }
  const shipments = stored
    .filter((s) => visible.has(s.issueId))
    .map((s) => ({ ...visible.get(s.issueId), state: s.state }));
  return { shipments, hasMore };
}

// Every ticket is fetched as the person asking, so Rovo only ever sees
// shipments that person can open in Jira.
export async function getShipment(payload = {}) {
  const key = String(payload.shipmentKey || payload.context?.jira?.issueKey || payload.context?.issueKey || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) return { error: 'Ask the user for the Jira key of the shipment, for example SHIP-12.' };
  let issue;
  try { issue = await jira(route`/rest/api/3/issue/${key}?fields=summary`); } catch (e) { console.error(e); return { error: `${key} was not found, or this user cannot open it.` }; }
  try {
    const state = await loadState(issue.id);
    if (state.rounds.length === 0 && await isFixTicket(issue.id)) {
      return {
        key: issue.key,
        summary: issue.fields.summary,
        isFixTicket: true,
        canShip: true,
        whyBlocked: null,
        note: 'This is a fix ticket created for a failed inspection, not a shipment; it is not blocked by the inspection gate.',
      };
    }
    return shipmentReport({ key: issue.key, summary: issue.fields.summary, state });
  } catch (e) {
    console.error('getShipment', e);
    return { error: 'Could not read this shipment inspection right now. Try again in a moment.' };
  }
}

export async function getPatterns(payload = {}) {
  try {
    const { shipments, hasMore } = await fetchVisibleShipments(MAX_SCAN);
    const report = defectPatterns(shipments, payload?.supplier);
    return hasMore ? { ...report, partial: `Only the first ${MAX_SCAN} inspected shipments were counted.` } : report;
  } catch (e) {
    console.error('getPatterns', e);
    return { error: 'Could not read shipment records from Jira right now. Try again in a moment.' };
  }
}

export async function getBlocked() {
  try {
    const { shipments, hasMore } = await fetchVisibleShipments(MAX_SCAN);
    const report = blockedShipmentsReport(shipments);
    return hasMore ? { ...report, partial: `Only the first ${MAX_SCAN} inspected shipments were checked.` } : report;
  } catch (e) {
    console.error('getBlocked', e);
    return { error: 'Could not read blocked shipments from Jira right now. Try again in a moment.' };
  }
}
