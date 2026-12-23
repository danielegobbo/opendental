import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { today as studioToday, zonedMinute } from '../agenda/public/studio-zone.mjs';
import { createAgendaStore } from '../agenda/store.mjs';

// Dati sintetici per gli elenchi RE-E: due operatori, periodi di marzo 2026, storni e schede archiviate/unite.
const tz = 'Europe/Rome';
const march = { from: '2026-03-01', to: '2026-03-31' };
const actor = { sub: 'test', name: 'Operatore di prova' };

function fixture(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: tz });
  t.after(() => store.close());
  const [rossi, verdi] = ['Dott. Rossi', 'Dott. Verdi'].map(name => store.availability.addProvider(name).id);
  const shiftStart = Date.parse('2026-02-01T00:00:00Z') / 60_000;
  const shiftEnd = Date.parse('2026-04-15T00:00:00Z') / 60_000;
  for (const providerId of [rossi, verdi]) {
    store.availability.addWindow({ kind: 'shift', providerId, operatoryId: null, startMinute: shiftStart,
      endMinute: shiftEnd, reason: '', blocking: 1 });
  }
  const register = (firstName, lastName, extra = {}) => store.patientRegistry.register({
    firstName, lastName, birthDate: '1990-01-01', phone: '', ...extra,
  }, actor).id;
  const ada = register('Ada', 'Bianchi', {
    birthDate: '1990-03-15', phone: '+39 333 111 1111', phoneHome: '02 111', phoneWork: '02 222',
    email: 'ada@example.test', address: 'Via Roma 1', postalCode: '00100', city: 'Roma', country: 'Italia',
    consentMarketing: 'yes', consentSms: 'yes', billingTypeId: 'private', primaryProviderId: rossi,
    addressNote: 'Preferisce la mattina', referralSource: 'Passaparola',
  });
  const bruno = register('Bruno', 'Neri', { birthDate: '2000-02-29', phone: '+39 333 222 2222', consentMarketing: 'no' });
  const carla = register('Carla', 'Verdi', { birthDate: '1985-01-05', phone: '+39 333 333 3333' });
  const dario = register('Dario', 'Archiviato', { birthDate: '1970-03-02', phone: '+39 333 444 4444', consentMarketing: 'yes' });
  const elena = register('Elena', 'Deceduta', { birthDate: '1975-03-03', phone: '+39 333 555 5555', consentMarketing: 'no' });
  const franca = register('Ada', 'Bianchi', {
    birthDate: '1990-03-15', phone: '+39 333 111 1111', duplicateIds: [ada],
  });
  store.patientRegistry.changeStatus(dario, store.patientRegistry.get(dario).version, true);
  const elenaCurrent = store.patientRegistry.get(elena);
  store.patientRegistry.update(elena, elenaCurrent.version, { deceasedOn: '2026-01-10' }, actor);
  const preview = store.patientMerge.preview(franca, ada);
  store.patientMerge.merge(franca, preview.source.version, ada, preview.target.version, actor);

  // Prestazioni: prima prestazione di Ada a febbraio, di Bruno a marzo; una annullata e una di un'altra scheda.
  const recordProcedure = (patientId, { code, label, date, quantity = 1, providerId }) =>
    store.clinical.recordProcedure(patientId, { code, label, date, quantity, providerId }, { source: 'chart' });
  recordProcedure(ada, { code: 'DEMO-VISITA', label: 'Visita', date: '2026-02-20', providerId: rossi });
  recordProcedure(ada, { code: 'DEMO-IGIENE', label: 'Igiene', date: '2026-03-05', quantity: 2, providerId: rossi });
  recordProcedure(ada, { code: 'DEMO-RESTAURO', label: 'Restauro', date: '2026-03-06', providerId: verdi });
  const voided = recordProcedure(ada, { code: 'DEMO-VISITA', label: 'Visita', date: '2026-03-07', providerId: rossi });
  store.clinical.voidProcedure(ada, voided.id, { reason: 'Errore' }, actor);
  recordProcedure(bruno, { code: 'DEMO-RESTAURO', label: 'Restauro', date: '2026-03-10', quantity: 3, providerId: verdi });
  recordProcedure(carla, { code: 'DEMO-VISITA', label: 'Visita', date: '2026-01-15', providerId: rossi });
  recordProcedure(dario, { code: 'DEMO-VISITA', label: 'Visita', date: '2026-03-11', providerId: rossi });
  recordProcedure(elena, { code: 'DEMO-VISITA', label: 'Visita', date: '2026-03-12', providerId: rossi });

  // Conto: produzione netta di marzo con uno storno che non conta.
  const adaDebit = store.account.add(ada, { kind: 'debit', amountCents: 12_000, date: '2026-03-05', label: 'Cure', providerId: rossi });
  store.account.add(ada, { kind: 'payment', amountCents: 3_000, date: '2026-03-06', label: 'Acconto', method: 'cash' });
  const reversed = store.account.add(ada, { kind: 'debit', amountCents: 7_000, date: '2026-03-08', label: 'Da stornare', providerId: rossi });
  store.account.reverse(ada, reversed.id, { date: '2026-03-09', note: 'Errore' });
  store.account.add(bruno, { kind: 'debit', amountCents: 9_000, date: '2026-03-10', label: 'Cure', providerId: verdi });

  // Appuntamenti: tipo, visita completata con prestazione, richiamo, online, appena possibile e disdette.
  const typeId = store.studio.appointmentTypes.save({ name: 'Controllo', minutes: 30, color: '#336699' });
  const completedVisit = store.save({ patientId: ada, patientName: 'Ada Bianchi', operatoryId: 'chair-a',
    startMinute: zonedMinute('2026-03-20', 9 * 60, tz), pattern: 'XXXX', status: 'scheduled', providerId: rossi, typeId }).appointment;
  store.workflow.complete(completedVisit.id, completedVisit.version, [], [{ code: 'DEMO-VISITA', tooth: '', surfaces: '' }], actor);

  const recall = store.recalls.addRecall(carla, { title: 'Igiene', dueDate: '2026-03-25', duration: 30 });
  store.recallBooking.single({ patientId: carla, operatoryId: 'chair-b', startMinute: zonedMinute('2026-03-18', 10 * 60, tz),
    pattern: 'XXXXXX', status: 'scheduled', providerId: verdi }, recall.id, recall.version);

  const link = store.onlineBooking.createLink(bruno, 'test');
  const requestId = store.onlineBooking.request({ link: store.onlineBooking.resolveLink(link.token), contact: null, typeId,
    slot: { startMinute: zonedMinute('2026-03-25', 11 * 60, tz), duration: 30, operatoryId: 'chair-a', providerId: verdi }, note: '' });
  const onlineVisit = store.onlineBooking.approve(requestId, 1, { patientId: bruno, patientName: 'Bruno Neri', typeId }, 'test').appointment;
  store.save({ id: onlineVisit.id, version: onlineVisit.version, isNewPatient: true });

  const baseNow = zonedMinute('2026-03-01', 8 * 60, tz);
  const waitingOriginal = store.save({ patientId: ada, patientName: 'Ada Bianchi', operatoryId: 'chair-c',
    startMinute: zonedMinute('2026-03-28', 12 * 60, tz), pattern: 'XXXXXX', status: 'scheduled', providerId: rossi }).appointment;
  store.waitlist.add({ appointmentId: waitingOriginal.id, from: baseNow, to: waitingOriginal.startMinute, now: baseNow });
  store.asapOffers.create({ operatoryId: 'chair-a', startMinute: zonedMinute('2026-03-22', 9 * 60, tz), duration: 30,
    actor: 'Tester', origin: 'https://studio.example.test', language: 'it-IT', now: baseNow });
  const pending = store.outbox.list('pending').find(item => item.patientId === ada);
  const token = /#([A-Za-z0-9_-]{43})/.exec(store.outbox.get(pending.id).body)[1];
  assert.equal(store.asapOffers.accept(token, { now: baseNow + 1, actor: 'Paziente' }).accepted, true);

  const missedBase = store.save({ patientId: bruno, patientName: 'Bruno Neri', operatoryId: 'chair-b',
    startMinute: zonedMinute('2026-03-14', 15 * 60, tz), pattern: 'XXX', status: 'scheduled', providerId: verdi }).appointment;
  const missed = store.save({ id: missedBase.id, version: missedBase.version, status: 'broken', brokenKind: 'missed',
    brokenOutcome: 'unscheduled' }).appointment;
  store.reschedule(missed.id, missed.version, { operatoryId: 'chair-a', startMinute: zonedMinute('2026-03-19', 9 * 60, tz),
    pattern: 'XXX', providerId: verdi });

  const cancelledBase = store.save({ patientId: carla, patientName: 'Carla Verdi', operatoryId: 'chair-a',
    startMinute: zonedMinute('2026-03-16', 16 * 60, tz), pattern: 'XX', status: 'scheduled', providerId: rossi }).appointment;
  store.save({ id: cancelledBase.id, version: cancelledBase.version, status: 'broken', brokenKind: 'cancelled',
    brokenOutcome: 'removed' });

  // Note anagrafiche, finanziarie e cliniche.
  store.account.family.saveNote(ada, { version: 0, note: 'Pagamento rateizzato concordato', urgentNote: 'Richiede sollecito' });
  store.clinical.addNote(ada, { text: 'Controllo igiene consigliato' }, actor);

  // Ricette, con una annullata.
  store.prescriptions.add(ada, { date: '2026-03-08', drug: 'Amoxicillina 1 g', sig: '1 compressa due volte al giorno',
    quantity: '12', refills: 1, note: 'Dopo i pasti' }, 'Dott. Rossi');
  store.prescriptions.add(bruno, { date: '2026-03-12', drug: 'Ibuprofene 600 mg', sig: '1 compressa al bisogno',
    quantity: '10', refills: 0, note: '' }, 'Dott. Verdi');
  const cancelledRx = store.prescriptions.add(ada, { date: '2026-03-10', drug: 'Paracetamolo', sig: 'Al bisogno',
    quantity: '10', refills: 0, note: '' }, 'Dott. Rossi');
  store.prescriptions.cancel(ada, cancelledRx, { version: 1, reason: 'Errore' });

  // Referenti e invii in entrata e in uscita.
  store.referrals.referrers.save({ lastName: 'Bianchi', firstName: 'Luca', specialty: 'Ortodonzia', phone: '02 900',
    email: 'luca@example.test', address: 'Via Studio 1', isDoctor: true, active: true });
  store.referrals.referrers.save({ lastName: 'Neri', firstName: 'Sara', specialty: 'Chirurgia', phone: '02 901',
    email: 'sara@example.test', address: 'Via Studio 2', isDoctor: true, active: true });
  store.referrals.referrers.save({ lastName: 'Inattivo', firstName: 'Ivan', specialty: '', phone: '', email: '', address: '',
    isDoctor: false, active: false });
  const referrers = store.referrals.referrers.list({ includeInactive: true });
  const r1 = referrers.find(item => item.lastName === 'Bianchi');
  const r2 = referrers.find(item => item.lastName === 'Neri');
  store.referrals.add(ada, { referrerId: r1.id, direction: 'from', date: '2026-03-02', status: 'closed', note: '' });
  store.referrals.add(bruno, { referrerId: r1.id, direction: 'from', date: '2026-03-05', status: 'open', note: '' });
  store.referrals.add(carla, { referrerId: r2.id, direction: 'from', date: '2026-02-20', status: 'open', note: '' });
  const linkedProcedure = store.clinical.get(ada).procedures.find(item => item.date === '2026-03-20');
  store.referrals.add(ada, { referrerId: r2.id, direction: 'to', date: '2026-03-10', status: 'closed',
    procedureId: linkedProcedure.id, note: '' });
  store.referrals.add(bruno, { referrerId: r1.id, direction: 'to', date: '2026-03-15', status: 'open', note: 'Visita specialistica' });

  // Assicurazioni, piani sconto, piani di cura e cure da fare.
  store.carriers.save({ code: 'FONDO', name: 'Fondo Demo' });
  assert.equal(store.insurance.plans.savePlan({ carrierCode: 'FONDO', name: 'Base', coverageBps: 8000,
    annualMaxCents: 50_000, deductibleCents: 0, limitCents: null }), 'saved');
  const planInsurance = store.insurance.plans.list().find(item => item.name === 'Base');
  store.insurance.add(ada, { insurer: 'Fondo Demo', policy: 'POL-A', coverageBps: 8000, validFrom: '2026-01-01', sharedPlanId: planInsurance.id });
  store.insurance.add(bruno, { insurer: 'Altra Cassa', policy: 'POL-B', coverageBps: 8000, validFrom: '2026-01-01', annualMaxCents: 20_000 });
  store.insurance.add(carla, { insurer: 'Scaduta', policy: 'POL-C', coverageBps: 5000, validFrom: '2025-01-01', validTo: '2026-02-28' });

  const plan = (patientId, title, lines) => {
    const created = store.treatment.create(patientId, { title, lines });
    return created;
  };
  const planA = plan(ada, 'Piano A', [
    { code: 'DEMO-VISITA', tooth: '', priority: 'normal', quantity: 1, unitCents: 5000, providerId: rossi },
    { code: 'DEMO-IGIENE', tooth: '', priority: 'normal', quantity: 1, unitCents: 8000, providerId: verdi },
  ]);
  store.treatment.accept(ada, { planId: planA.id, version: planA.version });
  plan(ada, 'Piano B', [{ code: 'DEMO-RESTAURO', tooth: '', priority: 'normal', quantity: 1, unitCents: 7000, providerId: rossi }]);
  const planC = plan(ada, 'Piano C', [{ code: 'DEMO-VISITA', tooth: '', priority: 'normal', quantity: 1, unitCents: 3000, providerId: verdi }]);
  store.treatment.decline(ada, { planId: planC.id, version: planC.version, reason: 'Costo' });
  const planD = plan(bruno, 'Piano con visita', [{ code: 'DEMO-RESTAURO', tooth: '', priority: 'normal', quantity: 1, unitCents: 12_000, providerId: verdi }]);
  store.treatment.accept(bruno, { planId: planD.id, version: planD.version });
  store.save({ patientId: bruno, patientName: 'Bruno Neri', operatoryId: 'chair-b', startMinute: zonedMinute('2026-04-05', 10 * 60, tz),
    pattern: 'XXXX', status: 'scheduled', providerId: verdi }, { planId: planD.id });
  const planE = plan(carla, 'Piano eseguito', [{ code: 'DEMO-VISITA', tooth: '', priority: 'normal', quantity: 1, unitCents: 4000, providerId: rossi }]);
  store.treatment.accept(carla, { planId: planE.id, version: planE.version });
  const visitE = store.save({ patientId: carla, patientName: 'Carla Verdi', operatoryId: 'chair-c',
    startMinute: zonedMinute('2026-02-15', 9 * 60, tz), pattern: 'XX', status: 'scheduled', providerId: rossi }, { planId: planE.id }).appointment;
  store.workflow.complete(visitE.id, visitE.version, [0]);
  const planF = plan(bruno, 'Piano F', [{ code: 'DEMO-RESTAURO', tooth: '', priority: 'normal', quantity: 1, unitCents: 9000, providerId: verdi }]);
  store.treatment.accept(bruno, { planId: planF.id, version: planF.version });

  store.discountPlans.plans.save({ name: 'Amici 20%', kind: 'percent', percent: 20, note: 'Sconto' });
  const discount = store.discountPlans.plans.list().find(item => item.name === 'Amici 20%');
  store.discountPlans.assign(ada, { planId: discount.id, startDate: '2026-01-01' });
  store.discountPlans.assign(bruno, { planId: discount.id, startDate: '2025-01-01', endDate: '2025-12-31' });

  return { store, rossi, verdi, ada, bruno, carla, dario, elena, franca, discount, planA, planC, typeId };
}

