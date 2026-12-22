import { test } from 'node:test';
import assert from 'node:assert/strict';

test('the backend loads with the real Forge packages', async () => {
  const { handler } = await import('../src/panel.js');
  const { validate } = await import('../src/gate.js');
  assert.equal(typeof handler, 'function');
  assert.equal(typeof (await import('../src/admin.js')).handler, 'function');
  assert.equal(typeof (await import('../src/dashboard.js')).handler, 'function');
  const rovo = await import('../src/rovo.js');
  assert.equal(typeof rovo.getShipment, 'function');
  assert.equal(typeof rovo.getBlocked, 'function');
  assert.equal(typeof rovo.getPatterns, 'function');
  assert.equal(typeof rovo.getSupplierQuality, 'function');
  assert.equal(typeof rovo.getReadiness, 'function');
  assert.equal(typeof (await import('../src/graph.js')).getShipmentImpactGraph, 'function');
  assert.equal(typeof (await import('@forge/kvs')).WhereConditions.beginsWith, 'function');
  assert.equal(typeof validate, 'function');
  const { default: pkg, route } = await import('@forge/api');
  assert.equal(typeof (pkg.default ?? pkg).asUser, 'function');
  assert.equal(typeof route, 'function');
  assert.equal(typeof (await import('@forge/kvs')).kvs.transact, 'function');
});
