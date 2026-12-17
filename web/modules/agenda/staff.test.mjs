import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaStore } from './store.mjs';
import { createAgendaServer } from './server.mjs';
import { zonedMinute } from './public/studio-zone.mjs';

// A11 e G03: personale non operatore con turni propri, modelli di turno applicati a personale e operatori.
test('staff shifts, weekly shift templates applied to staff and providers, and the day list in the agenda', async t => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'Europe/Rome' });
  t.after(() => store.close());
  const server = createAgendaServer(store, { localAuth: { session: request => {
    const role = request.headers.cookie.slice(5);
    return { sub: role, name: 'Verifica', roles: role.split('+') };
  } } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = async (path, role, method = 'GET', body) => {
    const response = await fetch(origin + path, { method,
      headers: { origin, cookie: 'demo=' + role, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  const base = '/api/tables/agenda/';
  const admin = 'amministratore';

  assert.equal((await request(base + 'staff', 'reception', 'POST', { name: 'Laura', job: 'Segreteria' })).status, 403);
  assert.equal((await request(base + 'staff', admin, 'POST', { name: ' ' })).status, 400);
  const { person } = (await request(base + 'staff', admin, 'POST', { name: 'Laura Banco', job: 'Segreteria' })).data;
  assert.deepEqual([person.name, person.job, person.active, person.version], ['Laura Banco', 'Segreteria', true, 1]);

  // Turno singolo: stesso giorno, nessuna sovrapposizione per la stessa persona.
  const day = '2027-03-01'; // lunedì, ora solare
  const at = (date, hour) => zonedMinute(date, hour * 60, 'Europe/Rome');
  const shift = (await request(base + 'staff-shifts', admin, 'POST', { staffId: person.id, startMinute: at(day, 8), endMinute: at(day, 14), note: 'Accettazione' }));
  assert.equal(shift.status, 201);
  assert.equal((await request(base + 'staff-shifts', admin, 'POST', { staffId: person.id, startMinute: at(day, 13), endMinute: at(day, 15) })).status, 409);
  assert.equal((await request(base + 'staff-shifts', admin, 'POST', { staffId: person.id, startMinute: at(day, 20), endMinute: at('2027-03-02', 2) })).status, 400);

  // Modello: lunedì mattina e pomeriggio, mercoledì mattina.
  const entries = [{ weekday: 0, start: 480, end: 780 }, { weekday: 0, start: 840, end: 1080 }, { weekday: 2, start: 480, end: 780 }];
  assert.equal((await request(base + 'templates', admin, 'POST', { name: 'Doppio', entries: [{ weekday: 0, start: 480, end: 780 }, { weekday: 0, start: 700, end: 900 }] })).status, 400);
  const { template } = (await request(base + 'templates', admin, 'POST', { name: 'Settimana tipo', entries })).data;
  assert.equal((await request(base + 'templates', admin, 'POST', { name: 'Settimana tipo', entries })).status, 409);
  assert.deepEqual((await request(base + 'staff', admin)).data.templates.map(item => item.name), ['Settimana tipo']);

  // Applicato al personale per due settimane (passando per il cambio dell'ora del 28 marzo): il lunedì mattina già coperto si salta.
  const applied = await request(base + 'apply-template', admin, 'POST', { templateId: template.id, staffId: person.id, from: day, to: '2027-03-14' });
  assert.equal(applied.status, 201);
  assert.deepEqual([applied.data.created, applied.data.skipped], [5, 1]);
  assert.equal((await request(base + 'apply-template', admin, 'POST', { templateId: template.id, staffId: person.id, from: day, to: '2027-12-31' })).status, 400);
  const late = await request(base + 'apply-template', admin, 'POST', { templateId: template.id, staffId: person.id, from: '2027-03-29', to: '2027-03-29' });
  assert.equal(late.data.created, 2);
  const summer = store.staff.shifts(at('2027-03-29', 0), at('2027-03-30', 0));
  assert.deepEqual(summer.map(item => [item.startMinute, item.endMinute]), [[at('2027-03-29', 8), at('2027-03-29', 13)], [at('2027-03-29', 14), at('2027-03-29', 18)]]);

  // Applicato a un operatore: crea turni dell'agenda; un operatore disattivato è rifiutato.
  const providerId = store.availability.addProvider('Dott. Modello').id;
  const forProvider = await request(base + 'apply-template', admin, 'POST', { templateId: template.id, providerId, from: day, to: '2027-03-07' });
  assert.deepEqual([forProvider.data.created, forProvider.data.skipped], [3, 0]);
  assert.equal(store.availability.list(at(day, 0), at('2027-03-08', 0)).windows.filter(window => window.kind === 'shift').length, 3);
  assert.equal((await request(base + 'apply-template', admin, 'POST', { templateId: template.id, providerId, staffId: person.id, from: day, to: day })).status, 400);

  // Il giorno dell'agenda elenca il personale in servizio a chi consulta l'Agenda.
  const agenda = (await request('/api/agenda?date=' + day + '&include=staff', 'reception')).data;
  assert.deepEqual(agenda.staffShifts.map(item => [item.name, item.job, item.note]), [['Laura Banco', 'Segreteria', 'Accettazione'], ['Laura Banco', 'Segreteria', '']]);

  // Persona disattivata: niente nuovi turni; rimozione del turno con la versione.
  const { person: inactive } = (await request(base + 'staff/' + person.id, admin, 'PATCH', { name: 'Laura Banco', job: 'Segreteria', active: false, version: 1 })).data;
  assert.equal(inactive.active, false);
  assert.equal((await request(base + 'staff-shifts', admin, 'POST', { staffId: person.id, startMinute: at('2027-03-05', 8), endMinute: at('2027-03-05', 9) })).status, 409);
  assert.equal((await request(base + 'staff-shifts/' + shift.data.shift.id + '?version=2', admin, 'DELETE')).status, 409);
  assert.equal((await request(base + 'staff-shifts/' + shift.data.shift.id + '?version=1', admin, 'DELETE')).status, 200);
});