test('active and new patients count performed procedures, scope by operator and keep archives behind a filter', t => {
  const { store, rossi, verdi, ada, bruno } = fixture(t);
  const run = (type, params = {}) => store.reports.run(type, { ...march, ...params });

  const active = run('active-patients');
  assert.deepEqual(active.rows.map(row => [row.patient, row.quantity, row.provider, row.lastVisit, row.billingType]),
    [['Bianchi Ada', 4, 'Dott. Rossi, Dott. Verdi', '2026-03-20', 'Privato'], ['Neri Bruno', 3, 'Dott. Verdi', '', '']]);
  assert.equal(active.totals.quantity, 7);
  assert.throws(() => run('active-patients', { values: { providers: ['x'] } }), /Filtro del report non valido/);
  const rossiRows = run('active-patients', { values: { providers: [rossi] } }).rows;
  assert.deepEqual(rossiRows.map(row => [row.patient, row.quantity, row.provider]), [['Bianchi Ada', 3, 'Dott. Rossi']]);
  const verdiFiltered = run('active-patients', { values: { providers: [verdi] } }).rows;
  assert.deepEqual(verdiFiltered.map(row => [row.patient, row.quantity, row.provider]),
    [['Bianchi Ada', 1, 'Dott. Verdi'], ['Neri Bruno', 3, 'Dott. Verdi']]);
  const own = store.reports.run('active-patients', { ...march, providers: [verdi] });
  assert.deepEqual(own.rows.map(row => [row.patient, row.quantity]), [['Bianchi Ada', 1], ['Neri Bruno', 3]]);
  assert.equal(own.filters.some(filter => filter.key === 'providers'), false);
  assert.deepEqual(run('active-patients', { values: { billingType: ['private'] } }).rows.map(row => row.patient), ['Bianchi Ada']);
  assert.deepEqual(run('active-patients', { values: { billingType: ['none'] } }).rows.map(row => row.patient), ['Neri Bruno']);
  assert.deepEqual(run('active-patients', { values: { include: ['archived'] } }).rows.map(row => row.patient),
    ['Archiviato Dario', 'Bianchi Ada', 'Neri Bruno']);
  assert.deepEqual(run('active-patients', { values: { include: ['deceased'] } }).rows.map(row => row.patient),
    ['Deceduta Elena', 'Bianchi Ada', 'Neri Bruno']);

  const fresh = run('new-patients');
  assert.deepEqual(fresh.rows.map(row => [row.patient, row.date, row.source, row.provider, row.productionCents]),
    [['Neri Bruno', '2026-03-10', 'Bianchi Luca', 'Dott. Verdi', 9000]]);
  assert.equal(fresh.totals.productionCents, 9000);
  assert.deepEqual(run('new-patients', { values: { include: ['archived', 'deceased'] } }).rows.map(row => row.patient),
    ['Neri Bruno', 'Archiviato Dario', 'Deceduta Elena']);
  assert.deepEqual(run('new-patients', { values: { providers: [verdi] } }).rows.map(row => row.patient), ['Neri Bruno']);
  assert.deepEqual(run('new-patients', { values: { providers: [rossi] } }).rows, []);
  const ownNew = store.reports.run('new-patients', { ...march, providers: [verdi] });
  assert.deepEqual(ownNew.rows.map(row => row.patient), ['Neri Bruno']);
  assert.equal(ownNew.filters.some(filter => filter.key === 'providers'), false);
});

