import { dayRange, localDate } from '../agenda/public/studio-zone.mjs';
import { readRange, TimeclockError } from './store.mjs';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const pattern = new RegExp(`^/api/timeclock(?:/(punch|day|staff[.]csv|staff|card|rules|settings|periods|events|adjustments|notes)(?:/(${uuid}))?)?$`);
const hours = minutes => (minutes / 60).toFixed(2).replace('.', ',');

export function cardsCsv(people, { from, to, leaveTypes, translate }) {
  const quote = value => {
    // Un testo che inizia come una formula resta testo nel foglio di calcolo.
    const safe = /^[=+\-@\t\r]/.test(value) ? "'" + value : value;
    return /[;"\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
  };
  const heading = ['Codice paga', 'Nome', 'Dal', 'Al', 'Ore ordinarie', 'Straordinario', ...leaveTypes.map(type => type.name), 'Uscite mancanti'].map(label => quote(translate(label)));
  const rows = people.map(({ name, rule, totals }) => [quote(rule.payrollId), quote(name), from, to, hours(totals.regular), hours(totals.overtime),
    ...leaveTypes.map(type => hours(totals.leaveTypes[type.id] ?? 0)), String(totals.open)]);
  return '\ufeff' + [heading, ...rows].map(row => row.join(';')).join('\r\n') + '\r\n';
}

// Timbrature. «timeclock:use» vale solo per le proprie; tutto ciò che riguarda altri o corregge passa da «timeclock:manage».
export function createTimeclockRoutes({ store, mode, json, parseBody }) {
  const { timeclock } = store;
  const fail = (status, message) => { throw new TimeclockError(status, message); };

  function accounts(me) {
    if (mode === 'demo') return [me];
    const people = store.access.users.list(mode).filter(person => person.active
      && store.access.resolve({ sub: person.sub, roles: person.groups }, mode).permissions.includes('timeclock:use'))
      .map(({ sub, name, providerId }) => ({ id: sub, name, providerId }));
    return people.some(person => person.id === me.id) ? people : [me, ...people];
  }
  const allPeople = (me, range) => {
    const people = new Map(accounts(me).map(person => [person.id, person]));
    for (const person of timeclock.present(range)) if (!people.has(person.id)) people.set(person.id, { ...person, inactive: true });
    return [...people.values()].sort((left, right) => left.name.localeCompare(right.name));
  };
  const summary = (me, range) => allPeople(me, range).map(({ id, name, inactive = false }) => {
    const { totals, rule } = timeclock.card(id, range);
    return { id, name, inactive, ...timeclock.status(id), totals, rule };
  });

  return async function handle({ request, response, url, user, permissions, today, timeZone, translate }) {
    const match = pattern.exec(url.pathname);
    if (!match) return false;
    const [, resource, id] = match;
    const { method } = request;
    const only = (...methods) => { if (!methods.includes(method)) fail(405, 'Metodo non supportato.'); };
    const me = { id: user?.sub ?? 'demo', name: user?.name ?? 'Demo locale' };
    const manage = permissions.includes('timeclock:manage');
    const param = name => url.searchParams.get(name);
    const range = () => {
      if (param('from') || param('to')) return readRange(param('from'), param('to'));
      const { from, to } = timeclock.periods.at(param('date') ?? today);
      return { from, to };
    };
    const personOf = (personId, dates) => allPeople(me, dates).find(person => person.id === personId) ?? fail(404, 'Persona non trovata.');
    const ownCard = person => {
      const dates = range();
      return { person, ...dates, now: Date.now(), ...timeclock.status(person.id), card: timeclock.card(person.id, dates), history: timeclock.history(person.id, dates),
        periods: timeclock.periods.list().map(({ from, to, payDate }) => ({ from, to, payDate })) };
    };
    const done = (item, changes) => {
      response.auditTarget = item.id;
      response.auditChanges = Object.fromEntries(Object.entries({ record: [item.id, item.id], persona: [item.userName, item.userName], ...changes }).filter(([key]) => key !== 'note'));
      json(response, 200, { saved: true });
    };

    if (!resource) {
      only('GET');
      json(response, 200, ownCard(me));
    } else if (resource === 'punch') {
      only('POST');
      const { action } = await parseBody(request, 256);
      const status = timeclock.punch(me, action);
      response.auditChanges = { timbratura: [null, action] };
      json(response, 200, status);
    } else if (resource === 'notes' && id) {
      only('PATCH');
      timeclock.note(me.id, id, await parseBody(request), me.name);
      json(response, 200, { saved: true });
    } else if (resource === 'card') {
      only('GET');
      json(response, 200, ownCard(personOf(param('person'), range())));
    } else if (resource === 'staff') {
      only('GET');
      const dates = range();
      json(response, 200, { ...dates, people: summary(me, dates), periods: timeclock.periods.list(), settings: timeclock.settings() });
    } else if (resource === 'staff.csv') {
      only('GET');
      const dates = range();
      const people = summary(me, dates);
      const leaveTypes = store.studio.definitions.list('leave-type', { includeInactive: true })
        .filter(type => type.active || people.some(person => person.totals.leaveTypes[type.id]));
      response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="cartellini-${dates.from}-${dates.to}.csv"` });
      response.end(cardsCsv(people, { ...dates, leaveTypes, translate }));
    } else if (resource === 'day') {
      only('GET');
      // Turni previsti (con la lettura dell'Agenda) e, per chi gestisce, le presenze effettive.
      const { from: date } = readRange(param('date') ?? today, param('date') ?? today);
      const { start, end } = dayRange(date, timeZone);
      const planned = !permissions.includes('agenda:read') ? [] : [
        ...store.staff.shifts(start, end).map(({ name, job, startMinute, endMinute }) => ({ key: name.toLowerCase(), name, job, startMinute, endMinute })),
        ...store.availability.list(start, end).windows.filter(window => window.kind === 'shift' && window.providerId).map(({ providerId, startMinute, endMinute }) => {
          const name = store.availability.providers().find(provider => provider.id === providerId)?.name ?? providerId;
          return { key: 'provider:' + providerId, name, startMinute, endMinute };
        })];
      const actual = !manage ? [] : allPeople(me, { from: date, to: date }).flatMap(person => timeclock.events(person.id, start, end)
        .map(({ kind, startMinute, endMinute }) => ({ key: person.providerId ? 'provider:' + person.providerId : person.name.toLowerCase(), name: person.name, kind, startMinute, endMinute })));
      json(response, 200, { date, start, end, now: Math.floor(Date.now() / 60_000), planned, actual, manage });
    } else if (resource === 'events' || resource === 'adjustments') {
      only(...id ? ['PATCH', 'DELETE'] : ['POST']);
      const body = await parseBody(request);
      const isEvent = resource === 'events';
      if (method === 'DELETE') {
        const result = isEvent ? timeclock.removeEvent(id, body, me.name) : timeclock.removeAdjustment(id, body, me.name);
        done(result.event ?? result.adjustment, result.changes);
      } else {
        const day = isEvent && Number.isSafeInteger(body.startMinute) ? localDate(body.startMinute, timeZone) : body.date ?? today;
        const person = id ? null : personOf(body.personId, isEvent || body.date ? readRange(day, day) : range());
        const result = isEvent ? timeclock.saveEvent(id, body, person, me.name) : timeclock.saveAdjustment(id, body, person, me.name);
        done(result.event ?? result.adjustment, result.changes);
      }
    } else if (resource === 'settings') {
      only('PUT');
      const before = timeclock.settings();
      const after = timeclock.saveSettings(await parseBody(request));
      response.auditChanges = Object.fromEntries(Object.keys(after).filter(key => key !== 'version' && before[key] !== after[key]).map(key => [key, [before[key], after[key]]]));
      json(response, 200, { settings: after });
    } else if (resource === 'rules') {
      only('PUT');
      const body = await parseBody(request);
      const person = personOf(body.personId, range());
      const before = timeclock.rule(person.id);
      const after = timeclock.saveRule(person.id, body);
      response.auditTarget = person.id;
      response.auditChanges = Object.fromEntries(Object.keys(after).filter(key => key !== 'version' && before[key] !== after[key]).map(key => [key, [before[key], after[key]]]));
      json(response, 200, { rule: after });
    } else if (resource === 'periods') {
      if (id && method === 'DELETE') timeclock.periods.remove(id, Number(param('version')));
      else {
        only(id ? 'PATCH' : 'POST');
        const body = await parseBody(request);
        if (!id && body.interval) timeclock.periods.generate(body);
        else timeclock.periods.save(id, body);
        response.auditChanges = { periodo: [null, [body.from, body.to ?? body.interval].join(' → ')] };
      }
      json(response, 200, { periods: timeclock.periods.list() });
    } else fail(404, 'Risorsa non trovata.');
    return true;
  };
}
