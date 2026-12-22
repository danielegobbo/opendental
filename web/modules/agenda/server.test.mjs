import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

async function setup(context) {
  const store = createAgendaStore();
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  return async (path = '', { method = 'GET', body, headers = {} } = {}) => {
    const response = await fetch(base + path, {
      method,
      headers: { ...(body && { 'Content-Type': 'application/json' }), ...headers },
      body: body && JSON.stringify(body),
    });
    const isJson = response.headers.get('content-type')?.startsWith('application/json');
    const data = isJson ? await response.json() : Buffer.from(await response.arrayBuffer());
    return { status: response.status, data, headers: response.headers };
  };
}

const day = '2027-01-11';
const baseMinute = Date.parse(day + 'T09:00:00Z') / 60_000;
const patientDetails = { firstName: 'Álvaro', lastName: 'Demo', birthDate: '2000-02-29', phone: '12345' };
const visit = { operatoryId: 'chair-a', startMinute: baseMinute, pattern: 'XXXX' };
const agenda = '/api/agenda';

async function registerPatient(request, body = patientDetails) {
  const created = await request('/api/patients', { method: 'POST', body });
  assert.equal(created.status, 201);
  return created.data.patient;
}

test('registers, searches and links only the selected patient across agenda and profile', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const other = await registerPatient(request, { ...patientDetails, phone: '98765', duplicateIds: [patient.id] });
  assert.notEqual(patient.id, other.id);
  const result = await request('/api/patients?q=' + encodeURIComponent('álvaro demo'));
  assert.deepEqual(new Set(result.data.patients.map(item => item.id)), new Set([patient.id, other.id]));
  assert.equal((await request('/api/patients?q=98765')).data.patients[0].id, other.id);
  assert.equal((await request(agenda, { method: 'POST', body: { ...visit, patientName: 'Libero' } })).status, 400);
  const first = await request(agenda, { method: 'POST', body: { ...visit, patientId: patient.id, patientName: 'Ignorato' } });
  assert.equal(first.status, 201);
  assert.equal(first.data.appointment.patientId, patient.id);
  assert.equal(first.data.appointment.patientName, 'Álvaro Demo');
  assert.equal((await request(agenda + '?date=' + day)).data.appointments[0].patientId, patient.id);
  const assigned = await request('/api/patients/' + patient.id);
  assert.deepEqual(assigned.data, { patient, appointments: [first.data.appointment] });
  assert.deepEqual((await request('/api/patients/' + other.id)).data.appointments, []);
  assert.equal((await request('/api/patients', { method: 'POST', body: { ...patientDetails, firstName: '' } })).status, 400);
});

test('creates, lists, moves, cancels and deletes a booking through HTTP', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const details = { ...visit, patientId: patient.id };
  const added = await request(agenda, { method: 'POST', body: details });
  assert.equal(added.status, 201);
  const { appointment } = added.data;
  assert.equal(appointment.version, 1);
  assert.equal((await request(agenda + '?date=' + day)).data.appointments[0].id, appointment.id);
  const path = agenda + '/' + appointment.id;
  const newTime = baseMinute + 24 * 60;
  const moved = await request(path, { method: 'PATCH', body: { version: 1, startMinute: newTime, operatoryId: 'chair-b' } });
  assert.equal(moved.status, 200);
  assert.equal(moved.data.appointment.version, 2);
  assert.equal(moved.data.appointment.patientId, patient.id);
  assert.equal((await request(agenda + '?date=' + day)).data.appointments.length, 0);
  assert.equal((await request(agenda + '?date=2027-01-12')).data.appointments[0].startMinute, newTime);
  assert.equal((await request(path, { method: 'DELETE', body: { version: 1 } })).status, 409);
  const broken = await request(path, { method: 'PATCH', body: { version: 2, status: 'broken' } });
  assert.equal(broken.data.appointment.status, 'broken');
  assert.equal((await request(path, { method: 'PATCH', body: { version: 3, startMinute: newTime, operatoryId: 'chair-a' } })).status, 409);
  assert.equal((await request(path, { method: 'DELETE', body: { version: 3 } })).data.removed, true);
  assert.equal((await request(agenda + '?date=2027-01-12')).data.appointments.length, 0);
});

test('rejects concurrent collision and lets a disdetta free the chair', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const details = { ...visit, patientId: patient.id };
  const [first, second] = await Promise.all([
    request(agenda, { method: 'POST', body: details }),
    request(agenda, { method: 'POST', body: { ...details, startMinute: baseMinute + 5 } }),
  ]);
  assert.deepEqual([first.status, second.status].sort(), [201, 409]);
  const booking = [first, second].find(item => item.status === 201).data.appointment;
  const conflict = [first, second].find(item => item.status === 409);
  assert.deepEqual(conflict.data.conflicts, [{ kind: 'appointment', id: booking.id }]);
  assert.equal((await request(agenda + '/' + booking.id, { method: 'PATCH', body: { version: 1, status: 'broken' } })).status, 200);
  assert.equal((await request(agenda, { method: 'POST', body: details })).status, 201);
});