test('birthdays cover year boundaries, leap day and marketing consent, always excluding merged cards', t => {
  const { store } = fixture(t);
  const run = (from, to, values = {}) => store.reports.run('birthdays', { from, to, values });
  const marchRows = run('2026-03-01', '2026-03-31');
  assert.deepEqual(marchRows.rows.map(row => [row.date, row.patient, row.age, row.marketing]),
    [['2026-03-15', 'Bianchi Ada', 36, 'Sì']]);
  assert.deepEqual(run('2026-03-01', '2026-03-31', { marketingOnly: ['1'] }).rows.map(row => row.patient), ['Bianchi Ada']);
  const all = run('2026-03-01', '2026-03-31', { include: ['archived', 'deceased'] });
  assert.deepEqual(all.rows.map(row => [row.date, row.patient, row.age]),
    [['2026-03-02', 'Archiviato Dario', 56], ['2026-03-03', 'Deceduta Elena', 51], ['2026-03-15', 'Bianchi Ada', 36]]);
  assert.deepEqual(run('2026-03-01', '2026-03-31', { include: ['archived', 'deceased'], marketingOnly: ['1'] }).rows.map(row => row.patient),
    ['Archiviato Dario', 'Bianchi Ada']);
  assert.deepEqual(run('2026-02-20', '2026-03-05').rows.map(row => [row.date, row.patient, row.age]),
    [['2026-02-28', 'Neri Bruno', 26]]);
  assert.deepEqual(run('2024-02-25', '2024-03-02').rows.map(row => [row.date, row.patient, row.age]),
    [['2024-02-29', 'Neri Bruno', 24]]);
  assert.deepEqual(run('2025-12-20', '2026-01-10').rows.map(row => [row.date, row.patient, row.age]),
    [['2026-01-05', 'Verdi Carla', 41]]);
});

