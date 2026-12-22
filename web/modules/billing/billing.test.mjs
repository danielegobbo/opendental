import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { createLocalAuth, hashLocalPassword } from '../auth/local.mjs';
import { addDays, today as studioToday } from '../agenda/public/studio-zone.mjs';

// Estratti conto in serie, solleciti e crediti per nominativo, con dati sintetici.
const today = studioToday('UTC');
const ago = days => addDays(today, -days);
const range = { from: ago(200), to: today, lastBefore: addDays(today, 1) };
const actor = { name: 'Prova' };

function start(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  t.after(() => store.close());
  const person = (firstName, lastName = 'Conti', extra = {}) => store.patientRegistry.register({ firstName, lastName, address: 'Via Prova 1', postalCode: '20100', city: 'Milano', ...extra }, actor).id;
  const charge = (id, amountCents, days) => store.account.add(id, { kind: 'debit', amountCents, date: ago(days), label: 'Visita' });
  const pay = (id, amountCents, days = 0) => store.account.add(id, { kind: 'payment', amountCents, date: ago(days), label: 'Acconto', method: 'cash' });
  const family = (contact, ...members) => {
    let household = store.patientHouseholds.create(contact, actor);
    for (const member of members) household = store.patientHouseholds.change(contact, { action: 'add', memberId: member, version: household.version }, actor);
    return household;
  };
  return { store, billing: store.billing, person, charge, pay, family };
}
const names = result => result.families.map(item => item.payer.firstName);

test('one statement per household, with the credit of a member covering the oldest charges of the others', t => {
  const { store, billing, person, charge, pay, family } = start(t);
  const [ada, bea, solo] = [person('Ada'), person('Bea'), person('Solo')];
  family(ada, bea);
  charge(bea, 10_000, 100);
  charge(ada, 5_000, 40);
  pay(ada, 6_000, 10);
  charge(solo, 2_000, 5);
  const { families, total } = billing.preview(range);
  assert.equal(total, 2);
  const [home, single] = families;
  assert.deepEqual([home.payer.firstName, home.memberCount, home.balanceCents], ['Ada', 2, 9_000]);
  assert.equal(Object.values(home.aging).reduce((sum, value) => sum + value, 0), 9_000);
  assert.equal(single.balanceCents, 2_000);

  assert.throws(() => billing.generate({ ...range, keys: ['patient:altro'] }, 'Prova'), { status: 409 });
  billing.generate({ ...range, keys: [home.key], note: 'Auguri', mode: 'print' }, 'Prova');
  assert.deepEqual(billing.preview(range).excluded, { ready: 1 });
  const [row] = billing.unsent();
  assert.deepEqual([row.members.length, row.balanceCents, row.note], [2, 9_000, 'Auguri']);
  const sent = billing.send(row.id, row.version, () => null, 'Prova');
  assert.deepEqual([sent.members.length, sent.closingCents], [2, 9_000]);
  assert.deepEqual(billing.unsent(), []);
  assert.throws(() => billing.send(row.id, row.version, () => null, 'Prova'), { status: 409 });

  // La ristampa resta quella inviata, anche dopo nuovi movimenti.
  charge(ada, 700, 0);
  assert.equal(billing.get(row.id).content.closingCents, 9_000);
  assert.equal(billing.sent({ from: today, to: today })[0].payer.firstName, 'Ada');
  assert.deepEqual(billing.preview({ ...range, lastBefore: ago(30) }).excluded, { recent: 1 });
});