test('validates input and rejects cross-origin writes', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const details = { ...visit, patientId: patient.id };
  assert.equal((await request(agenda + '?date=2027-02-29')).status, 400);
  assert.equal((await request(agenda, { method: 'POST', body: { ...details, operatoryId: 'missing' } })).status, 400);
  assert.equal((await request(agenda, { method: 'POST', body: { ...details, pattern: 'wrong' } })).status, 400);
  assert.equal((await request(agenda, { method: 'POST', body: details, headers: { Origin: 'https://example.test' } })).status, 403);
  assert.equal((await request(agenda, { method: 'POST', body: details, headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.deepEqual((await request(agenda + '?date=' + day)).data.appointments, []);
});

test('keeps charts separate and records a note, a tooth and a completed demo procedure', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const other = await registerPatient(request, { ...patientDetails, firstName: 'Bea', phone: '67890' });
  const first = '/api/patients/' + patient.id + '/clinical';
  const second = '/api/patients/' + other.id + '/clinical';

  const initial = await request(first);
  assert.deepEqual(initial.data, {
    profile: { medicalHistory: '', allergies: '', version: 0 },
    notes: [],
    teeth: [],
    procedures: [],
  });
  const body = { medicalHistory: 'Anamnesi demo', allergies: 'Dato fittizio', version: 0 };
  const saved = await request(first, { method: 'PATCH', body });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.profile, { ...body, version: 1 });
  assert.equal((await request(first, { method: 'PATCH', body: { ...body, allergies: '' } })).status, 409);

  const note = await request(first + '/notes', { method: 'POST', body: { text: 'Controllo demo' } });
  assert.equal(note.status, 201);
  assert.equal(note.data.notes[0].text, 'Controllo demo');
  const tooth = await request(first + '/teeth', { method: 'PUT', body: { tooth: '51', status: 'observed' } });
  assert.equal(tooth.status, 200);
  assert.deepEqual(tooth.data.teeth, [{ tooth: '51', status: 'observed' }]);
  const procedure = await request(first + '/procedures', {
    method: 'POST', body: { code: 'DEMO-VISITA', tooth: '51', date: '2024-01-15', note: 'Procedura simulata' },
  });
  assert.equal(procedure.status, 201);
  assert.equal(procedure.data.procedures[0].code, 'DEMO-VISITA');
  assert.equal(procedure.data.procedures[0].tooth, '51');
  assert.deepEqual((await request(first)).data, procedure.data);
  assert.deepEqual((await request(second)).data, initial.data);
});

test('rejects invalid clinical records, unsupported operations and unknown patient IDs', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const path = '/api/patients/' + patient.id + '/clinical';
  assert.equal((await request(path + '/notes')).status, 405);
  assert.equal((await request(path + '/notes', { method: 'POST', body: { text: '   ' } })).status, 400);
  assert.equal((await request(path + '/teeth', { method: 'PUT', body: { tooth: '49', status: 'present' } })).status, 400);
  assert.equal((await request(path + '/procedures', { method: 'POST', body: { code: 'INVALID', date: '2024-01-01' } })).status, 400);
  assert.equal((await request('/api/patients/00000000-0000-0000-0000-000000000001/clinical')).status, 404);
  assert.deepEqual((await request(path)).data.procedures, []);
});

test('creates and accepts treatment proposals with exact totals and patient isolation', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const other = await registerPatient(request, { ...patientDetails, firstName: 'Bea', phone: '67890' });
  const first = '/api/patients/' + patient.id + '/treatment';
  const second = '/api/patients/' + other.id + '/treatment';
  const body = {
    title: 'Piano sintetico',
    lines: [
      { code: 'DEMO-VISITA', tooth: '', priority: 'normal', quantity: 2, unitCents: 3341 },
      { code: 'DEMO-RESTAURO', tooth: '11', priority: 'high', quantity: 1, unitCents: 1018 },
    ],
  };
  const created = await request(first, { method: 'POST', body });
  assert.equal(created.status, 201);
  const { plan } = created.data;
  assert.equal(plan.status, 'proposed');
  assert.equal(plan.totalCents, 7700);
  assert.equal(plan.lines[1].tooth, '11');
  assert.deepEqual((await request(second)).data.plans, []);
  const accept = { planId: plan.id, version: plan.version };
  assert.equal((await request(second, { method: 'PATCH', body: accept })).status, 404);
  const accepted = await request(first, { method: 'PATCH', body: accept });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.data.plans[0].status, 'accepted');
  assert.equal((await request(first, { method: 'PATCH', body: accept })).status, 409);
  assert.deepEqual((await request('/api/patients/' + patient.id + '/account')).data, { entries: [], balanceCents: 0 });
});

test('revises the proposal through the patient endpoint and scopes revision history', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const other = await registerPatient(request, { firstName: 'Bea', lastName: 'Esempio' });
  const path = '/api/patients/' + patient.id + '/treatment';
  const lines = [{ code: 'DEMO-VISITA', priority: 'normal', quantity: 1, unitCents: 3341 }];
  const { data: { plan } } = await request(path, { method: 'POST', body: { title: 'Prima proposta', lines } });
  const reference = { planId: plan.id, version: 1 };
  const revised = await request(path, { method: 'PATCH', body: { ...reference, action: 'revise', title: 'Seconda proposta', lines } });
  assert.equal(revised.status, 200);
  assert.equal(revised.data.plans[0].version, 2);
  assert.equal((await request(path, { method: 'PATCH', body: reference })).status, 409);
  const { data: { revisions } } = await request(path + '?history=' + plan.id);
  assert.equal(revisions[0].title, plan.title);
  assert.equal((await request('/api/patients/' + other.id + '/treatment?history=' + plan.id)).status, 404);
  const accepted = await request(path, { method: 'PATCH', body: { ...reference, version: 2, channel: 'written' } });
  assert.equal(accepted.data.plans[0].acceptanceChannel, 'written');
});

test('returns the household balance with separate debts and credits through the account endpoint', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const other = await registerPatient(request, { firstName: 'Bea', lastName: 'Esempio' });
  const outsider = await registerPatient(request, { firstName: 'Ciro', lastName: 'Esempio' });
  const patientPath = '/api/patients/' + patient.id;
  const otherAccount = '/api/patients/' + other.id + '/account';
  const outsiderAccount = '/api/patients/' + outsider.id + '/account';
  const created = await request(patientPath + '/household', { method: 'POST' });
  assert.equal(created.status, 201);
  const added = await request(patientPath + '/household', {
    method: 'PATCH', body: { action: 'add', memberId: other.id, version: created.data.household.version },
  });
  assert.equal(added.status, 200);
  const entry = { amountCents: 3341, date: '2024-01-15', label: 'Movimento fittizio' };
  assert.equal((await request(patientPath + '/account', { method: 'POST', body: { ...entry, kind: 'debit' } })).status, 201);
  assert.equal((await request(otherAccount, { method: 'POST', body: { ...entry, amountCents: 221, kind: 'payment' } })).status, 201);
  assert.equal((await request(outsiderAccount, { method: 'POST', body: { ...entry, kind: 'debit' } })).status, 201);
  const { status, data: { household } } = await request(otherAccount + '?view=household');
  assert.equal(status, 200);
  assert.deepEqual(household.members.map(member => [member.id, member.isContact, member.balanceCents]),
    [[patient.id, true, '3341'], [other.id, false, '-221']]);
  assert.deepEqual([household.debitCents, household.creditCents, household.netCents], ['3341', '221', '3120']);
  assert.deepEqual((await request(outsiderAccount + '?view=household')).data, { household: null });
  const { data: { household: statement } } = await request(otherAccount + '?view=household&from=2024-01-15&to=2024-01-15');
  assert.deepEqual([statement.openingCents, statement.debitsCents, statement.creditsCents, statement.netCents],
    ['0', '3341', '221', '3120']);
  const { data: { household: nextDay } } = await request(otherAccount + '?view=household&from=2024-01-16&to=2024-01-16');
  assert.deepEqual([nextDay.openingCents, nextDay.debitsCents, nextDay.creditsCents, nextDay.netCents],
    ['3120', '0', '0', '3120']);
  assert.equal((await request(otherAccount + '?view=household&from=2024-01-16&to=2024-01-15')).status, 400);
});