test('notes, prescriptions, referrals and discount plans search and filter synthetic data', t => {
  const { store, discount } = fixture(t);
  const run = (type, params = {}) => store.reports.run(type, { ...march, ...params });

  const emptyNotes = run('patient-notes');
  assert.deepEqual(emptyNotes.rows, []);
  assert.match(emptyNotes.notes.join(' '), /Inserisci un testo/);
  const notes = text => run('patient-notes', { values: { text: [text] } }).rows;
  assert.deepEqual(notes('mattina').map(row => [row.patient, row.kind, row.note]), [['Bianchi Ada', 'Anagrafica', 'Preferisce la mattina']]);
  assert.deepEqual(notes('rateizzato').map(row => [row.kind, row.note]), [['Finanziaria', 'Pagamento rateizzato concordato']]);
  assert.deepEqual(notes('sollecito').map(row => [row.kind, row.note]), [['Finanziaria urgente', 'Richiede sollecito']]);
  assert.deepEqual(notes('IGIENE').map(row => [row.kind, row.note]), [['Clinica', 'Controllo igiene consigliato']]);
  assert.deepEqual(notes('inesistente'), []);

  const prescriptions = run('prescriptions');
  assert.deepEqual(prescriptions.rows.map(row => [row.patient, row.date, row.drug, row.refills]),
    [['Bianchi Ada', '2026-03-08', 'Amoxicillina 1 g', 1], ['Neri Bruno', '2026-03-12', 'Ibuprofene 600 mg', 0]]);
  assert.deepEqual(run('prescriptions', { values: { drug: ['amox'] } }).rows.map(row => row.patient), ['Bianchi Ada']);
  assert.deepEqual(run('prescriptions', { values: { patient: ['NERI'] } }).rows.map(row => row.drug), ['Ibuprofene 600 mg']);
  assert.deepEqual(run('prescriptions', { from: '2026-02-01', to: '2026-02-28' }).rows, []);

  const referrers = run('referral-list');
  assert.deepEqual(referrers.rows.map(row => [row.referrer, row.patients, row.active]),
    [['Bianchi Luca', 2, 'Attivo'], ['Inattivo Ivan', 0, 'Disattivo'], ['Neri Sara', 1, 'Attivo']]);
  assert.deepEqual(run('referral-list', { values: { active: ['inactive'] } }).rows.map(row => row.referrer), ['Inattivo Ivan']);
  assert.deepEqual(run('referral-list', { values: { name: ['neri'] } }).rows.map(row => row.referrer), ['Neri Sara']);

  const analysis = run('referral-analysis');
  assert.deepEqual(analysis.rows.map(row => [row.referrer, row.patients, row.newPatients, row.productionCents]),
    [['Bianchi Luca', 2, 1, 21000]]);
  const newOnly = run('referral-analysis', { values: { newOnly: ['1'] } });
  assert.deepEqual(newOnly.rows.map(row => [row.referrer, row.patients, row.newPatients, row.productionCents]),
    [['Bianchi Luca', 1, 1, 9000]]);
  assert.deepEqual(run('referral-analysis', { from: '2026-02-01', to: '2026-02-28' }).rows.map(row => [row.referrer, row.patients, row.newPatients]),
    [['Neri Sara', 1, 0]]);

  const outgoing = run('referred-out');
  assert.deepEqual(outgoing.rows.map(row => [row.date, row.patient, row.referrer, row.status, row.procedure,
    row.procedureDate, row.waitingDays]),
    [['2026-03-10', 'Bianchi Ada', 'Neri Sara', 'Chiuso', 'DEMO-VISITA · Visita', '2026-03-20', 10],
      ['2026-03-15', 'Neri Bruno', 'Bianchi Luca', 'Aperto', '', null, outgoing.rows[1].waitingDays]]);
  assert.ok(outgoing.rows[1].waitingDays > 0);
  assert.deepEqual(run('referred-out', { values: { status: ['closed'] } }).rows.map(row => row.patient), ['Bianchi Ada']);
  assert.deepEqual(run('referred-out', { values: { status: ['open'] } }).rows.map(row => row.patient), ['Neri Bruno']);

  const members = run('discount-plan-members');
  assert.deepEqual(members.rows.map(row => [row.patient, row.plan, row.discount, row.startDate, row.endDate, row.current]),
    [['Bianchi Ada', 'Amici 20%', '20%', '2026-01-01', null, 'Sì'],
      ['Neri Bruno', 'Amici 20%', '20%', '2025-01-01', '2025-12-31', 'No']]);
  assert.deepEqual(run('discount-plan-members', { values: { currentOnly: ['1'] } }).rows.map(row => row.patient), ['Bianchi Ada']);
  assert.equal(run('discount-plan-members', { values: { plan: [discount.id] } }).rows.length, 2);
});

