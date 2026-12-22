// Real Atlassian Teamwork Graph API backend integration for Final Inspection.
// Uses api.asUser().requestTeamworkGraph(...) with official [company]_[operation]
// naming and falls back honestly to authorized Jira data when Teamwork Graph
// scopes are unavailable or return no accessible graph records.

import apiPackage from '@forge/api';
import {
  GRAPH_SOURCES,
  buildImpactGraph,
  collectFixKeys,
  extractIssueIdFromAri,
  selectGraphShipments,
} from './core/graph.js';

const api = apiPackage.default ?? apiPackage;
const ASSIGNED_LIMIT = 20;

export const OP_GET_JIRA_WORK_ITEM = 'finalInspection_getJiraWorkItem';
export const OP_GET_ASSIGNED_WORK = 'finalInspection_getAssignedWork';

export const GET_JIRA_WORK_ITEM_QUERY = `
query ${OP_GET_JIRA_WORK_ITEM}($issueAri: ID!) {
  jiraWorkItem(id: $issueAri) {
    id
    key
    summary
    webUrl
    status {
      name
    }
    issueType {
      name
    }
    assignee {
      accountId
      name
    }
  }
}
`.trim();

export const GET_ASSIGNED_WORK_QUERY = `
query ${OP_GET_ASSIGNED_WORK}($userAri: ID!, $first: Int!) {
  atlassianUserAssignedJiraWorkItems(userId: $userAri, first: $first) {
    edges {
      node {
        ... on JiraWorkItem {
          id
          key
          summary
          webUrl
          status {
            name
          }
          issueType {
            name
          }
          assignee {
            accountId
            name
          }
        }
      }
    }
  }
}
`.trim();

const FALLBACK_SCOPE_NOTE =
  'Showing authorized Jira shipment relationships. Teamwork Graph returned 0 matching shipment records — scopes (read:graph:issue:jira, read:graph:user:atlassian) may need site admin enablement, forge install --upgrade, or graph indexing.';

const PERMISSION_DENIED_NOTE =
  'Teamwork Graph access was denied (401/403 or insufficient scope). Showing authorized Jira shipment relationships instead. Ensure read:graph:issue:jira and read:graph:user:atlassian are granted via forge install --upgrade.';

const API_ERROR_NOTE =
  'Teamwork Graph API returned an unexpected error or was unavailable. Showing authorized Jira shipment relationships instead.';

const PERMISSION_ERROR_PATTERN =
  /\b(forbidden|unauthorized|permission|insufficient\s+[\w\s-]*scope|access\s+denied|not\s+authorized|unauthenticated)\b/i;

function isPermissionError(err) {
  if (!err || typeof err !== 'object') return false;
  const ext = err.extensions || {};
  const statusCode = Number(err.status ?? err.statusCode ?? ext.statusCode ?? ext.status ?? 0);
  if (statusCode === 401 || statusCode === 403) return true;
  const combined = [
    ext.classification,
    ext.code,
    ext.errorType,
    err.code,
    err.message,
  ]
    .filter((v) => typeof v === 'string' && v.trim())
    .join(' ');
  return PERMISSION_ERROR_PATTERN.test(combined);
}

function defaultRequestTwg(query, variables, operationName) {
  return api.asUser().requestTeamworkGraph(query, variables, operationName);
}