test('records independent synthetic debits and payments in cents', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const other = await registerPatient(request, { ...patientDetails, firstName: 'Bea', phone: '67890' });
  const first = '/api/patients/' + patient.id + '/account';
  const second = '/api/patients/' + other.id + '/account';
  const debit = { kind: 'debit', amountCents: 3341, date: '2024-01-15', label: 'Addebito fittizio' };
  const payment = { ...debit, kind: 'payment', amountCents: 1042, label: 'Incasso fittizio' };
  assert.equal((await request(first, { method: 'POST', body: debit })).status, 201);
  assert.equal((await request(first, { method: 'POST', body: payment })).status, 201);
  assert.equal((await request(first, { method: 'POST', body: { ...debit, amountCents: 1.1 } })).status, 400);
  const { entries, balanceCents } = (await request(first)).data;
  assert.equal(balanceCents, 2299);
  assert.deepEqual(new Set(entries.map(entry => entry.kind)), new Set(['debit', 'payment']));
  assert.deepEqual((await request(second)).data, { entries: [], balanceCents: 0 });
});

test('returns the procedure price list and validates catalog debits through the account API', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const path = '/api/patients/' + patient.id + '/account';
  const { procedures } = (await request(path + '?include=procedures')).data;
  assert.deepEqual(procedures.map(({ code, priceCents }) => [code, priceCents]), [
    ['DEMO-VISITA', 4000],
    ['DEMO-IGIENE', 6000],
    ['DEMO-RESTAURO', 6000],
    ['DEMO-URGENZA', 5000],
    ['DEMO-RX-PERIAPICALE', 1500],
    ['DEMO-ESTRAZIONE-SEMPLICE', 7500],
  ]);
  const debit = { kind: 'debit', amountCents: 4000, date: '2024-01-15', procedureCode: 'DEMO-VISITA' };
  assert.equal((await request(path, { method: 'POST', body: { ...debit, amountCents: 1 } })).status, 409);
  assert.equal((await request(path, { method: 'POST', body: { ...debit, procedureCode: 'unknown' } })).status, 400);
  assert.equal((await request(path, { method: 'POST', body: { ...debit, kind: 'payment' } })).status, 400);
  const charged = await request(path, { method: 'POST', body: { ...debit, label: 'Ignored client label' } });
  assert.equal(charged.status, 201);
  assert.equal(charged.data.balanceCents, 4000);
  assert.equal(charged.data.entries[0].label, 'Visita');
  assert.equal(charged.data.entries[0].procedureCode, 'DEMO-VISITA');
});

test('uploads, previews and downloads patient attachments without crossing patient records', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const other = await registerPatient(request, { ...patientDetails, firstName: 'Bea', phone: '67890' });
  const first = '/api/patients/' + patient.id + '/documents';
  const second = '/api/patients/' + other.id + '/documents';
  const contentBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0yQAAAAASUVORK5CYII=';
  const body = { name: 'Immagine fittizia é.png', category: 'image', mimeType: 'image/png', contentBase64 };

  const added = await request(first, { method: 'POST', body });
  assert.equal(added.status, 201);
  const [image] = added.data.documents;
  assert.equal(image.name, body.name);
  assert.equal(image.sizeBytes, Buffer.from(contentBase64, 'base64').length);
  assert.equal(Object.hasOwn(image, 'contentBase64'), false);
  assert.deepEqual((await request(second)).data.documents, []);
  assert.equal((await request(second + '/' + image.id)).status, 404);

  const download = await request(first + '/' + image.id);
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-type'), 'image/png');
  assert.match(download.headers.get('content-disposition'), /^attachment;.*filename\*=UTF-8''Immagine%20fittizia%20%C3%A9\.png$/);
  assert.equal(download.headers.get('cache-control'), 'no-store');
  assert.equal(download.data.toString('base64'), contentBase64);
  const preview = await request(first + '/' + image.id + '?preview=1');
  assert.match(preview.headers.get('content-disposition'), /^inline;/);
  assert.deepEqual(preview.data, download.data);

  const pdf = { name: 'Documento fittizio.pdf', category: 'document', mimeType: 'application/pdf', contentBase64: Buffer.from('%PDF-1.7\n%%EOF\n').toString('base64') };
  const attachedPdf = await request(first, { method: 'POST', body: pdf });
  assert.equal(attachedPdf.status, 201);
  const document = attachedPdf.data.documents.find(item => item.name === pdf.name);
  const shownPdf = await request(first + '/' + document.id + '?preview=1');
  assert.match(shownPdf.headers.get('content-disposition'), /^inline;/);
  assert.match(shownPdf.headers.get('content-security-policy'), /frame-ancestors 'self'/);
  assert.match((await request(first + '/' + document.id)).headers.get('content-disposition'), /^attachment;/);
  assert.equal((await request(first, { method: 'POST', body: { ...body, contentBase64: 'ZGVtbw==' } })).status, 400);
});