test('insurance members, treatment finder estimates and filters use the insurance calculation', t => {
  const { store, rossi, verdi } = fixture(t);
  const run = (type, params = {}) => store.reports.run(type, { ...march, ...params });

  const members = store.reports.run('insurance-plan-members', {});
  assert.deepEqual(members.rows.map(row => [row.patient, row.insurer, row.plan, row.policy, row.coverageBps, row.annualMaxCents]),
    [['Neri Bruno', 'Altra Cassa', 'POL-B', 'POL-B', 80, 20000],
      ['Bianchi Ada', 'Fondo Demo', 'Base', 'POL-A', 80, 50000]]);
  assert.deepEqual(store.reports.run('insurance-plan-members', { values: { insurer: ['Fondo Demo'] } }).rows.map(row => row.patient), ['Bianchi Ada']);

  const finder = run('treatment-finder');
  const keyed = Object.fromEntries(finder.rows.map(row => [row.plan + ':' + row.code, row]));
  assert.deepEqual(Object.keys(keyed).sort(), ['Piano A:DEMO-IGIENE', 'Piano A:DEMO-VISITA', 'Piano B:DEMO-RESTAURO',
    'Piano C:DEMO-VISITA', 'Piano F:DEMO-RESTAURO'].sort());
  assert.deepEqual([keyed['Piano A:DEMO-VISITA'].totalCents, keyed['Piano A:DEMO-VISITA'].insuranceEstimateCents,
    keyed['Piano A:DEMO-VISITA'].insuranceRemainingCents, keyed['Piano A:DEMO-VISITA'].planStatus],
    [5000, 4000, 50000, 'Accettato']);
  assert.deepEqual([keyed['Piano A:DEMO-IGIENE'].insuranceEstimateCents, keyed['Piano A:DEMO-IGIENE'].provider],
    [6400, 'Dott. Verdi']);
  assert.deepEqual([keyed['Piano B:DEMO-RESTAURO'].planStatus, keyed['Piano C:DEMO-VISITA'].planStatus,
    keyed['Piano F:DEMO-RESTAURO'].insuranceRemainingCents], ['In attesa', 'Rifiutato', 20000]);
  assert.deepEqual(finder.totals, { totalCents: 32000, insuranceEstimateCents: 25600 });
  assert.deepEqual(run('treatment-finder', { values: { planStatus: ['accepted'] } }).rows.map(row => row.totalCents).sort((a, b) => a - b),
    [5000, 8000, 9000]);
  assert.deepEqual(run('treatment-finder', { values: { planStatus: ['proposed'] } }).rows.map(row => row.totalCents), [7000]);
  assert.deepEqual(run('treatment-finder', { values: { planStatus: ['declined'] } }).rows.map(row => row.totalCents), [3000]);
  assert.deepEqual(run('treatment-finder', { values: { code: ['igi'] } }).rows.map(row => row.totalCents), [8000]);
  assert.deepEqual(run('treatment-finder', { values: { providers: [verdi] } }).rows.map(row => row.totalCents).sort((a, b) => a - b),
    [3000, 8000, 9000]);
  const own = store.reports.run('treatment-finder', { providers: [rossi] });
  assert.deepEqual(own.rows.map(row => row.totalCents).sort((a, b) => a - b), [5000, 7000]);
  assert.equal(own.filters.some(filter => filter.key === 'providers'), false);
  assert.equal(run('treatment-finder', { values: { minAmount: ['70'] } }).totals.totalCents, 24000);
  const remaining = run('treatment-finder', { values: { minRemaining: ['250'] } });
  assert.deepEqual(remaining.rows.map(row => row.patient), ['Bianchi Ada', 'Bianchi Ada', 'Bianchi Ada', 'Bianchi Ada']);
  assert.equal(remaining.totals.totalCents, 23000);
});

