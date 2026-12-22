import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractOrderQuantity } from '../src/core/quantity.js';
import { emptyState, startRound, addPhoto, setCartonDone, closeRound, pace, gateDecision, RuleError } from '../src/core/inspection.js';
import { drawCartons } from '../src/core/sampling.js';
import { findReusedPhotos } from '../src/core/integrity.js';
import { extractIssueIdFromAri, buildImpactGraph, selectGraphShipments, GRAPH_SOURCES } from '../src/core/graph.js';
import { getShipmentImpactGraph } from '../src/graph.js';
import { defectPatterns, supplierQualityReport, shipmentReadinessReport } from '../src/core/insights.js';
import { buildDashboardData, csvCell, queryShipments, summarizeFilteredShipments } from '../src/core/dashboard.js';

test('extractOrderQuantity rejects negative numbers, ranges, and ratios', () => {
  for (const input of ['-500 pcs', '-2,400 shirts']) {
    const res = extractOrderQuantity(input);
    assert.equal(res.quantity, null, `expected null for "${input}"`);
  }
  for (const input of ['100-500 pcs', '500-1000 shirts', '500/1000 pcs', '100~200 pcs']) {
    const res = extractOrderQuantity(input);
    assert.equal(res.quantity, null, `expected null for "${input}"`);
    assert.equal(res.ambiguous, true, `expected ambiguous=true for "${input}"`);
  }
  // Ensure valid positive quantities with dates/POs still extract cleanly
  assert.equal(extractOrderQuantity('PO-2045 (2026-12-22): 2,400 polo shirts').quantity, 2400);
});

test('gateDecision fails closed on unexpected truthy round.result', () => {
  const state = emptyState();
  startRound(state, {
    setup: { supplier: 'Acme', lotSize: 100, cartonCount: 10 },
    seed: 'seed-gate-fail-closed',
    by: 'u1',
    at: '2026-12-20T00:00:00Z',
  });
  state.rounds[0].result = 'UNKNOWN';
  // Even if sealsIntact were bypassed or before seal check, an unrecognized result must not allow release
  const decision = gateDecision(state);
  assert.equal(decision.allow, false);
});

test('drawCartons rejects non-integer or non-positive sampleSize', () => {
  const cartons = [{ id: 1, pieces: 10 }, { id: 2, pieces: 10 }];
  for (const bad of [NaN, 0, -1, 1.5, Infinity]) {
    assert.throws(() => drawCartons({ cartons, sampleSize: bad, seed: 's1' }), RangeError);
  }
});

test('startRound does not mutate state.setup on invalid plan and pace fails closed on NaN dates', () => {
  const state = emptyState();
  assert.throws(() => startRound(state, {
    setup: { supplier: 'Acme', lotSize: 100, cartonCount: 10, level: 'INVALID' },
    seed: 'seed-1',
    by: 'u1',
    at: '2026-12-20T00:00:00Z',
  }));
  assert.equal(state.setup, null);

  const p = pace({ startedAt: 'not-a-date', cartons: [{ id: 1, take: 5, done: true }] }, '2026-12-20T00:10:00Z');
  assert.equal(p.seconds, 0);
  assert.equal(p.tooFast, true);
});