test('filters pending recalls by date and stores patient-linked manual contact history', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const other = await registerPatient(request, { ...patientDetails, firstName: 'Bea' });
  const first = '/api/patients/' + patient.id;
  const second = '/api/patients/' + other.id;
  const queue = '/api/recalls?through=2027-01-11';
  const create = async (path, title, dueDate) => {
    const response = await request(path + '/recalls', { method: 'POST', body: { title, dueDate } });
    assert.equal(response.status, 201);
    return response.data.recalls.find(item => item.title === title);
  };
  const morning = await create(first, 'Controllo demo', '2027-01-11');
  const overdue = await create(second, 'Richiamo scaduto', '2027-01-10');
  await create(first, 'Richiamo futuro', '2027-01-12');
  const due = await request(queue);
  assert.equal(due.data.through, '2027-01-11');
  assert.deepEqual(due.data.recalls.map(item => [item.id, item.firstName]), [
    [overdue.id, 'Bea'],
    [morning.id, 'Álvaro'],
  ]);

  const body = { channel: 'phone', outcome: 'reached', note: 'Contatto fittizio', recallId: morning.id };
  assert.equal((await request(second + '/communications', { method: 'POST', body })).status, 400);
  const logged = await request(first + '/communications', { method: 'POST', body });
  assert.equal(logged.status, 201);
  assert.equal(logged.data.communications[0].recallId, morning.id);
  assert.equal(logged.data.communications[0].note, body.note);
  assert.deepEqual((await request(second + '/recalls')).data.communications, []);

  const complete = { status: 'completed', version: morning.version };
  assert.equal((await request(second + '/recalls/' + morning.id, { method: 'PATCH', body: complete })).status, 404);
  const changed = await request(first + '/recalls/' + morning.id, { method: 'PATCH', body: complete });
  assert.equal(changed.status, 200);
  assert.equal(changed.data.recalls.find(item => item.id === morning.id).status, 'completed');
  assert.equal((await request(first + '/recalls/' + morning.id, { method: 'PATCH', body: complete })).status, 409);
  assert.equal((await request(second + '/recalls/' + overdue.id, { method: 'PATCH', body: { status: 'cancelled', version: overdue.version } })).status, 200);
  assert.deepEqual((await request(queue)).data.recalls, []);
  assert.equal((await request('/api/recalls?through=2027-02-29')).status, 400);
  assert.equal((await request(first + '/communications', { method: 'POST', body: { ...body, channel: 'fax' } })).status, 400);
});

test('estimates a patient plan against active coverage using server totals and leaves the ledger alone', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const other = await registerPatient(request, { ...patientDetails, firstName: 'Bea' });
  const first = '/api/patients/' + patient.id;
  const second = '/api/patients/' + other.id;
  const proposed = {
    title: 'Preventivo fittizio',
    lines: [{ code: 'DEMO-VISITA', priority: 'normal', quantity: 1, unitCents: 10001 }],
  };
  const createPlan = async path => {
    const response = await request(path + '/treatment', { method: 'POST', body: proposed });
    assert.equal(response.status, 201);
    return response.data.plan;
  };
  const plan = await createPlan(first);
  const otherPlan = await createPlan(second);
  const coverage = {
    insurer: 'Assicuratore demo', policy: 'POL-FITTIZIA',
    coverageBps: 5000, limitCents: 4000, validFrom: '2027-01-01', validTo: '2027-01-31',
  };
  const added = await request(first + '/insurance', { method: 'POST', body: coverage });
  assert.equal(added.status, 201);
  const [registered] = added.data.coverages;
  assert.equal(registered.policy, coverage.policy);
  assert.deepEqual(added.data.plans, [{ id: plan.id, title: plan.title, status: 'proposed', totalCents: 10001 }]);
  assert.deepEqual((await request(second + '/insurance')).data.coverages, []);

  const body = { planId: plan.id, coverageId: registered.id, date: '2027-01-31', totalCents: 1 };
  const estimate = async (path, fields = {}) => request(path + '/insurance/estimate', {
    method: 'POST', body: { ...body, ...fields },
  });
  const valid = await estimate(first);
  assert.equal(valid.status, 200);
  assert.deepEqual(valid.data, { totalCents: 10001, insuranceCents: 4000, patientCents: 6001 });
  assert.equal((await estimate(first, { date: '2027-02-01' })).status, 400);
  assert.equal((await estimate(first, { planId: otherPlan.id })).status, 404);
  assert.equal((await estimate(second, { planId: otherPlan.id })).status, 404);
  assert.deepEqual((await request(first + '/account')).data, { entries: [], balanceCents: 0 });
  assert.equal((await request(first + '/treatment')).data.plans[0].status, 'proposed');
  assert.equal((await request(first + '/insurance', {
    method: 'POST', body: { ...coverage, coverageBps: 10001 },
  })).status, 400);
});

test('returns operational aggregates and CSV for the same inclusive range of studio days', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const path = '/api/patients/' + patient.id;
  const from = '2024-01-15';
  const to = '2024-01-16';
  const query = '?from=' + from + '&to=' + to;
  // 23:55 a Roma: ancora il primo giorno dello studio, già il secondo in UTC.
  const startMinute = Date.parse(from + 'T22:55:00Z') / 60_000;
  const scheduled = await request(agenda, { method: 'POST', body: { ...visit, patientId: patient.id, startMinute } });
  assert.equal(scheduled.status, 201);
  const procedure = { code: 'DEMO-VISITA', date: to };
  assert.equal((await request(path + '/clinical/procedures', { method: 'POST', body: procedure })).status, 201);
  const debit = { kind: 'debit', amountCents: 5001, date: from, label: 'Addebito fittizio' };
  const payment = { ...debit, kind: 'payment', amountCents: 3001, date: to };
  assert.equal((await request(path + '/account', { method: 'POST', body: debit })).status, 201);
  assert.equal((await request(path + '/account', { method: 'POST', body: payment })).status, 201);

  const firstDay = { date: from, scheduled: 1, broken: 0, procedures: 0, receivedCents: '0', billedCents: '5001' };
  const secondDay = { date: to, scheduled: 0, broken: 0, procedures: 1, receivedCents: '3001', billedCents: '0' };
  const report = await request('/api/reports' + query);
  assert.equal(report.status, 200);
  assert.deepEqual(report.data, {
    from, to, days: [firstDay, secondDay],
    totals: { scheduled: 1, broken: 0, procedures: 1, receivedCents: '3001', billedCents: '5001' },
  });
  const csv = await request('/api/reports.csv' + query);
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-disposition'), /^attachment;/);
  assert.ok(csv.data.toString('utf8').endsWith('2024-01-15,1,0,0,0,5001\r\n2024-01-16,0,0,1,3001,0\r\n'));
  const spreadsheet = await request('/api/reports.csv' + query + '&format=spreadsheet', {
    headers: { 'Accept-Language': 'pt-AO' },
  });
  assert.equal(spreadsheet.status, 200);
  assert.equal(spreadsheet.data.toString('utf8'), [
    '\uFEFFData;Marcações activas;Marcações canceladas;Actos clínicos;Recebido (EUR);Debitado (EUR)',
    '2024-01-15;1;0;0;0,00;50,01',
    '2024-01-16;0;0;1;30,01;0,00',
    '',
  ].join('\r\n'));
  assert.equal((await request('/api/reports?from=2024-01-01&to=2025-01-01')).status, 400);
});