test('appointment list and broken appointments use visit dates, history creation dates, flags and operators', t => {
  const { store, rossi, verdi } = fixture(t);
  const run = (type, params = {}) => store.reports.run(type, { ...march, ...params });

  const all = run('appointment-list');
  assert.equal(all.rows.length, 7);
  const byPatientDate = (rows, patient, date) => rows.find(row => row.patient === patient && row.date === date);
  const completed = byPatientDate(all.rows, 'Bianchi Ada', '2026-03-20');
  assert.deepEqual([completed.time, completed.age, completed.type, completed.provider, completed.minutes, completed.status,
    completed.phone, completed.phoneHome, completed.phoneWork],
    ['09:00', 36, 'Controllo', 'Dott. Rossi', 20, 'Completato', '+39 333 111 1111', '02 111', '02 222']);
  const online = byPatientDate(all.rows, 'Neri Bruno', '2026-03-25');
  assert.deepEqual([online.time, online.age, online.status, online.type, online.provider, online.minutes],
    ['11:00', 26, 'In programma', 'Controllo', 'Dott. Verdi', 30]);
  assert.deepEqual(run('appointment-list', { values: { status: ['completed'] } }).rows.map(row => [row.patient, row.date]),
    [['Bianchi Ada', '2026-03-20']]);
  assert.equal(run('appointment-list', { values: { status: ['scheduled'] } }).rows.length, 4);
  assert.deepEqual(run('appointment-list', { values: { status: ['missed'] } }).rows.map(row => [row.patient, row.date]),
    [['Neri Bruno', '2026-03-14']]);
  assert.deepEqual(run('appointment-list', { values: { status: ['cancelled'] } }).rows.map(row => [row.patient, row.date]),
    [['Verdi Carla', '2026-03-16']]);
  assert.deepEqual(run('appointment-list', { values: { newPatients: ['1'] } }).rows.map(row => [row.patient, row.date]),
    [['Neri Bruno', '2026-03-25']]);
  assert.deepEqual(run('appointment-list', { values: { recalls: ['1'] } }).rows.map(row => [row.patient, row.date]),
    [['Verdi Carla', '2026-03-18']]);
  assert.deepEqual(run('appointment-list', { values: { online: ['1'] } }).rows.map(row => [row.patient, row.date]),
    [['Neri Bruno', '2026-03-25']]);
  assert.deepEqual(run('appointment-list', { values: { asap: ['1'] } }).rows.map(row => [row.patient, row.date, row.time, row.provider]),
    [['Bianchi Ada', '2026-03-22', '09:00', 'Dott. Rossi']]);
  assert.deepEqual(new Set(run('appointment-list', { values: { providers: [verdi] } }).rows.map(row => row.patient + '|' + row.date)),
    new Set(['Verdi Carla|2026-03-18', 'Neri Bruno|2026-03-25', 'Neri Bruno|2026-03-19', 'Neri Bruno|2026-03-14']));
  const own = store.reports.run('appointment-list', { ...march, providers: [verdi], values: { status: ['scheduled'] } });
  assert.deepEqual(own.rows.map(row => row.date).sort(), ['2026-03-18', '2026-03-19', '2026-03-25']);
  assert.equal(own.filters.some(filter => filter.key === 'providers'), false);
  const today = studioToday(tz);
  const created = store.reports.run('appointment-list', { from: today, to: today, values: { dateKind: ['created'] } });
  assert.equal(created.rows.length, 9);
  assert.ok(created.rows.some(row => row.patient === 'Bianchi Ada' && row.date === '2026-03-20'));
  assert.ok(created.rows.some(row => row.patient === 'Verdi Carla' && row.date === '2026-02-15'));
  assert.equal(store.reports.run('appointment-list', { from: today, to: today, values: { dateKind: ['created'], status: ['scheduled'], providers: [rossi] } }).rows.some(row => row.date === '2026-03-20'), false);

  const broken = run('broken-appointments');
  assert.deepEqual(broken.rows.map(row => [row.date, row.time, row.patient, row.provider, row.brokenKind, row.outcome, row.rescheduled, row.rescheduledTime]),
    [['2026-03-14', '15:00', 'Neri Bruno', 'Dott. Verdi', 'Mancato', 'Da riprogrammare', '2026-03-19', '09:00'],
      ['2026-03-16', '16:00', 'Verdi Carla', 'Dott. Rossi', 'Disdetto', 'Tolto dall’agenda', null, '']]);
  assert.deepEqual(run('broken-appointments', { values: { brokenKind: ['missed'] } }).rows.map(row => row.patient), ['Neri Bruno']);
  assert.deepEqual(run('broken-appointments', { values: { brokenKind: ['cancelled'] } }).rows.map(row => row.patient), ['Verdi Carla']);
  assert.deepEqual(run('broken-appointments', { values: { providers: [rossi] } }).rows.map(row => row.patient), ['Verdi Carla']);
  const ownBroken = store.reports.run('broken-appointments', { ...march, providers: [verdi] });
  assert.deepEqual(ownBroken.rows.map(row => row.patient), ['Neri Bruno']);
  assert.equal(ownBroken.filters.some(filter => filter.key === 'providers'), false);
});

