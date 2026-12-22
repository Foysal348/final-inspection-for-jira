import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { DEMO, buildDemo } from '../src/core/demo.js';
import {
  emptyState,
  startRound,
  setCartonDone,
  addPhoto,
  addDefect,
  closeRound,
  gateDecision,
} from '../src/core/inspection.js';
import {
  RELEASE_DISCLAIMER,
  blockedShipmentsReport,
  defectPatterns,
  shipmentReadinessReport,
  shipmentReport,
  supplierQualityReport,
} from '../src/core/insights.js';
import {
  getBlocked,
  getReadiness,
  getShipment,
  getSupplierQuality,
} from '../src/rovo.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(__dirname, '..', 'manifest.yml');

let idSeq = 0;
const nextId = () => `mcp-id-${idSeq += 1}`;

function makePassingShipment({ key, supplier, daysAgo = 2, fast = false, now = Date.UTC(2026, 11, 20), fixBefore = false }) {
  const s = emptyState();
  const startMs = now - daysAgo * 86_400_000;
  const startIso = new Date(startMs).toISOString();
  startRound(s, {
    setup: { supplier, lotSize: 100, cartonCount: 5, level: 'II', majorAql: 2.5, minorAql: 4.0 },
    seed: `seed-${key}-1`,
    by: 'acct-1',
    at: startIso,
  });
  if (fixBefore) {
    addPhoto(s, { id: `p-${key}-1`, sha256: `sha-${key}-1`, dhash: null, by: 'acct-1', at: new Date(startMs + 60_000).toISOString() });
    addDefect(s, { id: nextId(), photoId: `p-${key}-1`, x: 0.4, y: 0.5, piece: 1, severity: 'critical', type: 'Broken needle', by: 'acct-1', at: new Date(startMs + 90_000).toISOString() });
    for (const c of s.rounds[0].cartons) setCartonDone(s, { cartonId: c.id, done: true });
    closeRound(s, { by: 'acct-1', at: new Date(startMs + 180_000).toISOString() });
    s.fixes = { 1: { key: `FIX-${key.split('-')[1]}` } };
    startRound(s, {
      fixNote: 'Reworked lot and screened with metal detector.',
      seed: `seed-${key}-2`,
      by: 'acct-1',
      at: new Date(startMs + 3600_000).toISOString(),
    });
    for (const c of s.rounds[1].cartons) setCartonDone(s, { cartonId: c.id, done: true });
    closeRound(s, { by: 'acct-1', at: new Date(startMs + 3900_000).toISOString() });
  } else {
    for (const c of s.rounds[0].cartons) setCartonDone(s, { cartonId: c.id, done: true });
    const closeMs = fast ? startMs + 15_000 : startMs + 300_000;
    closeRound(s, {
      paceNote: fast ? 'Three inspectors checked cartons in parallel.' : undefined,
      by: 'acct-1',
      at: new Date(closeMs).toISOString(),
    });
  }
  return { issueId: key.replace(/\D/g, '') || '1', key, summary: `${supplier} order ${key}`, state: s };
}

function makeDemoShipments() {
  const now = Date.UTC(2026, 11, 18);
  return DEMO.map((demo, i) => {
    const state = buildDemo(demo, {
      photo: demo.photo && { id: `p${i}`, sha256: `h${i}`, dhash: null },
      by: 'acct-1',
      now,
      newId: nextId,
    });
    if (i === 0) state.fixes = { 1: { key: 'FIX-101' } };
    if (i === 2) state.fixes = { 1: { key: 'FIX-103' } };
    return { issueId: String(100 + i), key: `SHIP-${i + 1}`, summary: demo.summary, state };
  });
}

test('manifest registers all 5 MCP tools as read-only GET actions under rovo:mcp', () => {
  const yaml = readFileSync(MANIFEST_PATH, 'utf8');
  const expectedTools = [
    'get-shipment-inspection',
    'list-blocked-shipments',
    'find-defect-patterns',
    'get-supplier-quality-report',
    'get-shipment-readiness',
  ];
  assert.match(yaml, /rovo:mcp:/);
  assert.match(yaml, /app:\r?\n\s+rovo:\r?\n\s+tag:\s*finalqc/);
  for (const tool of expectedTools) {
    assert.match(yaml, new RegExp(`-\\s+${tool}\\b`), `MCP tool ${tool} listed`);
    const actionBlock = new RegExp(`-\\s+key:\\s+${tool}[\\s\\S]*?actionVerb:\\s+GET`);
    assert.match(yaml, actionBlock, `Action ${tool} must have actionVerb: GET`);
  }
});