test('filters and exclusions, each with its own reason', t => {
  const { store, billing, person, charge, pay } = start(t);
  charge(person('Nuovo'), 5_000, 10);
  charge(person('Vecchio'), 5_000, 95);
  charge(person('Poco'), 50, 95);
  pay(person('Credito'), 3_000, 1);
  charge(person('Senza', 'Indirizzo', { address: '' }), 5_000, 95);
  const inactive = person('Fermo');
  charge(inactive, 5_000, 95);
  store.patientRegistry.setStatus(inactive, store.patientRegistry.get(inactive).version, 'inactive', actor);
  const result = billing.preview({ ...range, minAge: 60 });
  assert.deepEqual(names(result), ['Vecchio']);
  assert.deepEqual(result.excluded, { age: 1, minimum: 1, credit: 1, address: 1, inactive: 1 });
  const wide = billing.preview({ ...range, minCents: 0, includeCredit: true, excludeBadAddress: false, excludeInactive: false });
  assert.equal(wide.total, 6);
  assert.deepEqual(billing.preview({ ...range, billingTypeIds: ['altro'], minCents: 0, includeCredit: true, excludeBadAddress: false, excludeInactive: false }).excluded, { type: 6 });
  assert.throws(() => billing.preview({ ...range, minAge: 45 }), { status: 400 });
  assert.throws(() => billing.preview({ ...range, to: addDays(today, 1) }), { status: 400 });
});

test('the most specific reminder is attached and can be reviewed before sending', t => {
  const { store, billing, person, charge } = start(t);
  const type = store.studio.definitions.list('billing-type')[0].id;
  const [recent, old, special] = [person('Recente'), person('Vecchio'), person('Speciale', 'Conti', { billingTypeId: type })];
  charge(recent, 1_000, 10);
  charge(old, 1_000, 88);
  charge(special, 1_000, 95);
  billing.dunning.save(null, { minAge: 0, message: 'Grazie' });
  billing.dunning.save(null, { minAge: 90, daysInAdvance: 3, message: 'Oltre novanta', messageBold: 'Urgente' });
  billing.dunning.save(null, { minAge: 30, billingTypeId: type, message: 'Accordo' });
  assert.throws(() => billing.dunning.save(null, { minAge: 30 }), { status: 400 });
  const { families } = billing.preview(range);
  billing.generate({ ...range, mode: 'print', keys: families.map(item => item.key) }, 'Prova');
  const messages = Object.fromEntries(billing.unsent().map(row => [row.payer.firstName, row.message]));
  assert.deepEqual(messages, { Recente: 'Grazie', Vecchio: 'Oltre novanta', Speciale: 'Accordo' });

  const row = billing.unsent().find(item => item.payer.firstName === 'Vecchio');
  const edited = billing.update(row.id, { version: row.version, from: row.from, to: row.to, mode: 'email', note: '', message: 'Corretto', messageBold: '', subject: '', intro: '' });
  assert.deepEqual([edited.message, edited.subject, edited.content.message], ['Corretto', 'Estratto conto', 'Corretto']);
  assert.match(edited.intro, /\{nome\}/);
  assert.throws(() => billing.update(row.id, { version: row.version, from: row.from, to: row.to, mode: 'print' }), { status: 409 });
  // Chi salda dopo la preparazione non riceve il sollecito.
  store.account.add(old, { kind: 'payment', amountCents: 1_000, date: today, label: 'Saldo', method: 'cash' });
  assert.throws(() => billing.send(edited.id, edited.version, () => null, 'Prova'), /saldato/);
  billing.remove(edited.id, edited.version);
  assert.equal(billing.unsent().length, 2);
});

test('super families can share one statement', t => {
  const { store, billing, person, charge, family } = start(t);
  const [ada, bea, cleo] = [person('Ada'), person('Bea'), person('Cleo')];
  family(ada);
  family(bea);
  family(cleo);
  for (const id of [ada, bea, cleo]) charge(id, 1_000, 5);
  store.patientHouseholds.changeSuperFamily(ada, { action: 'add', targetId: bea }, actor);
  // Solo i nuclei inclusi nell'estratto della super famiglia si sommano.
  for (const id of [ada, bea]) {
    store.patientHouseholds.changeSuperFamily(id, { action: 'billing', billing: true, version: store.patientHouseholds.superFamily(id).version }, actor);
  }
  assert.equal(billing.preview(range).total, 3);
  const { families } = billing.preview({ ...range, superFamilies: true });
  assert.deepEqual(families.map(item => [item.payer.firstName, item.memberCount, item.balanceCents]), [['Ada', 2, 2_000], ['Cleo', 1, 1_000]]);
});

