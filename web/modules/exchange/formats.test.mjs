import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgendaStore } from '../agenda/store.mjs';
import { fhirBundle, parseCsv } from './formats.mjs';

test('parses CSV with semicolons, quotes, BOM and rejects unknown columns', () => {
  const rows = parseCsv('﻿firstName;lastName;birthDate;address\r\nAna;Demo;1990-01-02;"Via ""Uno""; 3"\r\n\r\nBia;Prova;;\n');
  assert.deepEqual(rows, [
    { line: 2, values: { firstName: 'Ana', lastName: 'Demo', birthDate: '1990-01-02', address: 'Via "Uno"; 3' } },
    { line: 3, values: { firstName: 'Bia', lastName: 'Prova', birthDate: '', address: '' } },
  ]);
  assert.throws(() => parseCsv('firstName,lastName,ssn\nA,B,1'), /ssn/);
  assert.throws(() => parseCsv('firstName\nA'), /obbligatorie/);
  assert.throws(() => parseCsv('firstName,lastName\n"A,B'), /non chiuso/);
});

test('previews and imports patients atomically, skipping duplicates', t => {
  const store = createAgendaStore();
  t.after(() => store.close());
  store.patientRegistry.register({ firstName: 'Ana', lastName: 'Demo', birthDate: '1990-01-02', phone: '' });
  const csv = 'firstName,lastName,birthDate,email\nAna,Demo,1990-01-02,\nCarla,Nuova,1985-05-05,carla@example.test\nCarla,Nuova,1985-05-05,\nDino,Errore,1985-02-30,';
  const preview = store.patientRegistry.importPatients(parseCsv(csv));
  assert.deepEqual(preview.summary, { total: 4, new: 1, duplicate: 2, error: 1 });
  assert.equal(preview.rows[3].line, 5);
  assert.throws(() => store.patientRegistry.importPatients(parseCsv(csv), { apply: true }), /Correggi/);
  assert.equal(store.patients.search('Carla').length, 0);
  const fixed = csv.split('\n').slice(0, 4).join('\n');
  const imported = store.patientRegistry.importPatients(parseCsv(fixed), { apply: true, actor: { name: 'Test' } });
  assert.equal(imported.summary.new, 1);
  const created = store.patientRegistry.get(imported.rows[1].id);
  assert.equal(created.email, 'carla@example.test');
});

test('builds a FHIR R4 collection bundle', () => {
  const bundle = fhirBundle({
    patient: { id: 'p1', firstName: 'Ana', lastName: 'Demo', birthDate: '1990-01-02', phone: '555', email: '', reference: 'S-1' },
    exchange: {
      exportedAt: '2026-12-08T10:00:00.000Z',
      appointments: [{ id: 'a1', beginsAt: '2026-03-02T09:00:00.000Z', durationMinutes: 30, operatoryId: 'chair-a', status: 'completed' }],
      procedures: [{ id: 'x1', code: 'DEMO-RESTAURO', tooth: '16', date: '2026-03-02' }],
    },
    allergies: 'Penicillina',
  });
  assert.equal(bundle.resourceType, 'Bundle');
  assert.deepEqual(bundle.entry.map(entry => entry.resource.resourceType), ['Patient', 'Appointment', 'Procedure', 'AllergyIntolerance']);
  assert.equal(bundle.entry[1].resource.status, 'fulfilled');
  assert.equal(bundle.entry[1].resource.end, '2026-03-02T09:30:00.000Z');
  assert.equal(bundle.entry[2].resource.bodySite[0].coding[0].code, '16');
  assert.equal(bundle.entry[0].resource.identifier[0].value, 'S-1');
});

test('writes iCalendar events without names and an HL7 v2 ADT^A04 message', async () => {
  const { icalendar, hl7Adt } = await import('./formats.mjs');
  const ics = icalendar([{ id: 'a1', beginsAt: '2026-03-02T09:00:00.000Z', durationMinutes: 45, operatoryId: 'chair,a', status: 'broken' }],
    { now: new Date('2026-03-01T00:00:00Z') });
  assert.match(ics, /^BEGIN:VCALENDAR\r\nVERSION:2.0\r\n/);
  assert.match(ics, /\r\nDTSTART:20260302T090000Z\r\nDTEND:20260302T094500Z\r\nSUMMARY:Appuntamento\r\nLOCATION:chair\\,a\r\nSTATUS:CANCELLED\r\n/);
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  const message = hl7Adt({ id: 'p1', firstName: 'Ana', lastName: 'De|Mo', birthDate: '1990-01-02', phone: '555', reference: 'S-1', city: 'Roma' },
    { now: new Date('2026-03-01T10:20:30Z'), controlId: 'X1' });
  const [msh, evn, pid] = message.split('\r');
  assert.equal(msh, 'MSH|^~\\&|OPENDENTAL-WEB|DEMO|||20260301102030||ADT^A04^ADT_A01|X1|P|2.5');
  assert.equal(evn, 'EVN|A04|20260301102030');
  const fields = pid.split('|');
  assert.equal(fields[3], 'p1^^^OPENDENTAL-WEB^PI~S-1^^^OPENDENTAL-WEB^MR');
  assert.equal(fields[5], 'De\\F\\Mo^Ana');
  assert.equal(fields[7], '19900102');
  assert.equal(fields[11], '^^Roma');
  assert.equal(fields[13], '^PRN^PH^^^^^^^^^555');
});