test('exports a versioned patient exchange without names, notes or another patient’s records', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const other = await registerPatient(request, { ...patientDetails, firstName: 'Bea' });
  const first = '/api/patients/' + patient.id;
  const second = '/api/patients/' + other.id;
  const appointment = await request(agenda, {
    method: 'POST', body: { ...visit, patientId: patient.id, startMinute: baseMinute },
  });
  assert.equal(appointment.status, 201);
  const procedure = { code: 'DEMO-VISITA', tooth: '11', date: '2024-01-15', note: 'Nota fittizia esclusa' };
  assert.equal((await request(first + '/clinical/procedures', { method: 'POST', body: procedure })).status, 201);
  assert.equal((await request(second + '/clinical/procedures', { method: 'POST', body: procedure })).status, 201);

  const exchange = await request(first + '/exchange.json');
  assert.equal(exchange.status, 200);
  assert.equal(exchange.data.schema, 'opendental-web.patient-exchange');
  assert.equal(exchange.data.version, 1);
  assert.equal(exchange.data.subjectId, patient.id);
  assert.match(exchange.headers.get('content-disposition'), /opendental-web-v1\.json/);
  assert.deepEqual(exchange.data.appointments, [{
    id: appointment.data.appointment.id, operatoryId: 'chair-a', status: 'scheduled', durationMinutes: 20,
    beginsAt: day + 'T09:00:00.000Z',
  }]);
  assert.equal(exchange.data.procedures.length, 1);
  const [{ id, ...fields }] = exchange.data.procedures;
  assert.equal(typeof id, 'string');
  assert.deepEqual(fields, { code: procedure.code, tooth: procedure.tooth, date: procedure.date });
  assert.doesNotMatch(JSON.stringify(exchange.data), /Álvaro|Nota fittizia|Bea/);
  assert.deepEqual((await request(second + '/exchange.json')).data.appointments, []);
  assert.equal((await request('/api/patients/00000000-0000-0000-0000-000000000001/exchange.json')).status, 404);
});

test('coordinates coverages on a plan and runs insurance claims through the API', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const other = await registerPatient(request, { ...patientDetails, firstName: 'Bia' });
  const path = '/api/patients/' + patient.id;
  const plan = (await request(path + '/treatment', { method: 'POST', body: {
    title: 'Piano fittizio', lines: [{ code: 'DEMO-RESTAURO', priority: 'normal', quantity: 2, unitCents: 6000 }],
  } })).data.plan;
  const primary = { insurer: 'Primaria demo', coverageBps: 8000, validFrom: '2026-01-01', deductibleCents: 2000, annualMaxCents: 50000 };
  assert.equal((await request(path + '/insurance', { method: 'POST', body: primary })).status, 201);
  const secondary = await request(path + '/insurance', { method: 'POST', body: {
    insurer: 'Secondaria demo', coverageBps: 5000, validFrom: '2026-01-01', ordinal: 2,
  } });
  const [secondaryId, primaryId] = ['Secondaria demo', 'Primaria demo']
    .map(name => secondary.data.coverages.find(item => item.insurer === name).id);

  const coordinated = await request(path + '/insurance/coordinated-estimate', {
    method: 'POST', body: { planId: plan.id, date: '2026-06-01' },
  });
  assert.equal(coordinated.status, 200);
  // 12000 - 2000 di franchigia = 10000 all'80% = 8000; la secondaria copre il 50% fino al residuo di 4000.
  assert.deepEqual(coordinated.data.coverages.map(item => item.insuranceCents), [8000, 4000]);
  assert.equal(coordinated.data.patientCents, 0);
  assert.equal((await request(path + '/insurance/coordinated-estimate', {
    method: 'POST', body: { planId: plan.id, date: '2020-01-01' },
  })).status, 400);

  const charge = await request(path + '/account', { method: 'POST', body: {
    kind: 'debit', amountCents: 6000, date: '2026-06-02', procedureCode: 'DEMO-RESTAURO',
  } });
  const entryId = charge.data.entries[0].id;
  const claims = path + '/insurance/claims';
  const empty = await request(claims);
  assert.deepEqual(empty.data.claims, []);
  assert.deepEqual(empty.data.charges.map(item => item.claimedBy), [[]]);
  const created = await request(claims, { method: 'POST', body: { coverageId: primaryId, entryIds: [entryId] } });
  assert.equal(created.status, 201);
  const [claim] = created.data.claims;
  assert.equal(claim.estimateCents, 3200);
  assert.equal((await request(claims, { method: 'POST', body: { coverageId: primaryId, entryIds: [entryId] } })).status, 409);
  assert.equal((await request('/api/patients/' + other.id + '/insurance/claims', {
    method: 'POST', body: { coverageId: primaryId, entryIds: [entryId] },
  })).status, 404);
  const claimPath = claims + '/' + claim.id;
  assert.equal((await request(claimPath, { method: 'PATCH', body: { action: 'send', version: 1 } })).status, 200);
  assert.equal((await request(claimPath, { method: 'PATCH', body: { action: 'send', version: 1 } })).status, 409);
  const paid = await request(claimPath, { method: 'PATCH', body: { action: 'pay', version: 2, paidCents: 3000, date: '2026-06-20' } });
  assert.equal(paid.status, 200);
  assert.equal(paid.data.claims[0].status, 'paid');
  assert.equal((await request(path + '/account')).data.balanceCents, 3000);
  const second = await request(claims, { method: 'POST', body: { coverageId: secondaryId, entryIds: [entryId] } });
  assert.equal(second.data.claims[0].estimateCents, 1400);
  assert.equal((await request(claimPath, { method: 'DELETE' })).status, 405);
});

test('signs consent forms and archives documents through the API', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const path = '/api/patients/' + patient.id + '/documents';
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 1)]).toString('base64');
  const initial = await request(path + '/consents');
  assert.equal(initial.status, 200);
  assert.deepEqual(initial.data.consents, []);
  assert.equal(initial.data.templates.length, 3);
  const signed = await request(path + '/consents', { method: 'POST', body: { template: 'privacy', signer: 'Tutore demo', signatureBase64: png } });
  assert.equal(signed.status, 201);
  const [consent] = signed.data.consents;
  assert.match(consent.text, /per il paziente Álvaro Demo/);
  assert.equal(consent.recordedBy, 'Demo locale');
  assert.equal((await request(path + '/consents', { method: 'POST', body: { template: 'x', signer: 'A', signatureBase64: png } })).status, 400);
  assert.equal((await request(path + '/consents', { method: 'DELETE' })).status, 405);

  const archived = await request(path + '/' + consent.documentId, { method: 'PATCH', body: { version: 1, archived: true } });
  assert.equal(archived.status, 200);
  assert.deepEqual(archived.data.documents, []);
  const withArchived = await request(path + '?include=edit&archived=1');
  assert.equal(withArchived.data.documents[0].folder, 'consensi');
  assert.ok(withArchived.data.documents[0].archivedAt);
});