test('collections list names with aging and prepare a statement', t => {
  const { billing, person, charge, pay } = start(t);
  const [old, recent, paid] = [person('Vecchio'), person('Recente'), person('Pagato')];
  charge(old, 9_000, 120);
  pay(old, 1_000, 60);
  charge(recent, 4_000, 3);
  charge(paid, 500, 50);
  pay(paid, 500, 1);
  const { rows, totals } = billing.collections();
  assert.deepEqual(rows.map(row => [row.payer.firstName, row.balanceCents, row.lastPayment]), [['Vecchio', 8_000, ago(60)], ['Recente', 4_000, null]]);
  assert.deepEqual([totals.balanceCents, totals.aging.days90plus], [12_000, 8_000]);
  assert.equal(billing.collections({ minAge: 90 }).total, 1);
  assert.equal(billing.collections({ query: 'conti rec' }).total, 1);
  billing.prepare([rows[0].key], 'Prova');
  assert.equal(billing.collections().rows[0].ready, true);
  assert.throws(() => billing.prepare([rows[0].key], 'Prova'), { status: 409 });
});

test('sending needs the messages permission, follows consent and leaves the others to send', async t => {
  const { store, billing, person, charge } = start(t);
  store.studio.profile.save?.({ ...store.studio.profile.get(), name: 'Studio Prova', email: 'studio@example.test' });
  const passwordHash = await hashLocalPassword('Password sintetica 1');
  store.access.importAccounts([['conti', 'Conti', ['contabilita']], ['tutto', 'Tutto', ['contabilita', 'reception']]].map(([username, name, roles]) => ({ username, name, roles, passwordHash })));
  const gateway = { send: async () => {} };
  const server = createAgendaServer(store, { localAuth: createLocalAuth(store.access.directory, { sessionBackend: store.sessions }), gateways: { email: gateway, sms: gateway } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function login(username) {
    const response = await fetch(origin + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ username, password: 'Password sintetica 1' }) });
    const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    return async (path, method = 'GET', body) => {
      const reply = await fetch(origin + '/api/account/billing' + path, { method, headers: { Cookie: cookie, Origin: origin, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
      return { status: reply.status, data: await reply.json() };
    };
  }
  const [conti, tutto] = [await login('conti'), await login('tutto')];
  charge(person('Mail', 'Uno', { email: 'uno@example.test', preferredContactChannel: 'email' }), 1_000, 5);
  charge(person('Negato', 'Due', { email: 'due@example.test', consentEmail: 'no', preferredContactChannel: 'email' }), 1_000, 5);
  charge(person('Carta', 'Tre'), 1_000, 5);
  const { data } = await conti('/preview', 'POST', range);
  assert.equal(data.total, 3);
  const { data: made } = await conti('/generate', 'POST', { ...range, keys: data.families.map(item => item.key) });
  assert.deepEqual(Object.fromEntries(made.unsent.map(row => [row.payer.firstName, row.mode])), { Mail: 'email', Negato: 'print', Carta: 'print' });
  const items = made.unsent.map(({ id, version }) => ({ id, version }));
  const first = (await conti('/send', 'POST', { items })).data;
  assert.deepEqual([first.sent.length, first.failed.length, first.unsent.length], [2, 1, 1]);
  assert.match(first.failed[0].error, /permesso/);
  const second = (await tutto('/send', 'POST', { items: first.unsent.map(({ id, version }) => ({ id, version })) })).data;
  assert.deepEqual([second.sent.length, second.failed], [1, []]);
  const [queued] = store.outbox.list();
  assert.match(queued.body, /^Gentile Mail Uno,/);
  assert.match(queued.body, /Saldo totale: 10,00 €/);
  const sent = (await conti('/statements?from=' + today + '&to=' + today)).data.statements;
  assert.deepEqual(sent.map(row => row.delivery ?? null).filter(Boolean), ['pending']);
  assert.equal((await conti('/billing-type', 'PUT', { patientIds: [sent[0].payer.id], billingTypeId: '' })).status, 403);
  const type = store.studio.definitions.list('billing-type')[1].id;
  assert.equal((await tutto('/billing-type', 'PUT', { patientIds: [sent[0].payer.id], billingTypeId: type })).data.changed, 1);
  assert.equal(store.patientRegistry.get(sent[0].payer.id).billingTypeId, type);
});
