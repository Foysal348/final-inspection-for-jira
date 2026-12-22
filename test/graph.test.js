import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildImpactGraph } from '../src/core/graph.js';
import {
  OP_GET_ASSIGNED_WORK,
  OP_GET_JIRA_WORK_ITEM,
  getShipmentImpactGraph,
} from '../src/graph.js';

function makeShipment(i, overrides = {}) {
  return {
    issueId: String(1000 + i),
    key: `SHIP-${i}`,
    summary: `Shipment lot ${i}`,
    supplier: `Supplier ${(i % 4) + 1}`,
    projectKey: `PROJ${(i % 3) + 1}`,
    status: i % 3 === 0 ? 'FAIL' : i % 3 === 1 ? 'IN_PROGRESS' : 'PASS',
    blocked: i % 3 !== 2,
    defectsCount: i % 3 === 0 ? 5 : 0,
    fixTicket: i % 3 === 0 ? `FIX-${i}` : null,
    ...overrides,
  };
}

test('buildImpactGraph bounds total nodes to <= 40, emits typed edges, and never fabricates assignees', () => {
  const manyShipments = Array.from({ length: 25 }, (_, idx) => makeShipment(idx + 1));
  const graph = buildImpactGraph({ shipments: manyShipments, source: 'jira-authorized-fallback' });

  assert.ok(graph.nodes.length <= 40, `Expected <= 40 nodes, got ${graph.nodes.length}`);
  assert.equal(graph.stats.nodes, graph.nodes.length);
  assert.equal(graph.stats.edges, graph.edges.length);

  // Zero fabricated assignees when no assignee data is supplied
  assert.equal(graph.stats.assignees, 0);
  assert.equal(graph.nodes.filter((n) => n.type === 'assignee').length, 0);

  // Typed edges present
  const edgeTypes = new Set(graph.edges.map((e) => e.type));
  assert.ok(edgeTypes.has('SUPPLIED_BY'));
  assert.ok(edgeTypes.has('IN_PROJECT'));
  assert.ok(edgeTypes.has('REQUIRES_FIX'));
  assert.ok(!edgeTypes.has('ASSIGNED_TO'));
});

test('buildImpactGraph highlights focusKey path including second-hop fix -> assignee', () => {
  const shipments = [
    makeShipment(1, { supplier: 'Northwind Apparel', projectKey: 'SHIP', status: 'FAIL', blocked: true, fixTicket: 'FIX-1' }),
    makeShipment(2, { supplier: 'Northwind Apparel', projectKey: 'SHIP', status: 'PASS', blocked: false, fixTicket: null }),
    makeShipment(3, { supplier: 'Blue Kiln', projectKey: 'OTHER', status: 'PASS', blocked: false, fixTicket: null }),
  ];

  const twgItems = [
    {
      issueId: '1001',
      key: 'SHIP-1',
      summary: 'Jackets lot',
      webUrl: 'https://example.atlassian.net/browse/SHIP-1',
      status: { name: 'In Review' },
      issueType: { name: 'Shipment' },
      assignee: { accountId: 'acc-qa', name: 'Ava Inspector' },
    },
    {
      issueId: '2001',
      key: 'FIX-1',
      summary: 'Repair seams on Jackets lot',
      webUrl: 'https://example.atlassian.net/browse/FIX-1',
      status: { name: 'In Progress' },
      assignee: { accountId: 'acc-fix', name: 'Leo Rework' },
    },
  ];

  const graph = buildImpactGraph({
    shipments,
    twgItems,
    focusKey: 'ship-1',
    source: 'teamwork-graph',
  });

  assert.equal(graph.focusKey, 'SHIP-1');
  const focusedNode = graph.nodes.find((n) => n.id === 'shipment:SHIP-1');
  assert.ok(focusedNode);
  assert.equal(focusedNode.focused, true);
  assert.equal(focusedNode.inFocusPath, true);
  assert.equal(focusedNode.jiraStatus, 'In Review');
  assert.equal(focusedNode.webUrl, 'https://example.atlassian.net/browse/SHIP-1');

  // Unrelated supplier/project shipment should be excluded when focused
  assert.equal(graph.nodes.find((n) => n.id === 'shipment:SHIP-3'), undefined);

  // Direct neighbor (supplier, project, fix, shipment assignee) and second-hop (fix -> assignee) are in focus path
  assert.equal(graph.nodes.find((n) => n.id === 'fix:FIX-1')?.inFocusPath, true);
  assert.equal(graph.nodes.find((n) => n.id === 'assignee:acc-qa')?.inFocusPath, true);
  assert.equal(graph.nodes.find((n) => n.id === 'assignee:acc-fix')?.inFocusPath, true);
  assert.equal(graph.stats.assignees, 2);

  const assignEdges = graph.edges.filter((e) => e.type === 'ASSIGNED_TO');
  assert.equal(assignEdges.length, 2);
  assert.ok(assignEdges.every((e) => e.inFocusPath === true));
});