test('records perio charts and prescriptions with allergy confirmation through the API', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const path = '/api/patients/' + patient.id + '/clinical';
  const exam = { date: '2026-05-04', teeth: [{ tooth: '26', depths: [4, 3, 5, 3, 3, 4], bleeding: [true, false, true, false, false, false] }] };
  const created = await request(path + '/perio', { method: 'POST', body: exam });
  assert.equal(created.status, 201);
  assert.equal(created.data.exams[0].summary.sites4to5, 3);
  const examPath = path + '/perio/' + created.data.exams[0].id;
  assert.equal((await request(examPath, { method: 'PUT', body: { ...exam, version: 1 } })).status, 200);
  assert.equal((await request(examPath, { method: 'PUT', body: { ...exam, version: 1 } })).status, 409);
  assert.equal((await request(path + '/perio', { method: 'POST', body: { ...exam, teeth: [] } })).status, 400);

  await request(path, { method: 'PATCH', body: { medicalHistory: '', allergies: 'Allergia a clorexidina', version: 0 } });
  const rx = { date: '2026-05-04', drug: 'Clorexidina collutorio 0,12%', sig: 'Sciacqui 2 volte al giorno', quantity: '1 flacone' };
  const warned = await request(path + '/prescriptions', { method: 'POST', body: rx });
  assert.equal(warned.status, 409);
  assert.deepEqual(warned.data.allergyMatches, ['clorexidin']);
  const saved = await request(path + '/prescriptions', { method: 'POST', body: { ...rx, acknowledgeAllergy: true } });
  assert.equal(saved.status, 201);
  assert.ok(saved.data.drugs.length >= 5);
  const [prescription] = saved.data.prescriptions;
  const voided = await request(path + '/prescriptions/' + prescription.id, { method: 'PATCH', body: { version: 1, reason: 'Prova' } });
  assert.equal(voided.data.prescriptions[0].voidReason, 'Prova');
  assert.equal((await request(path + '/prescriptions/' + prescription.id, { method: 'PUT', body: {} })).status, 405);
});

test('previews and imports an exchange file and exports the agenda as CSV', async context => {
  const request = await setup(context);
  const source = await registerPatient(request);
  const target = await registerPatient(request, { ...patientDetails, firstName: 'Bia' });
  const created = await request(agenda, { method: 'POST', body: { ...visit, patientId: source.id } });
  assert.equal(created.status, 201);
  const exported = await request('/api/patients/' + source.id + '/exchange.json?include=plans,recalls');
  assert.deepEqual(exported.data.treatmentPlans, []);
  assert.deepEqual(exported.data.recalls, []);
  const moved = { ...exported.data, appointments: exported.data.appointments.map(item => ({
    ...item, id: '00000000-0000-4000-8000-000000000101', operatoryId: 'chair-b',
  })) };
  const path = '/api/patients/' + target.id + '/exchange';
  const preview = await request(path + '/preview', { method: 'POST', body: moved });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.ok, true);
  assert.equal(preview.data.summary.createAppointments, 1);
  assert.equal(preview.data.warnings.length, 1);
  const imported = await request(path + '/import', { method: 'POST', body: moved });
  assert.equal(imported.status, 201);
  assert.equal(imported.data.imported.createAppointments, 1);
  const clash = await request(path + '/import', { method: 'POST', body: { ...moved, appointments: [{ ...moved.appointments[0],
    id: '00000000-0000-4000-8000-000000000102' }] } });
  assert.equal(clash.status, 409);
  assert.match(clash.data.errors[0], /si sovrappone/);
  assert.equal((await request(path + '/preview', { method: 'POST', body: { schema: 'x' } })).status, 400);

  const csv = await request('/api/exchange/agenda.csv?from=' + day + '&to=' + day);
  assert.equal(csv.status, 200);
  const lines = csv.data.toString('utf8').trim().split('\r\n');
  assert.equal(lines[0], 'id,beginsAt,durationMinutes,operatoryId,status,patientId');
  assert.equal(lines.length, 3);
  assert.equal((await request('/api/exchange/agenda.csv?from=2027-01-01&to=2027-03-01')).status, 400);
});

test('serves analytic reports as JSON and CSV and rejects unknown types', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  await request('/api/patients/' + patient.id + '/account', { method: 'POST', body: {
    kind: 'debit', amountCents: 6000, date: '2026-03-01', procedureCode: 'DEMO-RESTAURO',
  } });
  const production = await request('/api/reports?type=production&from=2026-01-01&to=2026-12-31');
  assert.equal(production.status, 200);
  assert.equal(production.data.totals.billedCents, 6000);
  const aging = await request('/api/reports?type=aging&asOf=2026-06-15');
  assert.equal(aging.data.rows[0].days90plus, 6000);
  const csv = await request('/api/reports.csv?type=aging&asOf=2026-06-15&format=spreadsheet');
  assert.equal(csv.headers.get('content-disposition'), 'attachment; filename="report-aging.csv"');
  assert.match(csv.data.toString('utf8'), /Oltre 90 giorni \(EUR\).*\r\n.*;60,00;60,00\r\nTotale;0,00;0,00;0,00;60,00;60,00\r\n$/s);
  assert.equal((await request('/api/reports?type=boh&from=2026-01-01&to=2026-01-02')).status, 400);
  for (const type of ['operatories', 'recalls', 'patients', 'claims']) {
    assert.equal((await request('/api/reports?type=' + type + '&from=2026-01-01&to=2026-01-31')).status, 200, type);
  }
});

test('reverses account entries once and serves a statement', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const base = '/api/patients/' + patient.id + '/account';
  const created = await request(base, { method: 'POST', body: { kind: 'payment', amountCents: 2500, date: '2026-03-02', label: 'Acconto', method: 'cash' } });
  assert.equal(created.status, 201);
  const payment = created.data.entries[0];
  assert.equal(payment.receiptNumber, 'R-2026-00001');
  const reversed = await request(base + '/entries/' + payment.id + '/reverse', { method: 'POST', body: { note: 'Prova', date: '2026-03-03' } });
  assert.equal(reversed.status, 201);
  assert.equal(reversed.data.account.balanceCents, 0);
  assert.equal((await request(base + '/entries/' + payment.id + '/reverse', { method: 'POST', body: { note: 'Prova' } })).status, 409);
  const statement = await request(base + '/statement?from=2026-03-01&to=2026-03-31');
  assert.equal(statement.status, 200);
  assert.deepEqual(statement.data.entries.map(entry => entry.balanceCents), [-2500, 0]);
  assert.equal((await request(base + '/statement?from=2026-03-31&to=2026-03-01')).status, 400);
});