test('shipmentReport & blockedShipmentsReport filter unauthorized fix tickets via visibleFixKeys', () => {
  const shipments = makeDemoShipments();
  // Without visibleFixKeys (null), fixTicket is preserved
  const unfiltered = shipmentReport({ ...shipments[0], visibleFixKeys: null });
  assert.equal(unfiltered.inspections[0].fixTicket, 'FIX-101');

  // With visibleFixKeys excluding FIX-101, fixTicket is omitted
  const filteredOut = shipmentReport({ ...shipments[0], visibleFixKeys: new Set(['SHIP-1']) });
  assert.equal(filteredOut.inspections[0].fixTicket, undefined);

  // With visibleFixKeys including FIX-101 (case-insensitive), fixTicket is returned
  const filteredIn = shipmentReport({ ...shipments[0], visibleFixKeys: ['fix-101'] });
  assert.equal(filteredIn.inspections[0].fixTicket, 'FIX-101');

  // blockedShipmentsReport filters fixTicket identically
  const blockedHidden = blockedShipmentsReport(shipments, { visibleFixKeys: new Set(['SHIP-1', 'SHIP-4']) });
  const ship1Hidden = blockedHidden.shipments.find((s) => s.key === 'SHIP-1');
  assert.equal(ship1Hidden.fixTicket, null);

  const blockedVisible = blockedShipmentsReport(shipments, { visibleFixKeys: new Set(['SHIP-1', 'FIX-101']) });
  const ship1Visible = blockedVisible.shipments.find((s) => s.key === 'SHIP-1');
  assert.equal(ship1Visible.fixTicket, 'FIX-101');
});

test('blockedShipmentsReport supports status, supplier, limit filters and empty datasets', () => {
  const shipments = makeDemoShipments();
  const onlyFail = blockedShipmentsReport(shipments, { status: 'FAIL' });
  assert.equal(onlyFail.blockedCount, 1);
  assert.equal(onlyFail.shipments[0].key, 'SHIP-1');

  const onlyInProgress = blockedShipmentsReport(shipments, { status: 'IN_PROGRESS' });
  assert.equal(onlyInProgress.blockedCount, 1);
  assert.equal(onlyInProgress.shipments[0].key, 'SHIP-4');

  const bySupplier = blockedShipmentsReport(shipments, { supplier: 'northwind' });
  assert.equal(bySupplier.blockedCount, 1);
  assert.equal(bySupplier.shipments[0].key, 'SHIP-1');

  const limited = blockedShipmentsReport(shipments, { limit: 1 });
  assert.equal(limited.blockedCount, 2);
  assert.equal(limited.returnedCount, 1);

  const empty = blockedShipmentsReport([]);
  assert.deepEqual(empty, { blockedCount: 0, returnedCount: 0, shipments: [] });
});