test('getShipmentImpactGraph returns source teamwork-graph on real Teamwork Graph responses', async () => {
  const calls = [];
  const mockRequestTwg = async (query, variables, operationName) => {
    calls.push({ query, variables, operationName });
    if (operationName === OP_GET_JIRA_WORK_ITEM) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            jiraWorkItem: {
              id: variables.issueAri,
              key: 'SHIP-1',
              summary: 'Winter Jackets — Northwind Apparel',
              webUrl: 'https://demo.atlassian.net/browse/SHIP-1',
              status: { name: 'Blocked' },
              issueType: { name: 'Task' },
              assignee: { accountId: 'acc-1', name: 'Maya Chen' },
            },
          },
        }),
      };
    }
    if (operationName === OP_GET_ASSIGNED_WORK) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            atlassianUserAssignedJiraWorkItems: {
              edges: [
                {
                  node: {
                    id: 'ari:cloud:jira:cloud-abc:issue/2001',
                    key: 'FIX-1',
                    summary: 'Fix open seams',
                    webUrl: 'https://demo.atlassian.net/browse/FIX-1',
                    status: { name: 'To Do' },
                    assignee: { accountId: 'acc-1', name: 'Maya Chen' },
                  },
                },
              ],
            },
          },
        }),
      };
    }
    throw new Error(`Unexpected operation: ${operationName}`);
  };

  const graph = await getShipmentImpactGraph({
    cloudId: 'cloud-abc',
    accountId: 'acc-1',
    shipments: [
      makeShipment(1, { issueId: '1001', key: 'SHIP-1', supplier: 'Northwind Apparel', projectKey: 'SHIP', status: 'FAIL', blocked: true, fixTicket: 'FIX-1' }),
    ],
    focusKey: 'SHIP-1',
    requestTwg: mockRequestTwg,
  });

  assert.equal(graph.source, 'teamwork-graph');
  assert.equal(graph.note, null);
  assert.deepEqual(graph.enrichment, {
    queriedShipments: 1,
    enrichedShipments: 1,
    failedQueries: 0,
    status: 'teamwork-graph',
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].operationName, OP_GET_JIRA_WORK_ITEM);
  assert.equal(calls[0].variables.issueAri, 'ari:cloud:jira:cloud-abc:issue/1001');
  assert.equal(calls[1].operationName, OP_GET_ASSIGNED_WORK);
  assert.equal(calls[1].variables.userAri, 'ari:cloud:identity::user/acc-1');

  const shipNode = graph.nodes.find((n) => n.id === 'shipment:SHIP-1');
  assert.equal(shipNode.jiraStatus, 'Blocked');
  assert.equal(graph.stats.assignees, 1);
  assert.equal(graph.nodes.find((n) => n.type === 'assignee')?.label, 'Maya Chen');
});

