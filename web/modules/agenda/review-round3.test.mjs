import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { attachAuditStore } from '../auth/audit.mjs';
import { allergyMatches } from '../clinical/prescriptions.mjs';
import { attachDocumentStore } from '../documents/store.mjs';
import { attachPatientStore } from '../patients/store.mjs';
import { attachStudio } from '../studio/store.mjs';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

// Difetti confermati della revisione indipendente del 10 dicembre 2026: dati sintetici.
function open(t, options) {
  const store = createAgendaStore(':memory:', options);
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  return { store, patient };
}

test('off-hours alerts use the studio hour, not the UTC hour', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  attachStudio(db, { defaultTimeZone: 'Europe/Rome' });
  const audit = attachAuditStore(db);
  const insert = db.prepare("INSERT INTO access_audit (occurred_at, actor, operation, status) VALUES (?, ?, 'patients:read', 200)");
  insert.run('2026-07-01T05:30:00.000Z', 'mattino'); // 07:30 a Roma (ora legale)
  insert.run('2026-07-01T20:30:00.000Z', 'sera'); // 22:30 a Roma
  const flagged = audit.alerts().filter(alert => alert.kind === 'off-hours').map(alert => alert.actor);
  assert.deepEqual(flagged, ['sera']);
});

test('audit date filters cover the local studio day', async t => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'Europe/Rome' });
  const server = createAgendaServer(store, { localAuth: { session: () => ({ sub: 'admin', name: 'Admin', roles: ['amministratore'] }) } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  store.audit.add({ actor: 'demo', operation: 'patients:read', status: 200 });
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/audit?from=' + today + '&to=' + today);
  assert.equal(response.status, 200);
  const { events } = await response.json();
  assert.ok(events.some(event => event.actor === 'demo' && event.operation === 'patients:read'));
});

test('the daily report nets refunds from the amount received', t => {
  const { store, patient } = open(t);
  store.account.add(patient, { kind: 'payment', amountCents: 10000, date: '2026-03-02', label: 'Incasso', method: 'card' });
  store.account.add(patient, { kind: 'refund', amountCents: 2500, date: '2026-03-02', label: 'Rimborso', note: 'Acconto restituito', method: 'card' });
  const report = store.reports.get({ from: '2026-03-02', to: '2026-03-02' });
  assert.equal(String(report.totals.receivedCents), '7500');
  assert.equal(String(report.totals.billedCents), '0');
});

test('allergy warnings recognise brand and ingredient names outside the drug list', () => {
  assert.deepEqual(allergyMatches('Augmentin 1 g', 'Allergia alla penicillina'), ['penicillin']);
  assert.deepEqual(allergyMatches('Amoxicillina generica 500 mg', 'penicillina'), ['penicillin']);
  assert.deepEqual(allergyMatches('Brufen 400', 'Nessuna nota'), []);
});

test('the same patient cannot hold two overlapping visits on different chairs', t => {
  const { store, patient } = open(t);
  const start = Date.parse('2030-03-04T09:00:00Z') / 60_000;
  const visit = { patientId: patient, patientName: 'Ana Demo', status: 'scheduled', pattern: 'XXXX' };
  const first = store.save({ ...visit, operatoryId: 'chair-a', startMinute: start });
  assert.ok(first.appointment);
  assert.deepEqual(store.save({ ...visit, operatoryId: 'chair-b', startMinute: start + 10 }).conflicts,
    [{ kind: 'patient', id: first.appointment.id }]);
  assert.ok(store.save({ ...visit, operatoryId: 'chair-b', startMinute: start + 20 }).appointment, 'back-to-back visits are allowed');
});

test('inactive providers cannot receive new visits and are not offered as free slots', t => {
  const { store, patient } = open(t);
  const added = store.availability.addProvider('Operatore cessato');
  const provider = store.availability.providers().find(item => item.id === added.id);
  store.availability.saveProvider({ ...provider, active: false });
  const start = Date.parse('2030-03-04T09:00:00Z') / 60_000;
  assert.throws(() => store.save({ patientId: patient, patientName: 'Ana Demo', status: 'scheduled', pattern: 'XXXX',
    operatoryId: 'chair-a', startMinute: start, providerId: provider.id }), /non è attivo/);
  assert.throws(() => store.findOpenings({ from: start, to: start + 1440, providerId: provider.id, operatoryIds: ['chair-a'],
    duration: 20, dailyStart: 480, dailyEnd: 1080 }), /non è attivo/);
});

test('production by provider includes chart procedures recorded with that provider', t => {
  const { store, patient } = open(t);
  const provider = store.availability.addProvider('Operatrice Cartella');
  store.clinical.addProcedure(patient, { code: 'DEMO-VISITA', tooth: '', date: '2026-03-02', note: '', providerId: provider.id });
  const range = { from: '2026-03-02', to: '2026-03-02' };
  assert.equal(store.reports.run('production', { ...range, provider: provider.id }).totals.procedures, 1);
  assert.equal(store.reports.run('production', { ...range, provider: 'untracked' }).totals.procedures, 0);
});

test('archived documents free the per-patient quota and restoring respects it', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const patient = attachPatientStore(db).create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const documents = attachDocumentStore(db, { limits: { documents: 50, bytes: 1024 ** 2 } });
  const pdf = { name: 'Scheda.pdf', category: 'document', mimeType: 'application/pdf', contentBase64: Buffer.from('%PDF-1.7\n%%EOF\n').toString('base64') };
  const first = documents.add(patient, pdf);
  for (let index = 1; index < 50; index++) documents.add(patient, pdf);
  assert.throws(() => documents.add(patient, pdf), /limite per paziente/);
  assert.equal(documents.edit(patient, first.id, { version: 1, archived: true }), 'updated');
  documents.add(patient, pdf);
  assert.throws(() => documents.edit(patient, first.id, { version: 2, archived: false }), /limite per paziente/);
});