test('shipmentReadinessReport covers all 6 states and stays consistent with gateDecision(state).allow', () => {
  const shipments = makeDemoShipments();

  // 1. FAIL
  const failState = shipments[0].state;
  const failRep = shipmentReadinessReport({
    key: 'SHIP-1',
    summary: shipments[0].summary,
    state: failState,
    visibleFixKeys: new Set(['SHIP-1', 'FIX-101']),
  });
  assert.equal(failRep.inspectionEligible, gateDecision(failState).allow);
  assert.equal(failRep.inspectionEligible, false);
  assert.equal(failRep.inspectionResult, 'FAIL');
  assert.equal(failRep.majorDefects, 8);
  assert.equal(failRep.majorLimit, 7);
  assert.equal(failRep.correctiveAction, 'FIX-101');
  assert.equal(failRep.sealsIntact, true);
  assert.equal(failRep.releaseDisclaimer, RELEASE_DISCLAIMER);
  assert.ok(failRep.nextSteps.some((s) => s.includes('FIX-101')));

  // Unauthorized fix ticket is hidden in readiness report too
  const failRepHidden = shipmentReadinessReport({
    key: 'SHIP-1',
    summary: shipments[0].summary,
    state: failState,
    visibleFixKeys: new Set(['SHIP-1']),
  });
  assert.equal(failRepHidden.correctiveAction, null);

  // 2. PASS (normal & fast-pass)
  const passState = shipments[1].state;
  const passRep = shipmentReadinessReport({ key: 'SHIP-2', summary: shipments[1].summary, state: passState });
  assert.equal(passRep.inspectionEligible, gateDecision(passState).allow);
  assert.equal(passRep.inspectionEligible, true);
  assert.equal(passRep.inspectionResult, 'PASS');
  assert.equal(passRep.completion.percent, 100);
  assert.equal(passRep.sealsIntact, true);

  const fastShip = makePassingShipment({ key: 'SHIP-FAST', supplier: 'SpeedCo', fast: true });
  const fastRep = shipmentReadinessReport({ key: fastShip.key, summary: fastShip.summary, state: fastShip.state });
  assert.equal(fastRep.inspectionEligible, gateDecision(fastShip.state).allow);
  assert.equal(fastRep.inspectionResult, 'PASS');
  assert.ok(fastRep.nextSteps.some((s) => s.includes('fast-pass note')));

  // 3. IN_PROGRESS
  const openState = shipments[3].state;
  const openRep = shipmentReadinessReport({ key: 'SHIP-4', summary: shipments[3].summary, state: openState });
  assert.equal(openRep.inspectionEligible, gateDecision(openState).allow);
  assert.equal(openRep.inspectionEligible, false);
  assert.equal(openRep.inspectionResult, 'IN_PROGRESS');
  assert.ok(openRep.completion.percent < 100);
  assert.ok(openRep.nextSteps[0].includes('remaining'));

  // 4. NOT_STARTED
  const notStartedState = shipments[4].state;
  const notStartedRep = shipmentReadinessReport({ key: 'SHIP-5', summary: shipments[4].summary, state: notStartedState });
  assert.equal(notStartedRep.inspectionEligible, gateDecision(notStartedState).allow);
  assert.equal(notStartedRep.inspectionEligible, false);
  assert.equal(notStartedRep.inspectionResult, 'NOT_STARTED');
  assert.equal(notStartedRep.completion.inspectedPieces, 0);
  assert.equal(notStartedRep.majorLimit, null);

  // 5. TAMPERED
  const tamperedState = structuredClone(shipments[1].state);
  tamperedState.rounds[0].counts.major = 42;
  const tamperedRep = shipmentReadinessReport({ key: 'SHIP-TAMP', summary: 'Tampered lot', state: tamperedState });
  assert.equal(tamperedRep.inspectionEligible, gateDecision(tamperedState).allow);
  assert.equal(tamperedRep.inspectionEligible, false);
  assert.equal(tamperedRep.inspectionResult, 'TAMPERED');
  assert.equal(tamperedRep.sealsIntact, false);
  assert.ok(tamperedRep.nextSteps[0].includes('Jira administrator'));

  // 6. FIX_TICKET
  const fixRep = shipmentReadinessReport({ key: 'FIX-101', summary: 'Fix seams', state: emptyState(), isFix: true });
  assert.equal(fixRep.inspectionEligible, true);
  assert.equal(fixRep.inspectionResult, 'FIX_TICKET');
  assert.equal(fixRep.releaseDisclaimer, RELEASE_DISCLAIMER);
});