test('exports a FHIR bundle and imports patients from CSV', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const fhir = await request('/api/patients/' + patient.id + '/exchange.fhir.json');
  assert.equal(fhir.status, 200);
  assert.equal(fhir.data.resourceType, 'Bundle');
  assert.equal(fhir.data.entry[0].resource.id, patient.id);
  const csv = 'firstName;lastName;birthDate\nZoe;Importata;1999-09-09\nZoe;Importata;1999-09-09';
  const preview = await request('/api/exchange/patients/preview', { method: 'POST', body: { csv } });
  assert.deepEqual(preview.data.summary, { total: 2, new: 1, duplicate: 1, error: 0 });
  const imported = await request('/api/exchange/patients/import', { method: 'POST', body: { csv } });
  assert.equal(imported.status, 201);
  assert.equal(imported.data.summary.new, 1);
  const again = await request('/api/exchange/patients/preview', { method: 'POST', body: { csv } });
  assert.equal(again.data.summary.new, 0);
  assert.equal((await request('/api/exchange/patients/preview', { method: 'POST', body: { csv: 'nome\nx' } })).status, 400);
});

test('declines a treatment plan with a reason through the API', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const path = '/api/patients/' + patient.id + '/treatment';
  const { data: { plan } } = await request(path, { method: 'POST', body: {
    title: 'Piano fasi', lines: [{ code: 'DEMO-VISITA', tooth: '', priority: 'normal', quantity: 1, phase: 1 }],
  } });
  assert.equal(plan.lines[0].phase, 1);
  assert.equal((await request(path, { method: 'PATCH', body: { action: 'decline', planId: plan.id, version: 1 } })).status, 400);
  const declined = await request(path, { method: 'PATCH', body: { action: 'decline', planId: plan.id, version: 1, reason: 'Preferisce rimandare' } });
  assert.equal(declined.status, 200);
  assert.equal(declined.data.plans[0].status, 'declined');
  assert.equal(declined.data.plans[0].declinedBy, 'Demo locale');
  assert.equal((await request(path, { method: 'PATCH', body: { planId: plan.id, version: 1 } })).status, 409);
});

test('exports the local agenda day with explicit UTC timestamps in CSV, iCalendar and HL7 v2', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  for (const [iso, operatoryId] of [['2026-03-29T22:00:00Z', 'chair-a'], ['2026-03-30T22:00:00Z', 'chair-b']]) {
    const visitExport = await request(agenda, { method: 'POST', body: {
      ...visit, patientId: patient.id, startMinute: Date.parse(iso) / 60_000, operatoryId,
    } });
    assert.equal(visitExport.status, 201);
  }
  const range = '?from=2026-03-30&to=2026-03-30';
  for (const [extension, included, excluded] of [
    ['csv', '2026-03-29T22:00:00.000Z', '2026-03-30T22:00:00.000Z'],
    ['ics', '20260329T220000Z', '20260330T220000Z'],
    ['hl7', '20260329220000+0000', '20260330220000+0000'],
  ]) {
    const exported = await request('/api/exchange/agenda.' + extension + range);
    assert.equal(exported.status, 200);
    const content = exported.data.toString('utf8');
    assert.ok(content.includes(included));
    assert.ok(!content.includes(excluded));
  }
  const ics = await request('/api/exchange/agenda.ics?from=2026-03-01&to=2026-03-02');
  assert.equal(ics.status, 200);
  assert.equal(ics.headers.get('content-type'), 'text/calendar; charset=utf-8');
  assert.match(ics.data.toString('utf8'), /BEGIN:VCALENDAR/);
  assert.equal((await request('/api/exchange/agenda.ics?from=2026-03-01&to=2026-05-01')).status, 400);
  const hl7 = await request('/api/patients/' + patient.id + '/exchange.hl7');
  assert.equal(hl7.status, 200);
  assert.match(hl7.data.toString('utf8'), /^MSH[|]/);
});

test('previews and records a simulated recall campaign once, then reports nothing left to send', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const created = await request('/api/patients/' + patient.id + '/recalls', { method: 'POST', body: { title: 'Igiene', dueDate: '2026-01-10' } });
  assert.equal(created.status, 201);
  const preview = await request('/api/recalls/campaign?through=2026-12-31&channel=sms');
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.data.send.map(item => [item.channel, item.address]), [['sms', '12345']]);
  assert.match(preview.data.send[0].message, /Álvaro.*Igiene/);
  assert.equal((await request('/api/recalls/campaign?through=2026-12-31&channel=phone')).status, 400);
  const sent = await request('/api/recalls/campaign', { method: 'POST', body: { through: '2026-12-31', channel: 'sms' } });
  assert.equal(sent.status, 201);
  const { communications } = (await request('/api/patients/' + patient.id + '/recalls')).data;
  assert.deepEqual(communications.map(item => [item.channel, item.outcome]), [['sms', 'simulated']]);
  const again = await request('/api/recalls/campaign', { method: 'POST', body: { through: '2026-12-31', channel: 'sms' } });
  assert.equal(again.status, 409);
});

