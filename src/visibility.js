import { route } from '@forge/api';
import { jira } from './jira.js';

const BATCH_SIZE = 100;

const defaultBulkfetch = (batch) => jira(route`/rest/api/3/issue/bulkfetch`, {
  issueIdsOrKeys: batch,
  fields: ['summary'],
});

// Extracts unique string fix-ticket IDs (falling back to key if id is absent) from shipment states.
export function collectFixTicketIds(shipments) {
  if (!Array.isArray(shipments) || shipments.length === 0) return [];
  const ids = new Set();
  for (const item of shipments) {
    const state = item?.state ?? item;
    const fixes = state?.fixes;
    if (!fixes || typeof fixes !== 'object') continue;
    for (const fix of Object.values(fixes)) {
      if (!fix || typeof fix !== 'object') continue;
      if (fix.id != null && String(fix.id).trim() !== '') {
        ids.add(String(fix.id).trim());
      } else if (typeof fix.key === 'string' && fix.key.trim() !== '') {
        ids.add(fix.key.trim().toUpperCase());
      }
    }
  }
  return [...ids];
}

// Verifies which corrective fix tickets the invoking Jira user is permitted to view.
// Fails closed on any Jira API or permission error so restricted fix ticket keys are never leaked.
export async function filterVisibleFixKeys(fixIds, fetchBatch = defaultBulkfetch) {
  const uniqueIds = [...new Set(
    (Array.isArray(fixIds) ? fixIds : [])
      .filter((id) => id != null && String(id).trim() !== '')
      .map((id) => String(id).trim()),
  )];
  if (uniqueIds.length === 0) {
    return { visibleKeys: new Set(), visibleById: new Map(), lookupFailed: false };
  }

  const batches = [];
  for (let i = 0; i < uniqueIds.length; i += BATCH_SIZE) {
    batches.push(uniqueIds.slice(i, i + BATCH_SIZE));
  }

  try {
    const responses = await Promise.all(batches.map((batch) => fetchBatch(batch)));
    const visibleKeys = new Set();
    const visibleById = new Map();
    for (const response of responses) {
      for (const issue of response?.issues ?? []) {
        if (typeof issue?.key === 'string' && issue.key.trim() !== '') {
          const cleanKey = issue.key.trim();
          visibleKeys.add(cleanKey);
          if (issue.id != null && String(issue.id).trim() !== '') {
            visibleById.set(String(issue.id).trim(), cleanKey);
          }
        }
      }
    }
    return { visibleKeys, visibleById, lookupFailed: false };
  } catch (e) {
    console.error('filterVisibleFixKeys', e);
    return { visibleKeys: new Set(), visibleById: new Map(), lookupFailed: true };
  }
}