test('supplierQualityReport enforces <3 limited-sample guard, calculates re-inspection rate, dateRange, and partial flags', () => {
  const now = Date.UTC(2026, 11, 20);

  // 1 passing shipment -> must NOT be classified as reliable LOW
  const onePass = [makePassingShipment({ key: 'SHIP-10', supplier: 'Alpine Goods', daysAgo: 2, now })];
  const rep1 = supplierQualityReport(onePass, { supplier: 'Alpine Goods', dateRange: 'all', now });
  assert.equal(rep1.inspectedShipments, 1);
  assert.equal(rep1.riskLevel, 'INSUFFICIENT_DATA');
  assert.match(rep1.riskExplanation, /Limited sample \(1 inspected shipment\)/);
  assert.equal(rep1.reInspectionCount, 0);
  assert.equal(rep1.reInspectionRate, 0);

  // 2 passing shipments -> still < 3, must NOT be classified as LOW
  const twoPass = [
    ...onePass,
    makePassingShipment({ key: 'SHIP-11', supplier: 'Alpine Goods', daysAgo: 4, now }),
  ];
  const rep2 = supplierQualityReport(twoPass, { supplier: 'Alpine Goods', dateRange: 'all', now });
  assert.equal(rep2.inspectedShipments, 2);
  assert.equal(rep2.riskLevel, 'INSUFFICIENT_DATA');
  assert.match(rep2.riskExplanation, /Limited sample \(2 inspected shipments\)/);

  // 3 passing shipments -> now >= 3, classified as LOW
  const threePass = [
    ...twoPass,
    makePassingShipment({ key: 'SHIP-12', supplier: 'Alpine Goods', daysAgo: 15, now }),
  ];
  const rep3 = supplierQualityReport(threePass, { supplier: 'Alpine Goods', dateRange: 'all', now });
  assert.equal(rep3.inspectedShipments, 3);
  assert.equal(rep3.riskLevel, 'LOW');
  assert.equal(rep3.firstPassYield, 100);
  assert.equal(rep3.latestPassRate, 100);

  // dateRange: '7d' excludes the 15-day-old shipment -> back to 2 shipments (INSUFFICIENT_DATA)
  const rep7d = supplierQualityReport(threePass, { supplier: 'Alpine Goods', dateRange: '7d', now });
  assert.equal(rep7d.inspectedShipments, 2);
  assert.equal(rep7d.riskLevel, 'INSUFFICIENT_DATA');

  // Re-inspection rate calculation + partial dataset flag
  const withReinspection = [
    makePassingShipment({ key: 'SHIP-20', supplier: 'Northwind Apparel', daysAgo: 1, now, fixBefore: true }),
    makePassingShipment({ key: 'SHIP-21', supplier: 'Northwind Apparel', daysAgo: 2, now, fixBefore: false }),
  ];
  const repRe = supplierQualityReport(withReinspection, {
    supplier: 'northwind',
    dateRange: '30d',
    now,
    hasMore: true,
    maxScan: 500,
  });
  assert.equal(repRe.supplier, 'Northwind Apparel');
  assert.equal(repRe.inspectedShipments, 2);
  assert.equal(repRe.reInspectionCount, 1);
  assert.equal(repRe.reInspectionRate, 50);
  assert.equal(repRe.firstPassYield, 50);
  assert.equal(repRe.latestPassRate, 100);
  assert.equal(repRe.dataCompleteness.complete, false);
  assert.match(repRe.partial, /first 500/);

  // Ambiguous partial supplier name returns an error
  const multi = [
    makePassingShipment({ key: 'SHIP-30', supplier: 'Northwind Apparel', daysAgo: 1, now }),
    makePassingShipment({ key: 'SHIP-31', supplier: 'Northwind Footwear', daysAgo: 1, now }),
  ];
  const ambig = supplierQualityReport(multi, { supplier: 'Northwind', now });
  assert.match(ambig.error, /Multiple suppliers matched/);

  // Empty dataset / unknown supplier
  const emptyRep = supplierQualityReport([], { supplier: 'Unknown Co', dateRange: 'all', now, hasMore: false });
  assert.equal(emptyRep.inspectedShipments, 0);
  assert.equal(emptyRep.riskLevel, 'INSUFFICIENT_DATA');
  assert.equal(emptyRep.firstPassYield, null);
  assert.equal(emptyRep.reInspectionRate, null);
  assert.equal(emptyRep.dataCompleteness.complete, true);
});

test('defectPatterns returns zeroed totals on empty dataset', () => {
  const res = defectPatterns([]);
  assert.equal(res.shipmentsCounted, 0);
  assert.equal(res.totalRoundsCounted, 0);
  assert.equal(res.totalDefectsCounted, 0);
  assert.deepEqual(res.severityDistribution, { critical: 0, major: 0, minor: 0 });
  assert.deepEqual(res.suppliers, []);
  assert.deepEqual(res.topDefects, []);
  assert.deepEqual(res.passedTooFast, []);
  assert.deepEqual(res.tamperedShipments, []);
});

test('rovo.js handlers validate missing/malformed keys, missing context, invalid dateRange, and invalid status before calling Jira', async () => {
  // getShipment: missing key & missing Jira context
  assert.match((await getShipment({})).error, /Jira key/i);
  assert.match((await getShipment({ context: {} })).error, /Jira key/i);
  assert.match((await getShipment({ shipmentKey: 'invalid key!' })).error, /Jira key/i);
  assert.match((await getShipment({ shipmentKey: '12345' })).error, /Jira key/i);

  // getReadiness: missing/malformed keys
  assert.match((await getReadiness({})).error, /valid Jira shipment issue key/i);
  assert.match((await getReadiness({ shipmentKey: '   ' })).error, /valid Jira shipment issue key/i);
  assert.match((await getReadiness({ shipmentKey: 'bad-key-format' })).error, /valid Jira shipment issue key/i);
  assert.match((await getReadiness({ context: { jira: {} } })).error, /valid Jira shipment issue key/i);

  // getSupplierQuality: missing/oversized supplier and invalid dateRange
  assert.match((await getSupplierQuality({})).error, /supplier name/i);
  assert.match((await getSupplierQuality({ supplier: '   ' })).error, /supplier name/i);
  assert.match((await getSupplierQuality({ supplier: 'A'.repeat(81) })).error, /supplier name/i);
  assert.match((await getSupplierQuality({ supplier: 'Northwind', dateRange: '365d' })).error, /Invalid dateRange/i);
  assert.match((await getSupplierQuality({ supplier: 'Northwind', dateRange: 'yesterday' })).error, /Invalid dateRange/i);

  // getBlocked: invalid status filter
  assert.match((await getBlocked({ status: 'PASS' })).error, /Invalid status filter/i);
  assert.match((await getBlocked({ status: 'UNKNOWN' })).error, /Invalid status filter/i);
});