test('Teamwork Graph enforces cloudId site isolation on ARIs', async () => {
  assert.equal(extractIssueIdFromAri('ari:cloud:jira:site-A:issue/10001', 'site-A'), '10001');
  assert.equal(extractIssueIdFromAri('ari:cloud:jira:site-B:issue/10001', 'site-A'), '');
  assert.equal(extractIssueIdFromAri('https://evil.example/issue/10001', 'site-A'), '');

  const shipments = [{
    issueId: '10001',
    key: 'SHIP-1',
    summary: 'Demo shipment',
    supplier: 'Northwind Apparel',
    projectKey: 'SHIP',
    status: 'FAIL',
    blocked: true,
    defectsCount: 5,
    fixTicket: 'SHIP-2',
  }];

  const graph = await getShipmentImpactGraph({
    cloudId: 'site-A',
    accountId: 'acc-1',
    shipments,
    requestTwg: async (_q, _vars, opName) => {
      if (opName === 'finalInspection_getJiraWorkItem') {
        // Cross-site ARI with same issueId/key must be rejected!
        return {
          ok: true,
          status: 200,
          data: {
            jiraWorkItem: {
              id: 'ari:cloud:jira:site-B:issue/10001',
              key: 'SHIP-1',
              summary: 'WRONG SITE DATA',
              assignee: { accountId: 'x', name: 'Other Site User' },
            },
          },
        };
      }
      return {
        ok: true,
        status: 200,
        data: {
          atlassianUserAssignedJiraWorkItems: {
            edges: [{
              node: {
                id: 'ari:cloud:jira:site-B:issue/10001',
                key: 'SHIP-1',
                summary: 'WRONG SITE ASSIGNED',
                assignee: { accountId: 'x', name: 'Other Site User' },
              },
            }],
          },
        },
      };
    },
  });

  assert.equal(graph.source, GRAPH_SOURCES.JIRA_AUTHORIZED_FALLBACK);
  assert.equal(graph.enrichment.enrichedShipments, 0);
  assert.equal(graph.nodes.some((n) => n.label === 'Other Site User'), false);
});

test('buildImpactGraph filters unauthorized linkedItems, overwrites placeholder fix metadata, and avoids double counting', () => {
  const shipments = [
    { issueId: '1', key: 'SHIP-1', summary: 'Lot 1', supplier: 'Acme', projectKey: 'SHIP', status: 'FAIL', blocked: true, fixTicket: 'SHIP-10' },
    { issueId: '1', key: 'SHIP-1', summary: 'Lot 1 dup', supplier: 'Acme', projectKey: 'SHIP', status: 'FAIL', blocked: true, fixTicket: 'SHIP-10' },
  ];
  const graph = buildImpactGraph({
    shipments,
    twgItems: [{
      issueId: '1',
      key: 'SHIP-1',
      linkedItems: [
        { key: 'SECRET-99', summary: 'Restricted ticket', status: 'Open' },
        { key: 'SHIP-10', summary: 'Real rework summary', status: 'In Progress' },
      ],
    }],
  });

  assert.equal(graph.nodes.some((n) => n.key === 'SECRET-99'), false);
  const fixNode = graph.nodes.find((n) => n.key === 'SHIP-10');
  assert.equal(fixNode.summary, 'Real rework summary');
  assert.equal(fixNode.status, 'In Progress');
  const supNode = graph.nodes.find((n) => n.type === 'supplier');
  assert.equal(supNode.shipmentCount, 1);
});

test('supplierQualityReport merges mixed-case supplier names and defectPatterns survives partial KVS state', () => {
  const mkState = (supplier) => {
    const s = emptyState();
    startRound(s, { setup: { supplier, lotSize: 100, cartonCount: 10 }, seed: `seed-${supplier}`, by: 'u1', at: '2026-12-20T00:00:00Z' });
    return s;
  };
  const raw = [
    { issueId: '1', key: 'SHIP-1', summary: 'A', state: mkState('Northwind Apparel') },
    { issueId: '2', key: 'SHIP-2', summary: 'B', state: mkState('northwind apparel') },
  ];
  const rep = supplierQualityReport(raw, { supplier: 'Northwind Apparel' });
  assert.equal(rep.error, undefined);
  assert.equal(rep.inspectedShipments, 2);

  const partial = defectPatterns([
    { key: 'SHIP-BAD', state: { rounds: [{ defects: [null, { type: 123 }] }] } },
    { key: 'SHIP-NULL', state: null },
  ]);
  assert.equal(partial.shipmentsCounted, 1);
  assert.equal(partial.totalDefectsCounted, 0);
});

