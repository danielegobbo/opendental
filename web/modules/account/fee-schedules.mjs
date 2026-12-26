import { randomUUID } from 'node:crypto';
import { limitText, moneyLimits, roundingSteps } from '../agenda/public/currency.mjs';
import { priceHeaders, readRows } from './procedure-import.mjs';
import { studioClock } from '../studio/clock.mjs';
import { widenChecks } from '../studio/widen-check.mjs';

// Listini (Fee Schedules di Open Dental). Il listino dello studio è quello delle Prestazioni (account_procedure_prices)
// e resta il predefinito; gli altri listini hanno prezzi propri per prestazione. Una prestazione senza prezzo
// nel listino usa il prezzo dello studio. Precedenza: listino del paziente, poi dell'operatore, poi dello studio.
export const studioScheduleId = 'studio';
const maxSchedules = 40;

export class FeeScheduleError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function scheduleName(value) {
  const name = typeof value === 'string' ? value.trim().normalize('NFC') : '';
  if (!name || name.length > 60 || /[\p{Cc}\p{Bidi_Control}]/u.test(name)) {
    throw new TypeError('Nome del listino: da 1 a 60 caratteri senza caratteri di controllo.');
  }
  return name;
}

function scheduleNote(value = '') {
  if (typeof value !== 'string' || value.trim().length > 200 || /\p{Cc}/u.test(value)) {
    throw new TypeError('Nota del listino: massimo 200 caratteri senza caratteri di controllo.');
  }
  return value.trim();
}

function requireVersion(version) {
  if (!Number.isSafeInteger(version) || version < 1) throw new TypeError('Versione del listino non valida.');
  return version;
}

function price(value, currency) {
  const maxCents = moneyLimits(currency).price;
  if (value === null) return null;
  if (!Number.isSafeInteger(value) || value < 1 || value > maxCents) {
    throw new TypeError('Inserisci un prezzo da 0,01 a ' + limitText(maxCents, currency) + ', oppure lascialo vuoto per usare il listino dello studio.');
  }
  return value;
}

const normalized = text => text.trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
const headerFields = new Map([
  ['codice', 'code'], ['codigo', 'code'], ['descrizione', 'label'], ['descricao', 'label'],
]);