test('adds the odontogram overlay to the chart and downloads FatturaPA XML for complete invoices', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request, { ...patientDetails, address: 'Via Roma 1', postalCode: '20100', city: 'Milano', country: 'IT' });
  const base = '/api/patients/' + patient.id;
  await request(base + '/clinical/procedures', { method: 'POST', body: { code: 'DEMO-RESTAURO', tooth: '16', surfaces: 'MOV', date: '2026-01-04' } });
  await request(base + '/treatment', { method: 'POST', body: { title: 'Piano', lines: [{ code: 'DEMO-RESTAURO', tooth: '26', priority: 'normal', quantity: 1, unitCents: 9000 }] } });
  await request(base + '/clinical/problems', { method: 'POST', body: { description: 'Carie', tooth: '26', onset: '2026-01-02' } });
  const chart = await request(base + '/clinical');
  assert.deepEqual(chart.data.odontogram.map(({ tooth, surfaces, planned, problems }) => [tooth, surfaces, planned?.length, problems]),
    [['16', 'MOB', undefined, undefined], ['26', undefined, 1, ['Carie']]]);

  await request(base + '/account', { method: 'POST', body: { kind: 'debit', amountCents: 9000, date: '2026-01-04', label: 'Otturazione' } });
  const invoices = base + '/account/invoices';
  const [entry] = (await request(invoices)).data.invoiceable;
  await request(invoices, { method: 'POST', body: { entryIds: [entry.id], date: '2026-01-05' } });
  let [invoice] = (await request(invoices)).data.invoices;
  const missingTaxCode = await request(invoices + '/' + invoice.id + '/fatturapa.xml');
  assert.equal(missingTaxCode.status, 409);
  assert.match(missingTaxCode.data.error, /codice fiscale/);
  await request(invoices + '/' + invoice.id, { method: 'PATCH', body: { version: invoice.version, reason: 'Manca il codice fiscale' } });
  await request(invoices, { method: 'POST', body: { entryIds: [entry.id], date: '2026-01-06', holderTaxCode: 'DMOLVR00B29F205X' } });
  [invoice] = (await request(invoices)).data.invoices;
  const xml = await request(invoices + '/' + invoice.id + '/fatturapa.xml');
  assert.equal(xml.status, 200);
  assert.match(xml.headers.get('content-type'), /^application\/xml/);
  assert.match(xml.headers.get('content-disposition'), /filename="IT01234567890_9AD1E[.]xml"/);
  assert.match(xml.data.toString('utf8'), /<CAP>20100<\/CAP>.*<Numero>F-2026-00002<\/Numero>/s);
  assert.equal((await request(invoices + '/' + invoice.id + '/fatturapa.xml?nota=credito')).status, 409);
});

test('broken visits stay in the unscheduled list until rescheduled or closed, and completion works without a plan', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const other = await registerPatient(request, { ...patientDetails, firstName: 'Bea', phone: '67890' });
  const book = async (patientId, startMinute) => (await request(agenda, { method: 'POST', body: { ...visit, patientId, startMinute } })).data.appointment;
  const first = await book(patient.id, baseMinute);
  const second = await book(other.id, baseMinute + 60);
  for (const item of [first, second]) {
    assert.equal((await request('/api/agenda/' + item.id, { method: 'PATCH', body: { status: 'broken', version: item.version } })).status, 200);
  }
  let list = (await request('/api/agenda/unscheduled')).data.appointments;
  assert.deepEqual(list.map(item => item.patientName).sort(), ['Bea Demo', 'Álvaro Demo']);
  const agendaDay = (await request(agenda + '?date=' + day)).data.appointments;
  assert.ok(agendaDay.every(item => item.unscheduled === true));

  const brokenFirst = list.find(item => item.id === first.id);
  assert.equal((await request('/api/agenda/' + first.id + '/reschedule', { method: 'POST', body: { version: 1, operatoryId: 'chair-a', startMinute: baseMinute + 1440 } })).status, 409);
  const moved = await request('/api/agenda/' + first.id + '/reschedule', { method: 'POST', body: {
    version: brokenFirst.version, operatoryId: 'chair-b', startMinute: baseMinute + 1440 } });
  assert.equal(moved.status, 201);
  assert.deepEqual([moved.data.appointment.patientId, moved.data.appointment.status, moved.data.appointment.pattern], [patient.id, 'scheduled', 'XXXX']);
  assert.equal((await request('/api/agenda/' + first.id + '/reschedule', { method: 'POST', body: {
    version: brokenFirst.version + 1, operatoryId: 'chair-c', startMinute: baseMinute + 1440 } })).status, 409);
  const brokenSecond = (await request('/api/agenda/unscheduled')).data.appointments.find(item => item.id === second.id);
  const closed = await request('/api/agenda/' + second.id + '/unscheduled-close', { method: 'POST', body: { version: brokenSecond.version } });
  assert.deepEqual(closed.data.appointments, []);

  const past = await book(patient.id, Math.floor(Date.parse('2026-01-05T10:00:00Z') / 60_000));
  const treatment = '/api/agenda/' + past.id + '/treatment';
  const detail = (await request(treatment)).data;
  assert.ok(detail.catalog.some(item => item.code === 'DEMO-RESTAURO'));
  assert.equal((await request(treatment + '/complete', { method: 'POST', body: { version: detail.version } })).status, 400);
  const done = await request(treatment + '/complete', { method: 'POST', body: { version: detail.version, procedures: [{ code: 'DEMO-RESTAURO', tooth: '16', surfaces: 'O' }] } });
  assert.equal(done.status, 200);
  assert.equal(done.data.status, 'completed');
  const account = await request('/api/patients/' + patient.id + '/account');
  assert.deepEqual(account.data.pendingCharges?.map(item => item.code) ?? (await request('/api/patients/' + patient.id + '/clinical')).data.procedures.filter(item => item.pendingCharge).map(item => item.code), ['DEMO-RESTAURO']);
  const future = await book(patient.id, baseMinute + 2880);
  const futureDetail = (await request('/api/agenda/' + future.id + '/treatment')).data;
  const refused = await request('/api/agenda/' + future.id + '/treatment/complete', { method: 'POST', body: { version: futureDetail.version, procedures: [{ code: 'DEMO-VISITA' }] } });
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /data futura/);
});

test('audits demo API calls and suspends changes while the audit log cannot be written', async context => {
  const store = createAgendaStore();
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  let created = 0;
  const post = () => fetch(base + '/api/patients', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ firstName: 'Audit', lastName: 'Demo ' + 'ABCDEFG'[created++] }) });
  assert.equal((await post()).status, 201);
  const waitForAudit = async count => {
    for (let attempt = 0; attempt < 50 && store.audit.export({}).events.length < count; attempt++) await new Promise(r => setTimeout(r, 10));
  };
  await waitForAudit(1);
  assert.deepEqual(store.audit.export({}).events.map(event => [event.actor, event.operation, event.status]),
    [['demo', 'patients:write', 201]]);
  const add = store.audit.add;
  store.audit.add = () => { throw Object.assign(new Error('disco pieno'), { code: 'SQLITE_FULL' }); };
  const original = console.error;
  console.error = () => {};
  try {
    assert.equal((await fetch(base + '/api/patients')).status, 200);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal((await post()).status, 503);
  } finally {
    console.error = original;
    store.audit.add = add;
  }
  // La prima scrittura riuscita del registro riattiva le modifiche.
  assert.equal((await fetch(base + '/api/patients')).status, 200);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((await post()).status, 201);
});