test('csvCell neutralizes whitespace and newline formula injection', () => {
  assert.equal(csvCell(' =SUM(A1:A2)'), "' =SUM(A1:A2)");
  assert.equal(csvCell('\n=1+1'), "\"'\n=1+1\"");
  assert.equal(csvCell('\t+cmd'), "'\t+cmd");
  assert.equal(csvCell('  -2+3'), "'  -2+3");
  assert.equal(csvCell('  @SUM(1,1)'), "\"'  @SUM(1,1)\"");
});

test('queryShipments and summarizeFilteredShipments handle float pagination and missing fields safely', () => {
  const minimal = [
    { key: 'SHIP-1', status: 'PASS', canShip: true },
    { key: 'SHIP-2', status: 'FAIL', canShip: false },
    { key: 'SHIP-3', status: 'IN_PROGRESS', canShip: false },
  ];
  const q = queryShipments(minimal, { page: 1.7, pageSize: 2.9, sortBy: 'defects' });
  assert.equal(q.currentPage, 1);
  assert.equal(q.pageSize, 2);
  assert.equal(q.items.length, 2);

  const sum = summarizeFilteredShipments(minimal);
  assert.equal(Number.isNaN(sum.kpis.totalPiecesOrdered), false);
  assert.equal(Number.isNaN(sum.kpis.totalPiecesInspected), false);
  assert.equal(sum.kpis.totalPiecesOrdered, 0);
});

test('manifest.yml declares optional inputs for list-blocked-shipments', () => {
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  const idx = manifest.indexOf('key: list-blocked-shipments');
  assert.ok(idx > -1);
  const block = manifest.slice(idx, idx + 950);
  assert.match(block, /inputs:/);
  assert.match(block, /status:/);
  assert.match(block, /supplier:/);
  assert.match(block, /limit:/);
});

test('addPhoto rejects duplicate photo IDs, findReusedPhotos safely ignores invalid dhash/empty sha256, and startRound throws RuleError on missing seed without mutating setup', () => {
  const s = emptyState();
  assert.throws(() => startRound(s, {
    setup: { supplier: 'Acme', lotSize: 100, cartonCount: 10 },
    seed: '',
    by: 'u1',
    at: '2026-12-20T00:00:00Z',
  }), RuleError);
  assert.equal(s.setup, null);

  startRound(s, {
    setup: { supplier: 'Acme', lotSize: 100, cartonCount: 10 },
    seed: 'valid-seed',
    by: 'u1',
    at: '2026-12-20T00:00:00Z',
  });
  addPhoto(s, { id: 'p1', sha256: 'a'.repeat(64), dhash: 'not-hex', by: 'u1', at: '2026-12-20T00:01:00Z' });
  assert.throws(() => addPhoto(s, { id: 'p1', sha256: 'a'.repeat(64), dhash: null, by: 'u1', at: '2026-12-20T00:02:00Z' }), RuleError);
  assert.deepEqual(findReusedPhotos({ id: 'p2', sha256: '', dhash: 'not-hex' }, [{ id: 'p1', sha256: '', dhash: 'also-bad' }]), []);
});

test('extractOrderQuantity rejects bare multipliers, spaced pcs/carton, unitless Qty ranges, Unicode dashes, and spaced currency; accepts Ship 500 pcs', () => {
  for (const bad of ['400 x 6 pcs', '10 x 200 shirts', '500 pcs x 2', '24 pcs / carton', 'PO-101 Qty: 100-500', 'Order 100 to 500 pcs', 'Order 100—500 pcs', 'Order −500 pcs', '$ 2400 shirts']) {
    const res = extractOrderQuantity(bad);
    assert.equal(res.quantity, null, `expected null for "${bad}"`);
  }
  assert.equal(extractOrderQuantity('Ship 500 pcs').quantity, 500);
});