test('getShipmentImpactGraph returns teamwork-graph-partial when only some queried shipments are enriched', async () => {
  const sampleShipments = [
    makeShipment(1, { issueId: '1001', key: 'SHIP-1', status: 'FAIL', blocked: true, fixTicket: 'FIX-1' }),
    makeShipment(2, { issueId: '1002', key: 'SHIP-2', status: 'IN_PROGRESS', blocked: true, fixTicket: null }),
  ];

  const graph = await getShipmentImpactGraph({
    cloudId: 'cloud-abc',
    shipments: sampleShipments,
    requestTwg: async (_query, variables, operationName) => {
      assert.equal(operationName, OP_GET_JIRA_WORK_ITEM);
      if (variables.issueAri === 'ari:cloud:jira:cloud-abc:issue/1001') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              jiraWorkItem: {
                id: variables.issueAri,
                key: 'SHIP-1',
                summary: 'Enriched shipment 1',
                webUrl: 'https://demo.atlassian.net/browse/SHIP-1',
                status: { name: 'Blocked' },
                issueType: { name: 'Task' },
                assignee: { accountId: 'acc-1', name: 'Maya Chen' },
              },
            },
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: { jiraWorkItem: null },
          errors: [{ message: 'Item not accessible', extensions: { classification: 'FORBIDDEN' } }],
        }),
      };
    },
  });

  assert.equal(graph.source, 'teamwork-graph-partial');
  assert.deepEqual(graph.enrichment, {
    queriedShipments: 2,
    enrichedShipments: 1,
    failedQueries: 1,
    status: 'teamwork-graph-partial',
  });
  assert.match(graph.note, /1 of 2 queried shipments/i);
  assert.equal(graph.nodes.find((n) => n.id === 'shipment:SHIP-1')?.jiraStatus, 'Blocked');
  assert.equal(graph.nodes.find((n) => n.id === 'shipment:SHIP-2')?.jiraStatus, null);
});

test('getShipmentImpactGraph classifies HTTP 403/401 and GraphQL FORBIDDEN/PERMISSION errors as permission-denied', async () => {
  const sampleShipments = [
    makeShipment(1, { issueId: '1001', key: 'SHIP-1', status: 'FAIL', blocked: true, fixTicket: 'FIX-1' }),
  ];

  // 1. GraphQL FORBIDDEN / scope error with null data
  const gqlForbiddenGraph = await getShipmentImpactGraph({
    cloudId: 'cloud-abc',
    accountId: 'acc-1',
    shipments: sampleShipments,
    requestTwg: async () => ({
      errors: [{ message: 'Insufficient Teamwork Graph scope', extensions: { classification: 'FORBIDDEN' } }],
      data: null,
    }),
  });
  assert.equal(gqlForbiddenGraph.source, 'permission-denied');
  assert.deepEqual(gqlForbiddenGraph.enrichment, {
    queriedShipments: 1,
    enrichedShipments: 0,
    failedQueries: 2,
    status: 'permission-denied',
  });
  assert.match(gqlForbiddenGraph.note, /read:graph:issue:jira/);
  assert.match(gqlForbiddenGraph.note, /forge install --upgrade/);
  assert.equal(gqlForbiddenGraph.stats.assignees, 0);
  assert.ok(gqlForbiddenGraph.nodes.some((n) => n.id === 'shipment:SHIP-1'));

  // 2. HTTP 403 Forge APIResponse
  const http403Graph = await getShipmentImpactGraph({
    cloudId: 'cloud-abc',
    shipments: sampleShipments,
    requestTwg: async () => ({
      ok: false,
      status: 403,
      json: async () => ({}),
      text: async () => 'Forbidden',
    }),
  });
  assert.equal(http403Graph.source, 'permission-denied');
  assert.deepEqual(http403Graph.enrichment, {
    queriedShipments: 1,
    enrichedShipments: 0,
    failedQueries: 1,
    status: 'permission-denied',
  });
  assert.match(http403Graph.note, /authorized Jira shipment relationships/i);
});

test('getShipmentImpactGraph classifies HTTP 503 and thrown network errors as api-error', async () => {
  const sampleShipments = [
    makeShipment(1, { issueId: '1001', key: 'SHIP-1', status: 'FAIL', blocked: true, fixTicket: 'FIX-1' }),
  ];

  // 1. HTTP 503 Forge APIResponse
  const http503Graph = await getShipmentImpactGraph({
    cloudId: 'cloud-abc',
    shipments: sampleShipments,
    requestTwg: async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
      text: async () => 'Service Unavailable',
    }),
  });
  assert.equal(http503Graph.source, 'api-error');
  assert.deepEqual(http503Graph.enrichment, {
    queriedShipments: 1,
    enrichedShipments: 0,
    failedQueries: 1,
    status: 'api-error',
  });
  assert.ok(http503Graph.nodes.some((n) => n.id === 'shipment:SHIP-1'));

  // 2. Thrown network / unexpected error
  const thrownGraph = await getShipmentImpactGraph({
    cloudId: 'cloud-abc',
    shipments: sampleShipments,
    requestTwg: async () => {
      throw new Error('ECONNRESET: upstream teamwork graph socket closed');
    },
  });
  assert.equal(thrownGraph.source, 'api-error');
  assert.deepEqual(thrownGraph.enrichment, {
    queriedShipments: 1,
    enrichedShipments: 0,
    failedQueries: 1,
    status: 'api-error',
  });
  assert.ok(thrownGraph.nodes.some((n) => n.id === 'shipment:SHIP-1'));
});