test('report row actions check marketing consent on the server and render labels and letters', async context => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: tz });
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const consent = store.patientRegistry.register({ firstName: 'Ada', lastName: 'Consenso', birthDate: '1990-03-15',
    phone: '+39 333 000 0001', address: 'Via Prova 1', address2: 'Scala B', postalCode: '20100', city: 'Milano', country: 'Italia',
    consentMarketing: 'yes' }, actor);
  const denied = store.patientRegistry.register({ firstName: 'Bruno', lastName: 'Senza', birthDate: '1990-03-16',
    phone: '+39 333 000 0002', address: 'Via Prova 2', postalCode: '20100', city: 'Milano', country: 'Italia',
    consentMarketing: 'no' }, actor);
  const call = async (method, body) => {
    const response = await fetch(base + '/api/reports/list-actions', {
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, data: await response.json() };
  };
  const options = await call('GET');
  assert.equal(options.status, 200);
  assert.ok(options.data.letterTemplates.some(item => item.id === 'referral'));
  const labels = await call('POST', { action: 'labels', report: 'birthdays', ids: [consent.id] });
  assert.equal(labels.status, 200);
  assert.equal(labels.data.labels[0].address, 'Via Prova 1 Scala B');
  const refusedLabels = await call('POST', { action: 'labels', report: 'birthdays', ids: [denied.id] });
  assert.equal(refusedLabels.status, 403);
  const refusedGreetings = await call('POST', { action: 'greetings', report: 'birthdays', ids: [consent.id, denied.id] });
  assert.equal(refusedGreetings.status, 403);
  const greetings = await call('POST', { action: 'greetings', report: 'birthdays', ids: [consent.id] });
  assert.equal(greetings.status, 200);
  assert.match(greetings.data.texts[0].paragraphs.join(' '), /Ada.*buon compleanno/);
  const wrongReport = await call('POST', { action: 'greetings', report: 'active-patients', ids: [consent.id] });
  assert.equal(wrongReport.status, 400);
  const letter = await call('POST', { action: 'letter', report: 'active-patients', ids: [consent.id],
    template: 'attendance', recipient: '', note: 'Certificato di prova' });
  assert.equal(letter.status, 200);
  assert.match(letter.data.texts[0].paragraphs.join(' '), /Ada Consenso.*Certificato di prova/);
  assert.equal((await call('POST', { action: 'letter', report: 'birthdays', ids: [denied.id], template: 'attendance' })).status, 403);
  assert.equal((await call('POST', { action: 'sconosciuta', report: 'active-patients', ids: [consent.id] })).status, 400);
  assert.equal((await call('POST', { action: 'labels', report: 'active-patients', ids: [] })).status, 400);
});