async function executeTwgQuery(requestFn, query, variables, operationName) {
  const response = await requestFn(query, variables, operationName);
  if (!response) {
    return {
      ok: false,
      status: 0,
      data: null,
      error: 'Empty Teamwork Graph response.',
      errorKind: GRAPH_SOURCES.API_ERROR,
    };
  }

  // Support both Forge APIResponse (ok/status/json/text) and plain test objects.
  if (typeof response.json === 'function') {
    if (!response.ok) {
      const status = response.status ?? 500;
      let bodyText = '';
      try {
        bodyText = (await response.text()).slice(0, 240);
      } catch {
        // ignore body read failures
      }
      return {
        ok: false,
        status,
        data: null,
        error: `Teamwork Graph HTTP ${status}${bodyText ? `: ${bodyText}` : ''}`,
        errorKind:
          status === 401 || status === 403
            ? GRAPH_SOURCES.PERMISSION_DENIED
            : GRAPH_SOURCES.API_ERROR,
      };
    }
    const payload = await response.json();
    const gqlErrors = Array.isArray(payload?.errors) && payload.errors.length > 0 ? payload.errors : null;
    const errorKind = gqlErrors
      ? gqlErrors.some(isPermissionError)
        ? GRAPH_SOURCES.PERMISSION_DENIED
        : GRAPH_SOURCES.API_ERROR
      : null;
    return {
      ok: !gqlErrors,
      status: response.status ?? 200,
      data: payload?.data ?? null,
      error: gqlErrors ? gqlErrors.map((e) => e?.message || 'GraphQL error').join('; ') : null,
      errorKind,
    };
  }

  const status = typeof response.status === 'number' ? response.status : 200;
  if (response.ok === false || status >= 400) {
    return {
      ok: false,
      status,
      data: null,
      error: response.error || `Teamwork Graph HTTP ${status}`,
      errorKind:
        status === 401 || status === 403
          ? GRAPH_SOURCES.PERMISSION_DENIED
          : GRAPH_SOURCES.API_ERROR,
    };
  }

  const gqlErrors = Array.isArray(response.errors) && response.errors.length > 0 ? response.errors : null;
  const errorKind = gqlErrors
    ? gqlErrors.some(isPermissionError)
      ? GRAPH_SOURCES.PERMISSION_DENIED
      : GRAPH_SOURCES.API_ERROR
    : null;
  return {
    ok: !gqlErrors,
    status,
    data: response.data ?? null,
    error: gqlErrors ? gqlErrors.map((e) => e?.message || 'GraphQL error').join('; ') : null,
    errorKind,
  };
}

function selectPriorityShipments(shipments, focusKey) {
  return selectGraphShipments(shipments, focusKey).selectedShipments.filter((s) => s && s.issueId);
}

/**
 * Fetches live Teamwork Graph relationships for priority shipments and the
 * signed-in user, falling back honestly to already-authorized Jira data when
 * Teamwork Graph is unavailable or unenabled on the site.
 */
