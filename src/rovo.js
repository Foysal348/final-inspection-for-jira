import { route } from '@forge/api';
import { jira } from './jira.js';
import { allShipments, loadState } from './store.js';
import { defectPatterns, shipmentReport } from './core/insights.js';

// Every ticket is fetched as the person asking, so Rovo only ever sees
// shipments that person can open in Jira.
export async function getShipment(payload) {
  const key = String(payload.shipmentKey || payload.context?.jira?.issueKey || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) return { error: 'Ask the user for the Jira key of the shipment, for example SHIP-12.' };
  let issue;
  try { issue = await jira(route`/rest/api/3/issue/${key}?fields=summary`); } catch (e) { console.error(e); return { error: `${key} was not found, or this user cannot open it.` }; }
  return shipmentReport({ key: issue.key, summary: issue.fields.summary, state: await loadState(issue.id) });
}

export async function getPatterns(payload) {
  const MAX = 500;
  const stored = await allShipments(MAX);
  const visible = new Map();
  for (let i = 0; i < stored.length; i += 100) {
    const { issues } = await jira(route`/rest/api/3/issue/bulkfetch`, { issueIdsOrKeys: stored.slice(i, i + 100).map((s) => s.issueId), fields: ['summary'] });
    issues.forEach((issue) => visible.set(String(issue.id), issue.key));
  }
  const report = defectPatterns(stored.filter((s) => visible.has(s.issueId)).map((s) => ({ key: visible.get(s.issueId), state: s.state })), payload.supplier);
  return stored.length >= MAX ? { ...report, partial: `Only the first ${MAX} inspected shipments were counted.` } : report;
}