test('getShipmentImpactGraph does not let unrelated assignedItems falsely mark teamwork-graph', async () => {
  const sampleShipments = [
    makeShipment(1, { issueId: '1001', key: 'SHIP-1', status: 'FAIL', blocked: true, fixTicket: 'FIX-1' }),
  ];

  const graph = await getShipmentImpactGraph({
    cloudId: 'cloud-abc',
    accountId: 'acc-1',
    shipments: sampleShipments,
    requestTwg: async (_query, _variables, operationName) => {
      if (operationName === OP_GET_JIRA_WORK_ITEM) {
        return { data: { jiraWorkItem: null } };
      }
      if (operationName === OP_GET_ASSIGNED_WORK) {
        return {
          data: {
            atlassianUserAssignedJiraWorkItems: {
              edges: [
                {
                  node: {
                    id: 'ari:cloud:jira:cloud-abc:issue/9999',
                    key: 'UNRELATED-99',
                    summary: 'Unrelated HR onboarding task',
                    webUrl: 'https://demo.atlassian.net/browse/UNRELATED-99',
                    status: { name: 'In Progress' },
                    assignee: { accountId: 'acc-1', name: 'Maya Chen' },
                  },
                },
              ],
            },
          },
        };
      }
      throw new Error(`Unexpected operation: ${operationName}`);
    },
  });

  assert.equal(graph.source, 'jira-authorized-fallback');
  assert.deepEqual(graph.enrichment, {
    queriedShipments: 1,
    enrichedShipments: 0,
    failedQueries: 0,
    status: 'jira-authorized-fallback',
  });
  assert.equal(graph.nodes.some((n) => n.key === 'UNRELATED-99'), false);
  assert.equal(graph.stats.assignees, 0);
});

test('getShipmentImpactGraph falls back to jira-authorized-fallback on empty data or missing cloudId', async () => {
  const sampleShipments = [
    makeShipment(1, { issueId: '1001', key: 'SHIP-1', status: 'FAIL', blocked: true, fixTicket: 'FIX-1' }),
  ];

  // 1. Empty data (no jiraWorkItem returned)
  const emptyDataGraph = await getShipmentImpactGraph({
    cloudId: 'cloud-abc',
    shipments: sampleShipments,
    requestTwg: async () => ({ data: { jiraWorkItem: null } }),
  });
  assert.equal(emptyDataGraph.source, 'jira-authorized-fallback');
  assert.deepEqual(emptyDataGraph.enrichment, {
    queriedShipments: 1,
    enrichedShipments: 0,
    failedQueries: 0,
    status: 'jira-authorized-fallback',
  });
  assert.ok(emptyDataGraph.note);

  // 2. Missing cloudId
  const noCloudGraph = await getShipmentImpactGraph({
    cloudId: '',
    shipments: sampleShipments,
    requestTwg: async () => {
      throw new Error('Should not be called without cloudId');
    },
  });
  assert.equal(noCloudGraph.source, 'jira-authorized-fallback');
  assert.deepEqual(noCloudGraph.enrichment, {
    queriedShipments: 0,
    enrichedShipments: 0,
    failedQueries: 0,
    status: 'jira-authorized-fallback',
  });
  assert.match(noCloudGraph.note, /cloudId/i);
});

test('getShipmentImpactGraph returns source empty on empty shipment list', async () => {
  let called = false;
  const graph = await getShipmentImpactGraph({
    cloudId: 'cloud-abc',
    accountId: 'acc-1',
    shipments: [],
    requestTwg: async () => {
      called = true;
      return {};
    },
  });
  assert.equal(called, false);
  assert.equal(graph.source, 'empty');
  assert.deepEqual(graph.enrichment, {
    queriedShipments: 0,
    enrichedShipments: 0,
    failedQueries: 0,
    status: 'empty',
  });
  assert.equal(graph.stats.nodes, 0);
  assert.equal(graph.stats.edges, 0);
  assert.match(graph.note, /No inspected shipments/i);
});