export function attachFeeSchedules(db, { write, catalog }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS fee_schedules (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS fee_schedule_prices (
      schedule_id TEXT NOT NULL REFERENCES fee_schedules(id),
      code TEXT NOT NULL,
      price_cents INTEGER NOT NULL CHECK (price_cents BETWEEN 1 AND 100000000000),
      PRIMARY KEY (schedule_id, code)
    ) STRICT;
  `);
  // Limite allargato per le valute con importi più alti (kwanza); il limite effettivo dipende dalla valuta dello studio.
  widenChecks(db, 'fee_schedule_prices', [['BETWEEN 1 AND 100000000)', 'BETWEEN 1 AND 100000000000)']]);
  const currency = () => studioClock(db).currency();
  const maxPrice = () => moneyLimits(currency()).price;
  // Migrazione: il listino unico esistente diventa il listino predefinito dello studio.
  write(() => db.prepare(`INSERT INTO fee_schedules (id, name, note) VALUES (?, 'Listino dello studio',
    'Prezzi delle Prestazioni in Gestione.') ON CONFLICT (id) DO NOTHING`).run(studioScheduleId));
  // Il menu Tabelle ora si chiama Gestione: si aggiorna la nota iniziale, se lo studio non l'ha cambiata.
  write(() => db.prepare(`UPDATE fee_schedules SET note = 'Prezzi delle Prestazioni in Gestione.'
    WHERE id = ? AND note = 'Prezzi delle Prestazioni in Tabelle.'`).run(studioScheduleId));

  const columns = `id, name, note, active, version,
    (SELECT COUNT(*) FROM fee_schedule_prices p WHERE p.schedule_id = fee_schedules.id) AS priceCount`;
  const allSchedules = db.prepare(`SELECT ${columns} FROM fee_schedules ORDER BY id <> 'studio', active DESC, name COLLATE NOCASE`);
  const byId = db.prepare(`SELECT ${columns} FROM fee_schedules WHERE id = ?`);
  const sameName = db.prepare('SELECT 1 FROM fee_schedules WHERE name = ? COLLATE NOCASE AND id <> ?');
  const countSchedules = db.prepare('SELECT COUNT(*) AS total FROM fee_schedules');
  const insertSchedule = db.prepare('INSERT INTO fee_schedules (id, name, note) VALUES (?, ?, ?)');
  const updateSchedule = db.prepare('UPDATE fee_schedules SET name = ?, note = ?, active = ?, version = version + 1 WHERE id = ? AND version = ?');
  const touch = db.prepare('UPDATE fee_schedules SET version = version + 1 WHERE id = ? AND version = ?');
  const pricesOf = db.prepare('SELECT code, price_cents AS priceCents FROM fee_schedule_prices WHERE schedule_id = ?');
  const priceOf = db.prepare('SELECT price_cents AS priceCents FROM fee_schedule_prices WHERE schedule_id = ? AND code = ?');
  const upsertPrice = db.prepare(`INSERT INTO fee_schedule_prices (schedule_id, code, price_cents) VALUES (?, ?, ?)
    ON CONFLICT (schedule_id, code) DO UPDATE SET price_cents = excluded.price_cents`);
  const deletePrice = db.prepare('DELETE FROM fee_schedule_prices WHERE schedule_id = ? AND code = ?');
  const tableColumns = table => db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name);
  const publicSchedule = ({ active, ...row }) => ({ ...row, active: active === 1, isDefault: row.id === studioScheduleId });

  // Assegnazioni lette dalle schede di paziente e operatore (colonne aggiunte dai rispettivi moduli).
  let patientQuery;
  let providerQuery;
  function assigned(patientId, providerId) {
    patientQuery ??= tableColumns('patient_registration').includes('fee_schedule_id')
      ? db.prepare(`SELECT s.id, s.name FROM patient_registration r JOIN fee_schedules s ON s.id = r.fee_schedule_id
        WHERE r.patient_id = ? AND s.active = 1`) : false;
    providerQuery ??= tableColumns('agenda_providers').includes('fee_schedule_id')
      ? db.prepare(`SELECT s.id, s.name FROM agenda_providers p JOIN fee_schedules s ON s.id = p.fee_schedule_id
        WHERE p.id = ? AND s.active = 1`) : false;
    if (patientId && patientQuery) {
      const row = patientQuery.get(patientId);
      if (row) return { ...row, source: 'patient' };
    }
    if (providerId && providerQuery) {
      const row = providerQuery.get(providerId);
      if (row) return { ...row, source: 'provider' };
    }
    return { ...byId.get(studioScheduleId), source: 'studio' };
  }

  function requireSchedule(id) {
    const row = typeof id === 'string' ? byId.get(id) : undefined;
    if (!row) throw new FeeScheduleError(404, 'Listino non trovato.');
    return row;
  }

  function requireEditable(id, version) {
    const row = requireSchedule(id);
    if (id === studioScheduleId) throw new FeeScheduleError(409, 'I prezzi del listino dello studio si modificano in Gestione › Prestazioni.');
    if (row.version !== requireVersion(version)) throw new FeeScheduleError(409, 'Il listino è cambiato. Aggiorna e riprova.');
    return row;
  }

  // Prezzi del listino per tutte le prestazioni attive: prezzo proprio oppure null (vale quello dello studio).
  function detail(id) {
    const schedule = publicSchedule(requireSchedule(id));
    const own = new Map(pricesOf.all(id).map(row => [row.code, row.priceCents]));
    const items = catalog.list().map(({ code, label, priceCents }) => ({
      code, label, studioCents: priceCents, priceCents: id === studioScheduleId ? priceCents : own.get(code) ?? null,
    }));
    return { schedule, items };
  }

  function save(body) {
    if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati del listino.');
    const name = scheduleName(body.name);
    const note = scheduleNote(body.note);
    return write(() => {
      if (sameName.get(name, body.id ?? '')) throw new FeeScheduleError(409, 'Esiste già un listino con questo nome.');
      if (body.id === undefined) {
        if (countSchedules.get().total >= maxSchedules) throw new FeeScheduleError(409, `Puoi configurare al massimo ${maxSchedules} listini.`);
        const id = randomUUID();
        insertSchedule.run(id, name, note);
        // Copia da un listino esistente: dallo studio si copiano i prezzi attuali delle Prestazioni.
        if (body.copyFrom !== undefined && body.copyFrom !== null) {
          const source = requireSchedule(body.copyFrom);
          const rows = source.id === studioScheduleId
            ? catalog.list().map(({ code, priceCents }) => ({ code, priceCents: Math.min(priceCents, maxPrice()) }))
            : pricesOf.all(source.id);
          for (const row of rows) upsertPrice.run(id, row.code, row.priceCents);
        }
        return id;
      }
      const current = requireSchedule(body.id);
      const active = body.active ?? current.active === 1;
      if (typeof active !== 'boolean') throw new TypeError('Stato del listino non valido.');
      if (body.id === studioScheduleId && !active) throw new FeeScheduleError(409, 'Il listino dello studio non si può disattivare.');
      if (!updateSchedule.run(name, note, Number(active), body.id, requireVersion(body.version)).changes) {
        throw new FeeScheduleError(409, 'Il listino è cambiato. Aggiorna e riprova.');
      }
      return body.id;
    });
  }

  // Prezzi di più prestazioni in una sola scrittura; null toglie il prezzo proprio.
  function setPrices(id, body) {
    if (!body || !Array.isArray(body.prices) || body.prices.length < 1 || body.prices.length > 250) {
      throw new TypeError('Indica da 1 a 250 prezzi.');
    }
    const prices = body.prices.map(item => {
      if (!item || typeof item.code !== 'string' || !catalog.get(item.code)) throw new TypeError('Scegli prestazioni presenti nel listino dello studio.');
      return { code: item.code, priceCents: price(item.priceCents, currency()) };
    });
    return write(() => {
      requireEditable(id, body.version);
      for (const item of prices) {
        if (item.priceCents === null) deletePrice.run(id, item.code);
        else upsertPrice.run(id, item.code, item.priceCents);
      }
      touch.run(id, body.version);
      return detail(id);
    });
  }

  // Variazione percentuale dei prezzi propri con arrotondamento: anteprima senza scrittura, poi applicazione.
  function adjust(id, body, { apply = false } = {}) {
    const { percentBps, roundCents = 1 } = body ?? {};
    if (!Number.isInteger(percentBps) || percentBps < -5000 || percentBps > 10000 || percentBps === 0) {
      throw new TypeError('Indica una variazione tra -50% e +100%, diversa da zero.');
    }
    if (roundCents !== 1 && !roundingSteps(currency()).includes(roundCents)) throw new TypeError('Scegli un arrotondamento valido.');
    const run = () => {
      const schedule = requireEditable(id, body.version);
      const items = pricesOf.all(id).map(({ code, priceCents }) => {
        const step = BigInt(roundCents) * 10_000n;
        const exact = BigInt(priceCents) * BigInt(10_000 + percentBps);
        const next = Math.min(maxPrice(), Math.max(roundCents, Number((exact + step / 2n) / step) * roundCents));
        return { code, label: catalog.get(code)?.label ?? code, oldCents: priceCents, newCents: next };
      });
      if (!items.length) throw new FeeScheduleError(409, 'Il listino non ha prezzi propri: copia i prezzi o inseriscili prima.');
      if (apply) {
        for (const item of items) if (item.newCents !== item.oldCents) upsertPrice.run(id, item.code, item.newCents);
        touch.run(id, schedule.version);
      }
      return { items, changed: items.filter(item => item.newCents !== item.oldCents).length, version: schedule.version };
    };
    return apply ? write(run) : run();
  }

  // CSV con punto e virgola: Codice;Descrizione;Prezzo (EUR). Prezzo vuoto = usa il listino dello studio.
  function importCsv(id, body, { apply = false } = {}) {
    const csv = body?.csv;
    if (typeof csv !== 'string' || Buffer.byteLength(csv) > 48_000 || csv.includes('�')) {
      throw new TypeError('Carica un CSV UTF-8 di massimo 48 kB.');
    }
    const [header, ...rows] = readRows(csv.replace(/^﻿/, ''));
    const fields = header?.fields.map(text => new Map([...headerFields, ...priceHeaders(currency())]).get(normalized(text))) ?? [];
    if (fields.some(field => !field) || new Set(fields).size !== fields.length || !fields.includes('code') || !fields.includes('price')) {
      throw new TypeError('Il CSV deve contenere le colonne Codice e Prezzo (EUR); Descrizione è facoltativa.');
    }
    if (!rows.length) throw new TypeError('Il CSV deve contenere da 1 a 250 righe di prestazioni.');
    const run = () => {
      const schedule = requireEditable(id, body.version);
      const seen = new Set();
      const totals = { set: 0, cleared: 0, unchanged: 0, invalid: 0 };
      const items = rows.map(({ row, fields: cells }) => {
        const values = Object.fromEntries(fields.map((field, index) => [field, cells[index] ?? '']));
        const code = values.code.trim().toUpperCase();
        let error = null;
        let priceCents = null;
        const amount = /^(\d+)(?:[,.](\d{1,2}))?$/.exec(values.price.trim());
        const cents = amount ? Number(amount[1] + (amount[2] ?? '').padEnd(2, '0')) : 0;
        if (cells.length !== fields.length) error = 'Numero di colonne diverso dall’intestazione.';
        else if (!catalog.get(code)) error = 'Prestazione assente dal listino dello studio.';
        else if (seen.has(code)) error = 'Codice duplicato nel CSV.';
        else if (values.price.trim() && (!cents || cents > maxPrice())) {
          error = 'Prezzo non valido. Usa un importo positivo con al massimo due decimali.';
        } else if (amount) priceCents = cents;
        seen.add(code);
        const oldCents = error ? null : priceOf.get(id, code)?.priceCents ?? null;
        const action = error ? 'invalid' : oldCents === priceCents ? 'unchanged' : priceCents === null ? 'cleared' : 'set';
        totals[action]++;
        return { row, code, label: catalog.get(code)?.label ?? null, oldCents, priceCents, action, ...(error && { error }) };
      });
      if (apply) {
        if (totals.invalid) throw new TypeError('Correggi le righe non valide prima di applicare il CSV.');
        for (const item of items) {
          if (item.action === 'set') upsertPrice.run(id, item.code, item.priceCents);
          else if (item.action === 'cleared') deletePrice.run(id, item.code);
        }
        touch.run(id, schedule.version);
      }
      return { items, totals, version: schedule.version };
    };
    return apply ? write(run) : run();
  }

  // Piano sconto attivo del paziente alla data (Discount Plan): percentuale sul prezzo oppure prezzi di un listino dedicato.
  const clock = studioClock(db);
  let discountQuery;
  function discountOf(patientId, date) {
    discountQuery ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'patient_discount_plans'").get()
      ? db.prepare(`SELECT d.id, d.name, d.kind, d.percent, d.fee_schedule_id AS feeScheduleId FROM patient_discount_plans a
        JOIN discount_plans d ON d.id = a.plan_id
        WHERE a.patient_id = $patient AND d.active = 1 AND a.start_date <= $date AND (a.end_date IS NULL OR a.end_date >= $date)
        ORDER BY a.start_date DESC LIMIT 1`) : false;
    return patientId && discountQuery ? discountQuery.get({ patient: patientId, date: date ?? clock.today() }) : undefined;
  }

  // Prezzo di una prestazione per il paziente e l'operatore: listino del paziente, poi dell'operatore, poi dello studio;
  // il piano sconto in vigore alla data (oggi se non indicata) si applica sul prezzo risultante.
  function resolve(code, { patientId = null, providerId = null, date = null } = {}) {
    const procedure = catalog.get(code);
    if (!procedure) return undefined;
    const schedule = assigned(patientId, providerId);
    const own = schedule.id === studioScheduleId ? undefined : priceOf.get(schedule.id, code)?.priceCents;
    const listed = own ?? procedure.priceCents;
    const discount = discountOf(patientId, date);
    let priceCents = listed;
    if (discount?.kind === 'percent') priceCents = Math.round(listed * (100 - discount.percent) / 100);
    else if (discount) priceCents = priceOf.get(discount.feeScheduleId, code)?.priceCents ?? listed;
    return {
      ...procedure, priceCents,
      feeScheduleId: schedule.id, feeScheduleName: schedule.name, feeScheduleSource: schedule.source, inherited: own === undefined && schedule.id !== studioScheduleId,
      ...(discount && priceCents !== listed && { listPriceCents: listed, discountPlanId: discount.id, discountPlanName: discount.name }),
    };
  }

  return {
    list: () => allSchedules.all().map(publicSchedule),
    get: id => {
      const row = typeof id === 'string' ? byId.get(id) : undefined;
      return row ? publicSchedule(row) : null;
    },
    isActive: id => typeof id === 'string' && byId.get(id)?.active === 1,
    prices: id => pricesOf.all(id).map(row => ({ ...row })),
    detail, save, setPrices, adjust, importCsv, resolve,
    applies: (patientId, providerId) => {
      const { id, name, source } = assigned(patientId, providerId);
      const discount = discountOf(patientId);
      return { id, name, source, ...(discount && { discountPlan: { id: discount.id, name: discount.name } }) };
    },
  };
}