test('single-shipment supplier that failed Round 1 and passed Round 2 is not labeled no failures recorded yet', () => {
  const s = emptyState();
  startRound(s, { setup: { supplier: 'Rework Co', lotSize: 100, cartonCount: 10 }, seed: 'r1', by: 'u1', at: '2026-12-20T00:00:00Z' });
  for (const c of s.rounds[0].cartons) setCartonDone(s, { cartonId: c.id, done: true });
  s.rounds[0].photos.push({ id: 'p1', sha256: 'b'.repeat(64), dhash: null, by: 'u1', at: '2026-12-20T00:05:00Z' });
  s.rounds[0].defects.push({ id: 'd1', photoId: 'p1', x: 0.5, y: 0.5, piece: 1, severity: 'critical', type: 'Broken needle', by: 'u1', at: '2026-12-20T00:05:01Z' });
  closeRound(s, { by: 'u1', at: '2026-12-20T01:00:00Z' });
  startRound(s, { fixNote: 'Replaced defective units', seed: 'r2', by: 'u1', at: '2026-12-21T00:00:00Z' });
  for (const c of s.rounds[1].cartons) setCartonDone(s, { cartonId: c.id, done: true });
  closeRound(s, { by: 'u1', at: '2026-12-21T01:00:00Z' });

  const rep = supplierQualityReport([{ issueId: '1', key: 'SHIP-1', summary: 'Reworked lot', state: s }], { supplier: 'Rework Co' });
  assert.equal(rep.firstPassYield, 0);
  assert.equal(rep.riskLevel, 'MEDIUM');
  assert.doesNotMatch(rep.riskExplanation, /No failures/i);
});

test('shipmentReadinessReport returns UNKNOWN (never PASS) on unrecognized round.result', () => {
  const s = emptyState();
  startRound(s, { setup: { supplier: 'Acme', lotSize: 100, cartonCount: 10 }, seed: 'u1', by: 'u1', at: '2026-12-20T00:00:00Z' });
  s.rounds[0].result = 'CORRUPTED_STATE';
  const rep = shipmentReadinessReport({ key: 'SHIP-9', state: s });
  assert.equal(rep.inspectionEligible, false);
  assert.notEqual(rep.inspectionResult, 'PASS');
});

test('buildDashboardData survives corrupted KVS records and prototype-key severities', () => {
  const corrupted = {
    issueId: '99',
    key: 'SHIP-99',
    summary: 'Corrupted',
    state: {
      setup: { supplier: 'Bad Data', lotSize: 100, cartonCount: 10, quantityMismatch: {} },
      rounds: [{ no: 1, result: null, defects: [null, { type: 42, severity: 'toString' }, { type: 'Stain', severity: 'constructor' }] }],
    },
  };
  const data = buildDashboardData([corrupted]);
  assert.equal(data.shipments.length, 1);
  assert.equal(data.kpis.bySeverity.critical, 0);
});

test('selectGraphShipments matches suppliers/projects case-insensitively and supplierQualityReport handles supplier named ALL', () => {
  const { selectedShipments } = selectGraphShipments([
    { key: 'SHIP-1', supplier: 'Northwind Apparel', projectKey: 'SHIP', status: 'FAIL' },
    { key: 'GAR-2', supplier: 'northwind apparel', projectKey: 'GAR', status: 'PASS' },
  ], 'SHIP-1');
  assert.equal(selectedShipments.length, 2);

  const s1 = emptyState();
  startRound(s1, { setup: { supplier: 'ALL', lotSize: 100, cartonCount: 10 }, seed: 'a1', by: 'u1', at: '2026-12-20T00:00:00Z' });
  const s2 = emptyState();
  startRound(s2, { setup: { supplier: 'Other Supplier', lotSize: 100, cartonCount: 10 }, seed: 'a2', by: 'u1', at: '2026-12-20T00:00:00Z' });
  const rep = supplierQualityReport([
    { issueId: '1', key: 'SHIP-1', summary: 'A', state: s1 },
    { issueId: '2', key: 'SHIP-2', summary: 'B', state: s2 },
  ], { supplier: 'ALL' });
  assert.equal(rep.supplier, 'ALL');
  assert.equal(rep.inspectedShipments, 1);
});
