import { test } from 'node:test';
import assert from 'node:assert/strict';

test('the backend loads with the real Forge packages', async () => {
  const { handler } = await import('../src/panel.js');
  const { validate } = await import('../src/gate.js');
  assert.equal(typeof handler, 'function');
  assert.equal(typeof (await import('../src/admin.js')).handler, 'function');
  assert.equal(typeof (await import('../src/dashboard.js')).handler, 'function');
  assert.equal(typeof (await import('../src/rovo.js')).getPatterns, 'function');
  assert.equal(typeof (await import('@forge/kvs')).WhereConditions.beginsWith, 'function');
  assert.equal(typeof validate, 'function');
  const { default: pkg, route } = await import('@forge/api');
  assert.equal(typeof (pkg.default ?? pkg).asUser, 'function');
  assert.equal(typeof route, 'function');
  assert.equal(typeof (await import('@forge/kvs')).kvs.transact, 'function');
});
