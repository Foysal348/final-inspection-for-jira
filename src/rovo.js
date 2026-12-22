import { route } from '@forge/api';
import { jira } from './jira.js';
import { allShipments, isFixTicket, loadState } from './store.js';
import { collectFixTicketIds, filterVisibleFixKeys } from './visibility.js';
import {
  blockedShipmentsReport,
  defectPatterns,
  shipmentReadinessReport,
  shipmentReport,
  supplierQualityReport,
} from './core/insights.js';

const MAX_SCAN = 500;
const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]*-\d+$/;
const VALID_BLOCK_STATUSES = new Set(['TAMPERED', 'FAIL', 'IN_PROGRESS']);
const VALID_DATE_RANGES = new Set(['7d', '30d', '90d', 'all']);

function resolveIssueKey(payload = {}) {
  const raw = payload?.shipmentKey || payload?.context?.jira?.issueKey || payload?.context?.issueKey || '';
  const key = String(raw).trim().toUpperCase();
  return ISSUE_KEY_RE.test(key) ? key : null;
}

async function fetchVisibleShipments(max = MAX_SCAN) {
  const { items: stored, hasMore } = await allShipments(max);
  const batches = [];
  for (let i = 0; i < stored.length; i += 100) batches.push(stored.slice(i, i + 100));
  const responses = await Promise.all(
    batches.map((batch) => jira(route`/rest/api/3/issue/bulkfetch`, { issueIdsOrKeys: batch.map((s) => s.issueId), fields: ['summary'] })),
  );
  const visible = new Map();
  for (const { issues = [] } of responses) {
    for (const issue of issues) {
      visible.set(String(issue.id), {
        issueId: String(issue.id),
        key: issue.key,
        summary: issue.fields?.summary ?? null,
      });
    }
  }
  const shipments = stored
    .filter((s) => visible.has(s.issueId))
    .map((s) => ({ ...visible.get(s.issueId), state: s.state }));
  return { shipments, hasMore };
}

// Every ticket is fetched as the person asking, so Rovo / MCP only ever sees
// shipments and corrective action tickets that person can open in Jira.
export async function getShipment(payload = {}) {
  const key = resolveIssueKey(payload);
  if (!key) return { error: 'Ask the user for the Jira key of the shipment, for example SHIP-12.' };
  let issue;
  try {
    issue = await jira(route`/rest/api/3/issue/${key}?fields=summary`);
  } catch (e) {
    console.error(e);
    return { error: `${key} was not found, or this user cannot open it.` };
  }
  try {
    const state = await loadState(issue.id);
    if (state.rounds.length === 0 && await isFixTicket(issue.id)) {
      return {
        key: issue.key,
        summary: issue.fields?.summary ?? null,
        isFixTicket: true,
        canShip: true,
        whyBlocked: null,
        note: 'This is a fix ticket created for a failed inspection, not a shipment; it is not blocked by the inspection gate.',
      };
    }
    const { visibleKeys: visibleFixKeys } = await filterVisibleFixKeys(collectFixTicketIds([{ state }]));
    return shipmentReport({ key: issue.key, summary: issue.fields?.summary ?? null, state, visibleFixKeys });
  } catch (e) {
    console.error('getShipment', e);
    return { error: 'Could not read this shipment inspection right now. Try again in a moment.' };
  }
}

export async function getPatterns(payload = {}) {
  try {
    const supplier = typeof payload?.supplier === 'string' ? payload.supplier.trim().slice(0, 80) : undefined;
    const { shipments, hasMore } = await fetchVisibleShipments(MAX_SCAN);
    const report = defectPatterns(shipments, supplier);
    const coverageNote = hasMore
      ? `Partial scan: only the first ${MAX_SCAN} inspected shipments were counted.`
      : `Complete scan across all ${shipments.length} visible inspected shipment${shipments.length === 1 ? '' : 's'}.`;
    return hasMore
      ? { ...report, coverageNote, partial: `Only the first ${MAX_SCAN} inspected shipments were counted.` }
      : { ...report, coverageNote };
  } catch (e) {
    console.error('getPatterns', e);
    return { error: 'Could not read shipment records from Jira right now. Try again in a moment.' };
  }
}

export async function getBlocked(payload = {}) {
  const rawStatus = payload?.status;
  let status = null;
  if (rawStatus !== undefined && rawStatus !== null && String(rawStatus).trim() !== '') {
    status = String(rawStatus).trim().toUpperCase();
    if (!VALID_BLOCK_STATUSES.has(status)) {
      return { error: 'Invalid status filter. Use TAMPERED, FAIL, or IN_PROGRESS.' };
    }
  }
  const supplier = typeof payload?.supplier === 'string' && payload.supplier.trim()
    ? payload.supplier.trim().slice(0, 80)
    : null;
  const limit = payload?.limit ?? 25;

  try {
    const { shipments, hasMore } = await fetchVisibleShipments(MAX_SCAN);
    const { visibleKeys: visibleFixKeys } = await filterVisibleFixKeys(collectFixTicketIds(shipments));
    const report = blockedShipmentsReport(shipments, { supplier, status, limit, visibleFixKeys });
    return hasMore ? { ...report, partial: `Only the first ${MAX_SCAN} inspected shipments were checked.` } : report;
  } catch (e) {
    console.error('getBlocked', e);
    return { error: 'Could not read blocked shipments from Jira right now. Try again in a moment.' };
  }
}

export async function getSupplierQuality(payload = {}) {
  const supplier = typeof payload?.supplier === 'string' ? payload.supplier.trim() : '';
  if (supplier.length < 1 || supplier.length > 80) {
    return { error: 'Provide a supplier name between 1 and 80 characters.' };
  }
  const rawDateRange = payload?.dateRange;
  const dateRange = rawDateRange === undefined || rawDateRange === null || String(rawDateRange).trim() === ''
    ? 'all'
    : String(rawDateRange).trim().toLowerCase();
  if (!VALID_DATE_RANGES.has(dateRange)) {
    return { error: 'Invalid dateRange. Use 7d, 30d, 90d, or all.' };
  }

  try {
    const { shipments, hasMore } = await fetchVisibleShipments(MAX_SCAN);
    return supplierQualityReport(shipments, { supplier, dateRange, hasMore, maxScan: MAX_SCAN });
  } catch (e) {
    console.error('getSupplierQuality', e);
    return { error: 'Could not compute supplier quality report right now. Try again in a moment.' };
  }
}

export async function getReadiness(payload = {}) {
  const key = resolveIssueKey(payload);
  if (!key) return { error: 'Provide a valid Jira shipment issue key, for example SHIP-6.' };
  let issue;
  try {
    issue = await jira(route`/rest/api/3/issue/${key}?fields=summary`);
  } catch (e) {
    console.error(e);
    return { error: `${key} was not found, or this user cannot open it.` };
  }
  try {
    const state = await loadState(issue.id);
    const isFix = state.rounds.length === 0 ? await isFixTicket(issue.id) : false;
    const visibleFixKeys = isFix
      ? new Set()
      : (await filterVisibleFixKeys(collectFixTicketIds([{ state }]))).visibleKeys;
    return shipmentReadinessReport({
      key: issue.key,
      summary: issue.fields?.summary ?? null,
      state,
      visibleFixKeys,
      isFix,
    });
  } catch (e) {
    console.error('getReadiness', e);
    return { error: 'Could not evaluate shipment readiness right now. Try again in a moment.' };
  }
}