test('the treatment finder uses the plan estimate: one deductible per plan, unlimited coverage kept by the remaining filter', t => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: tz });
  t.after(() => store.close());
  const today = studioToday(tz);
  const { id } = store.patientRegistry.register({ firstName: 'Ada', lastName: 'Stima', birthDate: '1990-01-01', phone: '' }, actor);
  store.insurance.add(id, { insurer: 'Fondo Prova', policy: 'P1', coverageBps: 5000, deductibleCents: 3000, validFrom: '2020-01-01' });
  store.treatment.create(id, { title: 'Piano', lines: ['DEMO-VISITA', 'DEMO-IGIENE'].map(code => ({ code, tooth: '', priority: 'normal', quantity: 1, unitCents: 10_000 })) });
  const [plan] = store.treatment.list(id);
  const expected = store.insurance.planLineEstimates(id, { date: today, lines: plan.lines.map(line => ({ code: line.code, quantity: line.quantity, amountCents: line.totalCents })) });
  const report = store.reports.run('treatment-finder', { values: { minRemaining: ['100'] } });
  assert.equal(report.rows.length, 2);
  assert.equal(report.totals.insuranceEstimateCents, expected.totals.primaryCents);
  assert.deepEqual(report.rows.map(row => row.insuranceRemainingCents), [null, null]);
});