export async function getShipmentImpactGraph({
  cloudId,
  accountId = null,
  shipments = [],
  focusKey = null,
  requestTwg = defaultRequestTwg,
} = {}) {
  const list = Array.isArray(shipments)
    ? shipments.filter((s) => s && typeof s.key === 'string' && s.key.trim())
    : [];

  if (list.length === 0) {
    return buildImpactGraph({
      shipments: [],
      focusKey,
      source: GRAPH_SOURCES.EMPTY,
      note: 'No inspected shipments are available to map yet.',
      enrichment: {
        queriedShipments: 0,
        enrichedShipments: 0,
        failedQueries: 0,
        status: GRAPH_SOURCES.EMPTY,
      },
    });
  }

  const cleanCloudId = typeof cloudId === 'string' ? cloudId.trim() : '';
  const cleanAccountId = typeof accountId === 'string' ? accountId.trim() : '';

  if (!cleanCloudId) {
    return buildImpactGraph({
      shipments: list,
      focusKey,
      source: GRAPH_SOURCES.JIRA_AUTHORIZED_FALLBACK,
      note: `Site cloudId was not provided for Teamwork Graph ARI queries. ${FALLBACK_SCOPE_NOTE}`,
      enrichment: {
        queriedShipments: 0,
        enrichedShipments: 0,
        failedQueries: 0,
        status: GRAPH_SOURCES.JIRA_AUTHORIZED_FALLBACK,
      },
    });
  }

  const targetShipments = selectPriorityShipments(list, focusKey);
  if (targetShipments.length === 0) {
    return buildImpactGraph({
      shipments: list,
      focusKey,
      source: GRAPH_SOURCES.JIRA_AUTHORIZED_FALLBACK,
      note: `No shipment issueIds were available for Teamwork Graph ARI queries. ${FALLBACK_SCOPE_NOTE}`,
      enrichment: {
        queriedShipments: 0,
        enrichedShipments: 0,
        failedQueries: 0,
        status: GRAPH_SOURCES.JIRA_AUTHORIZED_FALLBACK,
      },
    });
  }

  // Visible scope index: only items matching authorized shipments or their accessible fix tickets
  // may enter the graph or count toward shipment enrichment.
  const visibleShipmentIds = new Set(list.map((s) => (s.issueId ? String(s.issueId).trim() : '')).filter(Boolean));
  const visibleShipmentKeys = new Set(list.map((s) => s.key.trim().toUpperCase()));
  const visibleFixKeys = new Set();
  for (const s of list) {
    for (const fk of collectFixKeys(s)) {
      visibleFixKeys.add(fk.toUpperCase());
    }
  }

  const targetKeys = new Set();
  const targetById = new Map();
  const targetFixKeyToShipmentKeys = new Map();
  for (const s of targetShipments) {
    const keyUpper = s.key.trim().toUpperCase();
    const idStr = String(s.issueId).trim();
    targetKeys.add(keyUpper);
    targetById.set(idStr, keyUpper);
    for (const fk of collectFixKeys(s)) {
      const fkUpper = fk.toUpperCase();
      if (!targetFixKeyToShipmentKeys.has(fkUpper)) {
        targetFixKeyToShipmentKeys.set(fkUpper, new Set());
      }
      targetFixKeyToShipmentKeys.get(fkUpper).add(keyUpper);
    }
  }

  const twgItems = [];
  const matchedAssignedItems = [];
  const enrichedShipmentKeys = new Set();
  let failedQueries = 0;
  let hasPermissionDenied = false;
  let hasApiError = false;

  const itemPromises = targetShipments.map(async (s) => {
    const issueIdStr = String(s.issueId).trim();
    const sKeyUpper = s.key.trim().toUpperCase();
    const issueAri = `ari:cloud:jira:${cleanCloudId}:issue/${issueIdStr}`;
    try {
      const res = await executeTwgQuery(
        requestTwg,
        GET_JIRA_WORK_ITEM_QUERY,
        { issueAri },
        OP_GET_JIRA_WORK_ITEM,
      );
      if (res.errorKind) {
        failedQueries += 1;
        if (res.errorKind === GRAPH_SOURCES.PERMISSION_DENIED) hasPermissionDenied = true;
        else hasApiError = true;
      }
      const item = res.data?.jiraWorkItem;
      if (item && typeof item === 'object') {
        const itemAri = typeof item.id === 'string' ? item.id.trim() : '';
        const itemIssueId = extractIssueIdFromAri(itemAri, cleanCloudId);
        // Reject items whose ARI belongs to another Jira Cloud site.
        if (itemAri && !itemIssueId) return;
        const itemKeyUpper = typeof item.key === 'string' ? item.key.trim().toUpperCase() : '';
        const matchesQueriedShipment =
          (itemAri && itemAri === issueAri) ||
          (itemIssueId && itemIssueId === issueIdStr) ||
          (!itemAri && itemKeyUpper && itemKeyUpper === sKeyUpper);
        if (matchesQueriedShipment) {
          twgItems.push({ ...item, issueId: issueIdStr });
          enrichedShipmentKeys.add(sKeyUpper);
        }
      }
    } catch (err) {
      failedQueries += 1;
      if (isPermissionError(err)) hasPermissionDenied = true;
      else hasApiError = true;
    }
  });

  const assignedPromise = cleanAccountId
    ? (async () => {
        const userAri = `ari:cloud:identity::user/${cleanAccountId}`;
        try {
          const res = await executeTwgQuery(
            requestTwg,
            GET_ASSIGNED_WORK_QUERY,
            { userAri, first: ASSIGNED_LIMIT },
            OP_GET_ASSIGNED_WORK,
          );
          if (res.errorKind) {
            failedQueries += 1;
            if (res.errorKind === GRAPH_SOURCES.PERMISSION_DENIED) hasPermissionDenied = true;
            else hasApiError = true;
          }
          const edges = res.data?.atlassianUserAssignedJiraWorkItems?.edges;
          if (Array.isArray(edges)) {
            for (const edge of edges) {
              const node = edge?.node;
              if (!node || typeof node !== 'object') continue;
              const nodeAri = typeof node.id === 'string' ? node.id.trim() : '';
              const nodeIssueId = extractIssueIdFromAri(nodeAri, cleanCloudId);
              // Enforce cloudId site isolation so identically keyed issues on other Jira sites cannot pollute this graph.
              if (!nodeIssueId) continue;
              const nodeKeyUpper = typeof node.key === 'string' ? node.key.trim().toUpperCase() : '';
              const matchesVisibleShipment =
                (nodeKeyUpper && visibleShipmentKeys.has(nodeKeyUpper)) ||
                visibleShipmentIds.has(nodeIssueId);
              const matchesVisibleFix = Boolean(nodeKeyUpper && visibleFixKeys.has(nodeKeyUpper));
              if (!matchesVisibleShipment && !matchesVisibleFix) {
                continue;
              }
              matchedAssignedItems.push(node);
              if (nodeKeyUpper && targetKeys.has(nodeKeyUpper)) {
                enrichedShipmentKeys.add(nodeKeyUpper);
              }
              if (nodeIssueId && targetById.has(nodeIssueId)) {
                enrichedShipmentKeys.add(targetById.get(nodeIssueId));
              }
              if (nodeKeyUpper && targetFixKeyToShipmentKeys.has(nodeKeyUpper)) {
                for (const parentShipmentKey of targetFixKeyToShipmentKeys.get(nodeKeyUpper)) {
                  enrichedShipmentKeys.add(parentShipmentKey);
                }
              }
            }
          }
        } catch (err) {
          failedQueries += 1;
          if (isPermissionError(err)) hasPermissionDenied = true;
          else hasApiError = true;
        }
      })()
    : Promise.resolve();

  await Promise.all([...itemPromises, assignedPromise]);

  const queriedShipments = targetShipments.length;
  const enrichedShipments = enrichedShipmentKeys.size;

  let source;
  let note = null;

  if (enrichedShipments > 0 && enrichedShipments === queriedShipments) {
    source = GRAPH_SOURCES.TEAMWORK_GRAPH;
    note =
      failedQueries > 0
        ? `Teamwork Graph enriched all ${enrichedShipments} queried shipment${enrichedShipments === 1 ? '' : 's'} (${failedQueries} auxiliary query error${failedQueries === 1 ? '' : 's'}).`
        : null;
  } else if (enrichedShipments > 0) {
    source = GRAPH_SOURCES.TEAMWORK_GRAPH_PARTIAL;
    note = `Teamwork Graph enriched ${enrichedShipments} of ${queriedShipments} queried shipments${failedQueries > 0 ? ` (${failedQueries} query error${failedQueries === 1 ? '' : 's'})` : ''}. Showing authorized Jira data for remaining shipments.`;
  } else if (hasPermissionDenied) {
    source = GRAPH_SOURCES.PERMISSION_DENIED;
    note = PERMISSION_DENIED_NOTE;
  } else if (hasApiError) {
    source = GRAPH_SOURCES.API_ERROR;
    note = API_ERROR_NOTE;
  } else {
    source = GRAPH_SOURCES.JIRA_AUTHORIZED_FALLBACK;
    note = FALLBACK_SCOPE_NOTE;
  }

  return buildImpactGraph({
    shipments: list,
    twgItems,
    assignedItems: matchedAssignedItems,
    focusKey,
    source,
    note,
    enrichment: {
      queriedShipments,
      enrichedShipments,
      failedQueries,
      status: source,
    },
  });
}
