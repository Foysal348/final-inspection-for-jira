import resolverPackage from '@forge/resolver';
import { route } from '@forge/api';
import { jira } from './jira.js';
import { allShipments, loadPhoto } from './store.js';
import { buildDashboardData } from './core/dashboard.js';
import { getShipmentImpactGraph } from './graph.js';
import { collectFixTicketIds, filterVisibleFixKeys } from './visibility.js';

const Resolver = resolverPackage.default ?? resolverPackage;
const resolver = new Resolver();
const MAX_SCAN = 500;

async function fetchVisibleShipments(max = MAX_SCAN) {
  const { items: stored, hasMore } = await allShipments(max);
  if (!stored.length) return { shipments: [], hasMore: false };
  const batches = [];
  for (let i = 0; i < stored.length; i += 100) batches.push(stored.slice(i, i + 100));
  const responses = await Promise.all(
    batches.map((batch) => jira(route`/rest/api/3/issue/bulkfetch`, {
      issueIdsOrKeys: batch.map((s) => s.issueId),
      fields: ['summary', 'project'],
    })),
  );
  const visible = new Map();
  for (const { issues = [] } of responses) {
    for (const issue of issues) {
      visible.set(String(issue.id), {
        issueId: String(issue.id),
        key: issue.key,
        summary: issue.fields?.summary ?? issue.key,
        projectKey: issue.fields?.project?.key ?? null,
      });
    }
  }
  const shipments = stored
    .filter((s) => visible.has(s.issueId))
    .map((s) => ({ ...visible.get(s.issueId), state: s.state }));
  return { shipments, hasMore };
}

resolver.define('overview', async () => {
  try {
    const { shipments, hasMore } = await fetchVisibleShipments(MAX_SCAN);
    const fixIds = collectFixTicketIds(shipments);
    const { visibleKeys } = await filterVisibleFixKeys(fixIds);
    const data = buildDashboardData(shipments, { visibleFixKeys: visibleKeys });
    return {
      ...data,
      partial: hasMore ? `Showing the first ${MAX_SCAN} inspected shipments.` : null,
      generatedAt: new Date().toISOString(),
    };
  } catch (e) {
    console.error('dashboard overview', e);
    return { error: 'Could not load Quality Control Dashboard data from Jira right now. Please try again.' };
  }
});

// Enforces Jira read permission on the target issue before returning its defect photo.
resolver.define('photo', async ({ payload } = {}) => {
  const issueId = String(payload?.issueId ?? '').trim();
  const photoId = String(payload?.photoId ?? '').trim();
  if (!issueId || !photoId) return { base64: null };
  try {
    await jira(route`/rest/api/3/issue/${issueId}?fields=summary`);
    return { base64: (await loadPhoto(issueId, photoId)) ?? null };
  } catch (e) {
    console.error('dashboard photo', e);
    return { base64: null };
  }
});

resolver.define('impactGraph', async ({ payload = {}, context } = {}) => {
  try {
    const { shipments } = await fetchVisibleShipments(MAX_SCAN);
    const fixIds = collectFixTicketIds(shipments);
    const { visibleKeys } = await filterVisibleFixKeys(fixIds);
    const dashShipments = buildDashboardData(shipments, { visibleFixKeys: visibleKeys }).shipments;
    return await getShipmentImpactGraph({
      cloudId: context?.cloudId,
      accountId: context?.accountId,
      shipments: dashShipments,
      focusKey: payload?.focusKey ?? null,
    });
  } catch (e) {
    console.error('dashboard impactGraph', e);
    return { error: 'Could not load Shipment Impact Graph right now.' };
  }
});

export const handler = resolver.getDefinitions();
