// Pure, deterministic relationship graph builder for the Shipment Impact Explorer.
// Zero external calls — combines authorized Jira shipment records with optional
// Atlassian Teamwork Graph enrichment (jiraWorkItem & atlassianUserAssignedJiraWorkItems).

export const GRAPH_SOURCES = {
  TEAMWORK_GRAPH: 'teamwork-graph',
  TEAMWORK_GRAPH_PARTIAL: 'teamwork-graph-partial',
  PERMISSION_DENIED: 'permission-denied',
  API_ERROR: 'api-error',
  JIRA_AUTHORIZED_FALLBACK: 'jira-authorized-fallback',
  EMPTY: 'empty',
};

const STATUS_ORDER = { TAMPERED: 0, FAIL: 1, IN_PROGRESS: 2, PASS: 3 };
const MAX_TOTAL_NODES = 40;
const MAX_UNFOCUSED_SHIPMENTS = 12;
const MAX_FOCUSED_RELATED_SHIPMENTS = 5;

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function extractIssueIdFromAri(ari, expectedCloudId = null) {
  const str = cleanText(ari);
  if (!str) return '';
  const match = str.match(/^ari:cloud:jira:([^:]+):issue\/([^/?#]+)$/);
  if (!match) return '';
  if (expectedCloudId && match[1] !== cleanText(expectedCloudId)) return '';
  return match[2];
}

function extractAssignee(raw) {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const name = raw.trim();
    return name ? { name, accountId: null } : null;
  }
  if (typeof raw === 'object') {
    const name = cleanText(raw.name || raw.displayName);
    const accountId = cleanText(raw.accountId || raw.id) || null;
    if (!name) return null;
    return { name, accountId };
  }
  return null;
}

function extractStatusName(raw) {
  if (!raw) return null;
  if (typeof raw === 'string') return raw.trim() || null;
  if (typeof raw === 'object') return cleanText(raw.name) || null;
  return null;
}

function extractIssueTypeName(raw) {
  if (!raw) return null;
  if (typeof raw === 'string') return raw.trim() || null;
  if (typeof raw === 'object') return cleanText(raw.name) || null;
  return null;
}

function isBlockedShipment(s) {
  if (typeof s.blocked === 'boolean') return s.blocked;
  if (typeof s.canShip === 'boolean') return !s.canShip;
  return s.status !== 'PASS';
}

function compareShipmentsStable(a, b) {
  const aOrder = STATUS_ORDER[a.status] ?? 9;
  const bOrder = STATUS_ORDER[b.status] ?? 9;
  if (aOrder !== bOrder) return aOrder - bOrder;

  const aDef = Number(a.defectsCount ?? a.totalDefectsAllRounds ?? 0);
  const bDef = Number(b.defectsCount ?? b.totalDefectsAllRounds ?? 0);
  if (bDef !== aDef) return bDef - aDef;

  return cleanText(a.key).localeCompare(cleanText(b.key), undefined, { numeric: true });
}

function sortShipmentsByPriority(shipments) {
  return [...shipments].sort(compareShipmentsStable);
}

export function selectGraphShipments(shipments, focusKey = null) {
  const validShipments = Array.isArray(shipments)
    ? shipments.filter((s) => s && cleanText(s.key))
    : [];
  const normalizedFocus = cleanText(focusKey) || null;
  const focusUpper = normalizedFocus ? normalizedFocus.toUpperCase() : null;
  const prioritized = sortShipmentsByPriority(validShipments);
  const focusedShipment = focusUpper
    ? prioritized.find((s) => cleanText(s.key).toUpperCase() === focusUpper) || null
    : null;

  let selectedShipments;
  if (focusedShipment) {
    const related = prioritized.filter((s) => {
      if (s === focusedShipment) return false;
      const sameSupplier = cleanText(s.supplier) && cleanText(s.supplier).toLowerCase() === cleanText(focusedShipment.supplier).toLowerCase();
      const sameProject = cleanText(s.projectKey) && cleanText(s.projectKey).toUpperCase() === cleanText(focusedShipment.projectKey).toUpperCase();
      return sameSupplier || sameProject;
    }).slice(0, MAX_FOCUSED_RELATED_SHIPMENTS);
    // Keep shipment positions fixed in deterministic order so only the focused node & connecting lines shift.
    selectedShipments = [focusedShipment, ...related].sort(compareShipmentsStable);
  } else {
    selectedShipments = prioritized.slice(0, MAX_UNFOCUSED_SHIPMENTS);
  }
  return { validShipments, normalizedFocus, focusUpper, focusedShipment, selectedShipments };
}

export function collectFixKeys(shipment) {
  const keys = new Set();
  const primary = cleanText(shipment.fixTicket);
  if (primary) keys.add(primary);
  if (Array.isArray(shipment.rounds)) {
    for (const r of shipment.rounds) {
      const fk = cleanText(r?.fixTicket);
      if (fk) keys.add(fk);
    }
  }
  return [...keys];
}

function indexTwgItems(items) {
  const byIssueId = new Map();
  const byKey = new Map();
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const issueId = cleanText(item.issueId) || extractIssueIdFromAri(item.id);
    const key = cleanText(item.key).toUpperCase();
    if (issueId) byIssueId.set(issueId, item);
    if (key) byKey.set(key, item);
  }
  return { byIssueId, byKey };
}

function mergeTwgLookup(primary, secondary, shipment) {
  const sid = cleanText(shipment.issueId);
  const skey = cleanText(shipment.key).toUpperCase();
  const a = (sid && primary.byIssueId.get(sid)) || (skey && primary.byKey.get(skey)) || null;
  const b = (sid && secondary.byIssueId.get(sid)) || (skey && secondary.byKey.get(skey)) || null;
  if (!a && !b) return null;
  return {
    ...(b || {}),
    ...(a || {}),
    assignee: extractAssignee(a?.assignee) || extractAssignee(b?.assignee),
    status: extractStatusName(a?.status) || extractStatusName(b?.status),
    issueType: extractIssueTypeName(a?.issueType) || extractIssueTypeName(b?.issueType),
    webUrl: cleanText(a?.webUrl) || cleanText(b?.webUrl) || null,
    linkedItems: [
      ...(Array.isArray(a?.linkedItems) ? a.linkedItems : []),
      ...(Array.isArray(a?.childItems) ? a.childItems : []),
      ...(Array.isArray(b?.linkedItems) ? b.linkedItems : []),
      ...(Array.isArray(b?.childItems) ? b.childItems : []),
    ],
  };
}

/**
 * Builds a bounded, layered relationship graph connecting suppliers, projects,
 * shipments, corrective fix tickets, and real assignees.
 */
export function buildImpactGraph({
  shipments = [],
  twgItems = [],
  assignedItems = [],
  focusKey = null,
  source = GRAPH_SOURCES.TEAMWORK_GRAPH,
  note = null,
  enrichment = null,
} = {}) {
  const {
    validShipments,
    normalizedFocus,
    focusUpper,
    focusedShipment,
    selectedShipments,
  } = selectGraphShipments(shipments, focusKey);

  const effectiveSource = validShipments.length === 0 ? GRAPH_SOURCES.EMPTY : source;

  const visibleShipmentIds = new Set(validShipments.map((s) => cleanText(s.issueId)).filter(Boolean));
  const visibleShipmentKeys = new Set(validShipments.map((s) => cleanText(s.key).toUpperCase()).filter(Boolean));
  const visibleFixKeys = new Set();
  for (const s of validShipments) {
    for (const fk of collectFixKeys(s)) {
      visibleFixKeys.add(fk.toUpperCase());
    }
  }

  // Only allow assignedItems that match a visible shipment or an accessible fix ticket.
  const safeAssignedItems = (Array.isArray(assignedItems) ? assignedItems : []).filter((item) => {
    if (!item || typeof item !== 'object') return false;
    const key = cleanText(item.key).toUpperCase();
    const issueId = cleanText(item.issueId) || extractIssueIdFromAri(item.id);
    return (
      (key && (visibleShipmentKeys.has(key) || visibleFixKeys.has(key))) ||
      (issueId && visibleShipmentIds.has(issueId))
    );
  });

  const twgIndex = indexTwgItems(Array.isArray(twgItems) ? twgItems : []);
  const assignedIndex = indexTwgItems(safeAssignedItems);

  const nodeMap = new Map();
  const edgeMap = new Map();

  function addNode(node) {
    if (nodeMap.has(node.id)) return nodeMap.get(node.id);
    if (nodeMap.size >= MAX_TOTAL_NODES) return null;
    nodeMap.set(node.id, node);
    return node;
  }

  function addEdge(type, from, to, meta = {}) {
    if (!from || !to || from === to) return null;
    if (!nodeMap.has(from) || !nodeMap.has(to)) return null;
    const id = `${type}:${from}->${to}`;
    if (edgeMap.has(id)) return null;
    const edge = { id, type, from, to, ...meta };
    edgeMap.set(id, edge);
    return edge;
  }

  function ensureSupplier(name) {
    const label = cleanText(name) || 'Unassigned supplier';
    const id = `supplier:${label.toLowerCase()}`;
    return addNode({
      id,
      type: 'supplier',
      key: label,
      label,
      layer: 0,
      shipmentCount: 0,
      blockedCount: 0,
    });
  }

  function ensureProject(projectKey) {
    const key = cleanText(projectKey);
    if (!key) return null;
    const id = `project:${key.toUpperCase()}`;
    return addNode({
      id,
      type: 'project',
      key,
      label: key,
      layer: 1,
      shipmentCount: 0,
      blockedCount: 0,
    });
  }

  function ensureAssignee(assignee) {
    if (!assignee || !assignee.name) return null;
    const key = assignee.accountId || assignee.name.toLowerCase();
    const id = `assignee:${key}`;
    return addNode({
      id,
      type: 'assignee',
      key: assignee.name,
      label: assignee.name,
      accountId: assignee.accountId || null,
      layer: 3,
      itemCount: 0,
    });
  }

  const fixPlaceholderState = new Map();
  function ensureFix(fixKey, { summary = null, status = null, webUrl = null, parentKey = null } = {}) {
    const key = cleanText(fixKey);
    if (!key) return null;
    const id = `fix:${key.toUpperCase()}`;
    const existing = nodeMap.get(id);
    if (existing) {
      const ph = fixPlaceholderState.get(id);
      if (summary && (!existing.summary || ph?.summary)) {
        existing.summary = summary;
        if (ph) ph.summary = false;
      }
      if (status && (!existing.status || ph?.status)) {
        existing.status = status;
        if (ph) ph.status = false;
      }
      if (webUrl && !existing.webUrl) existing.webUrl = webUrl;
      return existing;
    }
    const created = addNode({
      id,
      type: 'fix',
      key,
      label: key,
      summary: summary || `Corrective fix for ${parentKey || 'shipment'}`,
      status: status || 'OPEN',
      parentKey: parentKey || null,
      webUrl: webUrl || null,
      layer: 3,
    });
    if (created) {
      fixPlaceholderState.set(id, { summary: !summary, status: !status });
    }
    return created;
  }

  // Pass 1: Add shipment nodes first so they are never crowded out by the 40-node cap.
  const shipmentRecords = [];
  const seenShipmentIds = new Set();
  for (const s of selectedShipments) {
    const key = cleanText(s.key);
    const id = `shipment:${key.toUpperCase()}`;
    if (seenShipmentIds.has(id)) continue;
    seenShipmentIds.add(id);
    const blocked = isBlockedShipment(s);
    const enriched = mergeTwgLookup(twgIndex, assignedIndex, s);
    const assignee = enriched?.assignee || extractAssignee(s.assignee);
    const isFocused = Boolean(focusUpper && key.toUpperCase() === focusUpper);

    const node = addNode({
      id,
      type: 'shipment',
      key,
      label: key,
      summary: cleanText(s.summary) || cleanText(enriched?.summary) || key,
      status: cleanText(s.status) || 'IN_PROGRESS',
      jiraStatus: enriched?.status || null,
      issueType: enriched?.issueType || null,
      supplier: cleanText(s.supplier) || 'Unassigned supplier',
      projectKey: cleanText(s.projectKey) || null,
      blocked,
      defectsCount: Number(s.defectsCount ?? s.totalDefectsAllRounds ?? 0),
      issueId: cleanText(s.issueId) || null,
      fixTicket: cleanText(s.fixTicket) || null,
      webUrl: enriched?.webUrl || cleanText(s.webUrl) || null,
      focused: isFocused,
      layer: 2,
    });
    if (node) shipmentRecords.push({ shipment: s, node, enriched, assignee });
  }

  // Pass 2: Connect suppliers, projects, corrective fix tickets, and real assignees.
  for (const { shipment, node, enriched, assignee } of shipmentRecords) {
    const supplierNode = ensureSupplier(node.supplier);
    if (supplierNode && addEdge('SUPPLIED_BY', node.id, supplierNode.id)) {
      supplierNode.shipmentCount += 1;
      if (node.blocked) supplierNode.blockedCount += 1;
    }

    if (node.projectKey) {
      const projectNode = ensureProject(node.projectKey);
      if (projectNode && addEdge('IN_PROJECT', node.id, projectNode.id)) {
        projectNode.shipmentCount += 1;
        if (node.blocked) projectNode.blockedCount += 1;
      }
    }

    if (assignee) {
      const assigneeNode = ensureAssignee(assignee);
      if (assigneeNode && addEdge('ASSIGNED_TO', node.id, assigneeNode.id)) {
        assigneeNode.itemCount += 1;
      }
    }

    // Corrective fix tickets from authorized shipment records
    const fixKeys = collectFixKeys(shipment);
    for (const fk of fixKeys) {
      const fkUpper = fk.toUpperCase();
      const twgFix = twgIndex.byKey.get(fkUpper) || assignedIndex.byKey.get(fkUpper) || null;
      const fixNode = ensureFix(fk, {
        summary: cleanText(twgFix?.summary) || null,
        status: extractStatusName(twgFix?.status),
        webUrl: cleanText(twgFix?.webUrl) || null,
        parentKey: node.key,
      });
      if (fixNode) {
        addEdge('REQUIRES_FIX', node.id, fixNode.id);
        const fixAssignee = extractAssignee(twgFix?.assignee);
        if (fixAssignee) {
          const fixAssigneeNode = ensureAssignee(fixAssignee);
          if (fixAssigneeNode && addEdge('ASSIGNED_TO', fixNode.id, fixAssigneeNode.id)) {
            fixAssigneeNode.itemCount += 1;
          }
        }
      }
    }

    // Linked/child items surfaced by Teamwork Graph — restricted strictly to accessible fix tickets
    if (enriched?.linkedItems?.length) {
      for (const linked of enriched.linkedItems) {
        const lKey = cleanText(linked?.key);
        const lKeyUpper = lKey.toUpperCase();
        if (!lKey || lKeyUpper === node.key.toUpperCase()) continue;
        if (!visibleFixKeys.has(lKeyUpper) || visibleShipmentKeys.has(lKeyUpper)) continue;
        const fixNode = ensureFix(lKey, {
          summary: cleanText(linked?.summary) || null,
          status: extractStatusName(linked?.status),
          webUrl: cleanText(linked?.webUrl) || null,
          parentKey: node.key,
        });
        if (fixNode) {
          addEdge('REQUIRES_FIX', node.id, fixNode.id);
          const linkedAssignee = extractAssignee(linked?.assignee);
          if (linkedAssignee) {
            const linkedAssigneeNode = ensureAssignee(linkedAssignee);
            if (linkedAssigneeNode && addEdge('ASSIGNED_TO', fixNode.id, linkedAssigneeNode.id)) {
              linkedAssigneeNode.itemCount += 1;
            }
          }
        }
      }
    }
  }

  // Mark focus path if a shipment is focused
  const focusedId = focusedShipment ? `shipment:${cleanText(focusedShipment.key).toUpperCase()}` : null;
  const focusNeighborIds = new Set();
  if (focusedId && nodeMap.has(focusedId)) {
    focusNeighborIds.add(focusedId);
    for (const edge of edgeMap.values()) {
      if (edge.from === focusedId || edge.to === focusedId) {
        edge.inFocusPath = true;
        focusNeighborIds.add(edge.from);
        focusNeighborIds.add(edge.to);
      }
    }
    // Second hop: fix ticket -> assignee for focused shipment
    for (const edge of edgeMap.values()) {
      if (edge.type === 'ASSIGNED_TO' && focusNeighborIds.has(edge.from)) {
        edge.inFocusPath = true;
        focusNeighborIds.add(edge.to);
      }
    }
    for (const n of nodeMap.values()) {
      n.inFocusPath = focusNeighborIds.has(n.id);
    }
  }

  const nodes = [...nodeMap.values()];
  const edges = [...edgeMap.values()];

  const stats = {
    nodes: nodes.length,
    edges: edges.length,
    blockedShipments: nodes.filter((n) => n.type === 'shipment' && n.blocked).length,
    linkedFixes: nodes.filter((n) => n.type === 'fix').length,
    projects: nodes.filter((n) => n.type === 'project').length,
    assignees: nodes.filter((n) => n.type === 'assignee').length,
  };

  const matchedShipmentCount = shipmentRecords.filter(({ shipment, enriched }) => {
    if (enriched) return true;
    return collectFixKeys(shipment).some((fk) => {
      const upper = fk.toUpperCase();
      return twgIndex.byKey.has(upper) || assignedIndex.byKey.has(upper);
    });
  }).length;

  const normalizedEnrichment = enrichment && typeof enrichment === 'object'
    ? {
        queriedShipments: Number(enrichment.queriedShipments ?? 0),
        enrichedShipments: Number(enrichment.enrichedShipments ?? 0),
        failedQueries: Number(enrichment.failedQueries ?? 0),
        status: cleanText(enrichment.status) || effectiveSource,
      }
    : {
        queriedShipments: validShipments.length === 0 ? 0 : selectedShipments.length,
        enrichedShipments: validShipments.length === 0 ? 0 : matchedShipmentCount,
        failedQueries: 0,
        status: effectiveSource,
      };

  return {
    source: effectiveSource,
    note: note || null,
    focusKey: focusedShipment ? cleanText(focusedShipment.key) : normalizedFocus,
    enrichment: normalizedEnrichment,
    stats,
    nodes,
    edges,
  };
}
