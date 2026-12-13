import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { attachAuditStore } from '../auth/audit.mjs';
import { permissionsFor } from '../auth/permissions.mjs';
import { auditCategories, auditCategory, auditCategoryLabel, isAuditCategory } from './categories.mjs';

test('assigns one described category to every permission and recorded operation', () => {
  const permissions = permissionsFor(['reception', 'clinico', 'contabilita', 'amministratore', 'esportazione']);
  for (const operation of [...permissions, 'auth:login', 'auth:logout', 'booking:request', 'hl7:inbound', 'messages:receive', 'reports:write']) {
    const category = auditCategory(operation);
    assert.ok(isAuditCategory(category) && category !== 'other', operation + ' → ' + category);
  }
  assert.equal(new Set(auditCategories.map(item => item.id)).size, auditCategories.length);
  assert.ok(auditCategories.every(item => item.label && item.description));
  assert.equal(auditCategory('account:read'), 'account-view');
  assert.equal(auditCategory('account:write'), 'account-edit');
  // Permessi più fini introdotti in seguito restano nella categoria della loro risorsa.
  assert.equal(auditCategory('account:statement-read'), 'account-view');
  assert.equal(auditCategory('account:reverse'), 'account-edit');
  assert.equal(auditCategory('fhir:metadata'), 'exchange-export');
  assert.equal(auditCategory('fhir:patient:read'), 'exchange-export');
  assert.equal(auditCategory('fhir:condition:search'), 'exchange-export');
  assert.equal(auditCategory('fhir:patient:create'), 'exchange-import');
  for (const unknown of ['api:unknown', 'sconosciuta:read', '', null, undefined, 'constructor:read']) assert.equal(auditCategory(unknown), 'other');
  assert.equal(auditCategoryLabel('inesistente'), 'Altre operazioni');
});

test('filters pages and exports by category and summarizes every category without changing the hash chain', () => {
  const db = new DatabaseSync(':memory:');
  const audit = attachAuditStore(db);
  for (const [operation, status] of [['clinical:read', 200], ['clinical:read', 403], ['clinical:write', 201], ['account:write', 500], ['test:other', 200]]) {
    audit.add({ actor: 'prova', operation, status });
  }
  assert.deepEqual(audit.page({ category: 'clinical-view' }).events.map(event => [event.operation, event.status, event.category]),
    [['clinical:read', 403, 'clinical-view'], ['clinical:read', 200, 'clinical-view']]);
  assert.deepEqual(audit.page({ category: 'clinical-view', outcome: 'denied' }).events.map(event => event.status), [403]);
  assert.deepEqual(audit.export({ category: 'other' }).events.map(event => event.operation), ['test:other']);
  assert.deepEqual(audit.page({ category: 'recalls-edit' }).events, []);
  assert.throws(() => audit.page({ category: 'inesistente' }), TypeError);
  const { categories, operations } = audit.summary();
  assert.equal(categories.length, auditCategories.length);
  const counts = id => { const { total, denied, errors } = categories.find(item => item.id === id); return [total, denied, errors]; };
  assert.deepEqual(counts('clinical-view'), [2, 1, 0]);
  assert.deepEqual(counts('account-edit'), [1, 0, 1]);
  assert.deepEqual(counts('reports'), [0, 0, 0]);
  assert.equal(categories.reduce((sum, item) => sum + item.total, 0), operations.reduce((sum, item) => sum + item.total, 0));
  assert.deepEqual(audit.verify(), { ok: true, checked: 5, brokenAt: null });
  db.close();
});
