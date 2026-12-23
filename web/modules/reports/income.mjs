// Produzione e incassi (Production and Income del desktop): movimenti, giorni, mesi, operatori, produzione netta e compensi.
// Tutti i report partono dalle stesse voci, quindi a parità di periodo e operatori i totali coincidono.
// - Produzione: addebiti ordinari. Rettifiche con segno. Movimenti stornati e storni non contano.
// - Operatore di un addebito: quello scritto sul movimento, poi quello della visita, poi quello della prestazione in Cartella.
// - Incassi: seguono gli addebiti a cui sono imputati; il resto è in «Incassi non imputati». I rimborsi li riducono.
// - I trasferimenti di incassi tra pazienti non sono né produzione né incassi.
import { attachProduction } from '../agenda/production.mjs';
import { studioClock } from '../studio/clock.mjs';

export const incomeTypes = ['income-daily', 'income-monthly', 'income-annual', 'providers', 'net-production', 'payroll', 'payroll-detail'];
export const incomeRowLimit = 5000;
const dayMs = 86_400_000;
const unassigned = '';
const unallocated = 'unallocated';
const specialNames = new Map([[unassigned, 'Senza operatore'], [unallocated, 'Incassi non imputati']]);

const cents = (key, label) => ({ key, label, kind: 'cents' });
const text = (key, label) => ({ key, label, kind: 'text' });
const productionColumns = [cents('billedCents', 'Produzione'), cents('adjustmentCents', 'Rettifiche'), cents('netCents', 'Produzione netta')];
const incomeColumns = [cents('patientCents', 'Incassi dei pazienti'), cents('insuranceCents', 'Incassi delle compagnie'), cents('collectedCents', 'Incassato')];
const planColumns = [cents('scheduledCents', 'Programmato'), cents('expectedCents', 'Totale previsto')];
const goalColumns = [cents('goalCents', 'Obiettivo'), { key: 'goalPercent', label: 'Obiettivo raggiunto %', kind: 'percent' }];

const emptySums = () => ({ billedCents: 0, adjustmentCents: 0, patientCents: 0, insuranceCents: 0, scheduledCents: 0, goalCents: 0 });
function add(sums, item) {
  for (const key of Object.keys(sums)) sums[key] += item[key] ?? 0;
  return sums;
}
// Colonne derivate: produzione netta, totale previsto, incassato e percentuale dell'obiettivo.
function complete(sums) {
  const netCents = sums.billedCents + sums.adjustmentCents;
  return { ...sums, netCents, collectedCents: sums.patientCents + sums.insuranceCents, expectedCents: netCents + sums.scheduledCents,
    goalPercent: sums.goalCents ? Math.round(netCents * 1000 / sums.goalCents) / 10 : null };
}

/** SQL dell'operatore di un addebito: movimento, poi visita, poi Cartella. */
export const tableProvider = alias => `COALESCE(${alias}.provider_id,
  (SELECT a.provider_id FROM completed_appointment_procedures d JOIN appointments a ON a.id = d.appointment_id WHERE d.charge_id = ${alias}.id LIMIT 1),
  (SELECT c.provider_id FROM clinical_procedures c WHERE c.charge_id = ${alias}.id LIMIT 1))`;
export const notReversed = alias => `NOT EXISTS (SELECT 1 FROM account_entries s WHERE s.reverses_id = ${alias}.id)`;
const relatedProvider = alias => `(SELECT ${tableProvider('o')} FROM account_entries o WHERE o.id = ${alias}.related_entry_id)`;
// Un rimborso toglie l'incasso all'operatore dell'addebito rimborsato; se l'addebito è stornato (o manca) il pagamento non è più imputato.
const refundProvider = alias => `CASE WHEN EXISTS (SELECT 1 FROM account_entries o WHERE o.id = ${alias}.related_entry_id AND ${notReversed('o')})
  THEN COALESCE(${relatedProvider(alias)}, ${alias}.provider_id, '') ELSE '${unallocated}' END`;

export function attachIncomeReports(db, { readRange, compensation }) {
  const clock = studioClock(db);
  const has = name => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  let prepared;
  // Preparate al primo uso: le tabelle appartengono a moduli collegati dopo i report.
  function statements() {
    if (prepared) return prepared;
    if (!['agenda_providers', 'account_allocations', 'completed_appointment_procedures', 'clinical_procedures', 'patients'].every(has)) return null;
    const insurance = has('insurance_claims') ? 'EXISTS (SELECT 1 FROM insurance_claims i WHERE i.payment_entry_id = e.id)' : '0';
    const valid = `e.date BETWEEN ? AND ? AND e.reverses_id IS NULL AND ${notReversed('e')}`;
    const columns = "e.id, e.patient_id AS patientId, p.last_name || ' ' || p.first_name AS patient, e.date, e.created_at AS createdAt, e.label, e.amount_cents AS amount, e.method, e.note, e.receipt_number AS receipt, e.adjustment_type AS adjustmentType";
    const from = 'FROM account_entries e JOIN patients p ON p.id = e.patient_id';
    prepared = {
      providers: db.prepare('SELECT id, name FROM agenda_providers ORDER BY name COLLATE NOCASE, id'),
      production: db.prepare(`SELECT ${columns}, e.kind, e.subtype, COALESCE(e.procedure_code, '') AS code, e.related_entry_id AS relatedId,
          COALESCE(${tableProvider('e')}, ${relatedProvider('e')}, '') AS provider
        ${from} WHERE ${valid} AND (e.kind = 'debit' AND e.subtype IS NULL OR e.subtype = 'adjustment' AND e.transfer_id IS NULL)
        ORDER BY e.date, e.created_at, e.rowid`),
      income: db.prepare(`SELECT ${columns}, e.subtype, CASE WHEN e.subtype = 'refund' THEN ${refundProvider('e')} END AS provider, ${insurance} AS insurance
        ${from} WHERE ${valid} AND (e.kind = 'payment' AND e.subtype IS NULL OR e.subtype = 'refund') ORDER BY e.date, e.created_at, e.rowid`),
      allocations: db.prepare(`SELECT x.payment_id AS paymentId, x.amount_cents AS amount,
          CASE WHEN d.transfer_id IS NOT NULL THEN '${unallocated}' WHEN d.subtype = 'refund' THEN ${refundProvider('d')}
            ELSE COALESCE(${tableProvider('d')}, ${relatedProvider('d')}, e.provider_id, '') END AS provider
        FROM account_allocations x JOIN account_entries e ON e.id = x.payment_id JOIN account_entries d ON d.id = x.debit_id
        WHERE ${valid} AND e.kind = 'payment' AND e.subtype IS NULL`),
      day: attachProduction(db).plan,
    };
    return prepared;
  }

  function chosenProviders(value, names) {
    if (!Array.isArray(value) || value.length > 200 || value.some(id => id !== 'unassigned' && id !== unallocated && !names.has(id))) {
      throw new TypeError('Operatore non disponibile.');
    }
    return value.length ? new Set(value.map(id => id === 'unassigned' ? unassigned : id)) : null;
  }

  // Voci del periodo: una per movimento e operatore. Un pagamento imputato a più operatori dà una voce per ciascuno.
  function facts(query, from, to, keep) {
    const items = [];
    const push = ({ id, patientId, patient, date, createdAt, label, method, note, receipt, adjustmentType, code = '', relatedId = null }, provider, amounts) => {
      if (keep(provider)) items.push({ id, patientId, patient, date, createdAt, label, method, note, receipt, adjustmentType, code, relatedId, provider, ...amounts });
    };
    for (const row of query.production.all(from, to)) {
      push(row, row.provider, row.subtype ? { adjustmentCents: row.kind === 'debit' ? row.amount : -row.amount } : { billedCents: row.amount });
    }
    const shares = new Map();
    for (const { paymentId, provider, amount } of query.allocations.all(from, to)) {
      if (!shares.has(paymentId)) shares.set(paymentId, new Map());
      const share = shares.get(paymentId);
      share.set(provider, (share.get(provider) ?? 0) + amount);
    }
    for (const row of query.income.all(from, to)) {
      const key = row.insurance ? 'insuranceCents' : 'patientCents';
      if (row.subtype === 'refund') {
        push(row, row.provider, { patientCents: -row.amount });
        continue;
      }
      const share = shares.get(row.id) ?? new Map();
      const rest = row.amount - [...share.values()].reduce((sum, amount) => sum + amount, 0);
      if (rest) share.set(unallocated, (share.get(unallocated) ?? 0) + rest);
      for (const [provider, amount] of share) push(row, provider, { [key]: amount });
    }
    return items.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0);
  }

  // Programmato e obiettivo per giorno e operatore, con lo stesso calcolo della Produzione del giorno in Agenda.
  function* plans(query, { first, last }, keep) {
    for (let timestamp = first; timestamp <= last; timestamp += dayMs) {
      const date = new Date(timestamp).toISOString().slice(0, 10);
      for (const item of query.day(clock.dayRange(date))) if (keep(item.providerId ?? unassigned)) yield { ...item, date, provider: item.providerId ?? unassigned };
    }
  }

  const limited = rows => ({ rows: rows.slice(0, incomeRowLimit), truncated: rows.length > incomeRowLimit });
  const totalOf = items => complete(items.reduce(add, emptySums()));
  const withGoal = (columns, totals) => totals.goalCents ? [...columns, ...goalColumns] : columns;

  function daily({ items, name }) {
    const rows = items.map(item => ({ ...complete(add(emptySums(), item)), date: item.date, patientId: item.patientId, patient: item.patient, label: item.label, provider: name(item.provider) }));
    return { columns: [{ key: 'date', label: 'Data', kind: 'date' }, text('patient', 'Paziente'), text('label', 'Descrizione'), text('provider', 'Operatore'),
      ...productionColumns.slice(0, 2), ...incomeColumns.slice(0, 2)], ...limited(rows), totals: totalOf(items) };
  }

  function byPeriod({ items, planned, range }, monthly) {
    const keyOf = date => monthly ? date.slice(0, 7) : date;
    const periods = new Map();
    for (let timestamp = range.first; timestamp <= range.last; timestamp += dayMs) periods.set(keyOf(new Date(timestamp).toISOString().slice(0, 10)), emptySums());
    const all = [...items, ...planned];
    for (const item of all) add(periods.get(keyOf(item.date)), item);
    const totals = totalOf(all);
    return { columns: withGoal([{ key: 'period', label: monthly ? 'Mese' : 'Data', kind: monthly ? 'month' : 'date' }, ...productionColumns, ...planColumns, ...incomeColumns], totals),
      rows: [...periods].map(([period, sums]) => ({ period, ...complete(sums) })), totals };
  }

  function byProvider({ items, planned, names, chosen, name }) {
    const rows = new Map((chosen ? [...names.keys(), unassigned].filter(id => chosen.has(id)) : [...names.keys(), unassigned]).map(id => [id, { charges: 0, sums: emptySums() }]));
    const all = [...items, ...planned];
    for (const item of all) {
      if (!rows.has(item.provider)) rows.set(item.provider, { charges: 0, sums: emptySums() });
      const row = rows.get(item.provider);
      add(row.sums, item);
      if (item.billedCents) row.charges++;
    }
    const totals = { charges: items.filter(item => item.billedCents).length, ...totalOf(all) };
    return { columns: withGoal([text('provider', 'Operatore'), { key: 'charges', label: 'Addebiti', kind: 'count' }, ...productionColumns, ...planColumns, ...incomeColumns], totals),
      rows: [...rows].map(([id, { charges, sums }]) => ({ provider: name(id), charges, ...complete(sums) })), totals };
  }

  // Una riga per addebito, con le rettifiche del periodo riferite a lui; le altre rettifiche hanno una riga propria.
  function netProduction({ items, name }) {
    const produced = items.filter(item => item.billedCents || item.adjustmentCents);
    const charges = new Map(produced.filter(item => item.billedCents).map(item => [item.id, { item, sums: add(emptySums(), item) }]));
    const lines = [];
    for (const item of produced) {
      const charge = charges.get(item.relatedId);
      if (item.billedCents) lines.push(charges.get(item.id));
      else if (charge && charge.item.provider === item.provider) add(charge.sums, item);
      else lines.push({ item, sums: add(emptySums(), item) });
    }
    return { columns: [{ key: 'date', label: 'Data', kind: 'date' }, text('patient', 'Paziente'), text('code', 'Codice'), text('label', 'Descrizione'), text('provider', 'Operatore'), ...productionColumns],
      ...limited(lines.map(({ item, sums }) => ({ date: item.date, patientId: item.patientId, patient: item.patient, code: item.code, label: item.label, provider: name(item.provider), ...complete(sums) }))),
      totals: totalOf(produced) };
  }

  // Compensi: percentuale attuale dell'operatore sulla produzione netta o sugli incassi. L'arrotondamento segue il totale
  // progressivo, così la somma delle righe è sempre uguale alla percentuale applicata al totale dell'operatore.
  function payroll({ items, names, name }, detailed) {
    const rates = compensation();
    const groups = new Map();
    for (const item of items) {
      if (!names.has(item.provider)) continue;
      const key = [item.provider, item.date, detailed ? item.patientId : ''].join('|');
      if (!groups.has(key)) groups.set(key, { item, sums: emptySums() });
      add(groups.get(key).sums, item);
    }
    const order = new Map([...names.keys()].map((id, index) => [id, index]));
    const progress = new Map();
    const rows = [...groups.values()].sort((a, b) => order.get(a.item.provider) - order.get(b.item.provider) || a.item.date.localeCompare(b.item.date)
      || a.item.patient.localeCompare(b.item.patient, 'it')).map(({ item, sums }) => {
      const row = complete(sums);
      const rate = rates.get(item.provider);
      let compensationCents = null;
      const before = progress.get(item.provider) ?? { baseCents: 0, compensationCents: 0 };
      if (rate) {
        const baseCents = before.baseCents + (rate.basis === 'income' ? row.collectedCents : row.netCents);
        const reached = Math.round(baseCents * rate.bps / 10_000);
        compensationCents = reached - before.compensationCents;
        progress.set(item.provider, { baseCents, compensationCents: reached });
      }
      return { provider: name(item.provider), date: item.date, ...(detailed && { patientId: item.patientId, patient: item.patient }), ...row,
        basis: rate ? rate.basis === 'income' ? 'Incassato' : 'Produzione netta' : '', percent: rate ? rate.bps / 100 : null, compensationCents };
    });
    const paid = [...progress].map(([id, sums]) => ({ provider: name(id), ...sums }));
    return { columns: [text('provider', 'Operatore'), { key: 'date', label: 'Data', kind: 'date' }, ...(detailed ? [text('patient', 'Paziente')] : []), ...productionColumns, ...incomeColumns,
      text('basis', 'Base del compenso'), { key: 'percent', label: 'Percentuale', kind: 'percent' }, cents('compensationCents', 'Compenso')],
    ...limited(rows), compensation: paid,
    totals: { ...totalOf([...groups.values()].map(group => group.sums)), percent: null, compensationCents: paid.reduce((sum, row) => sum + row.compensationCents, 0) } };
  }

  /** Voci del periodo per gli altri report: stessi criteri di produzione e incassi. `keep` riceve l'operatore ('' o 'unallocated' se manca). */
  const periodFacts = (from, to, keep = () => true) => {
    const query = statements();
    return query ? facts(query, from, to, keep) : [];
  };

  return { facts: periodFacts, run(type, params) {
    const range = readRange(params);
    const { from, to } = range;
    const query = statements();
    db.exec('SAVEPOINT read_income');
    try {
      const names = new Map((query?.providers.all() ?? []).map(({ id, name }) => [id, name]));
      const chosen = chosenProviders(params.providers ?? [], names);
      const keep = provider => !chosen || chosen.has(provider);
      const planning = ['income-monthly', 'income-annual', 'providers'].includes(type);
      const data = { range, names, chosen, name: id => names.get(id) ?? specialNames.get(id) ?? 'Senza operatore',
        items: query ? facts(query, from, to, keep) : [], planned: query && planning ? [...plans(query, range, keep)] : [] };
      const report = type === 'income-daily' ? daily(data) : type === 'income-monthly' ? byPeriod(data, false) : type === 'income-annual' ? byPeriod(data, true)
        : type === 'providers' ? byProvider(data) : type === 'net-production' ? netProduction(data) : payroll(data, type === 'payroll-detail');
      return { type, from, to, ...report, ...(params.includeProviders && { providers: [...names].map(([id, name]) => ({ id, name })) }) };
    } finally {
      db.exec('RELEASE read_income');
    }
  } };
}

// Percentuale facoltativa per operatore, separata dall'anagrafica degli operatori perché quella è leggibile da tutta l'Agenda.
export function attachCompensation(db, { conflict }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS provider_compensation (
      provider_id TEXT PRIMARY KEY NOT NULL,
      bps INTEGER NOT NULL CHECK (bps BETWEEN 1 AND 10000),
      basis TEXT NOT NULL CHECK (basis IN ('production', 'income'))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS provider_compensation_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    INSERT INTO provider_compensation_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
  `);
  const rates = () => new Map(db.prepare('SELECT provider_id AS id, bps, basis FROM provider_compensation').all().map(({ id, ...rate }) => [id, rate]));
  function get() {
    const saved = rates();
    return { version: db.prepare('SELECT version FROM provider_compensation_state WHERE id = 1').get().version,
      providers: db.prepare("SELECT id, name, active FROM agenda_providers WHERE role <> 'assistant' ORDER BY name COLLATE NOCASE, id").all()
        .filter(({ id, active }) => active || saved.has(id))
        .map(({ id, name }) => ({ id, name, bps: saved.get(id)?.bps ?? null, basis: saved.get(id)?.basis ?? 'production' })) };
  }
  function save(body) {
    if (!Array.isArray(body?.providers)) throw new TypeError('Indica gli operatori e le percentuali.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const before = get();
      const known = new Set(before.providers.map(({ id }) => id));
      const ids = body.providers.map(item => item?.id);
      if (new Set(ids).size !== ids.length || ids.some(id => !known.has(id))) throw new TypeError('Scegli operatori esistenti, senza ripetizioni.');
      for (const { bps, basis } of body.providers) {
        if (bps !== null && (!Number.isSafeInteger(bps) || bps < 1 || bps > 10_000)) throw new TypeError('La percentuale va da 0,01 a 100, oppure resta vuota.');
        if (!['production', 'income'].includes(basis)) throw new TypeError('Scegli la base del compenso: produzione netta o incassato.');
      }
      if (body.version !== before.version) conflict('I compensi sono cambiati. Aggiorna e riprova.');
      for (const { id, bps, basis } of body.providers) {
        if (bps === null) db.prepare('DELETE FROM provider_compensation WHERE provider_id = ?').run(id);
        else db.prepare('INSERT INTO provider_compensation (provider_id, bps, basis) VALUES (?, ?, ?) ON CONFLICT (provider_id) DO UPDATE SET bps = excluded.bps, basis = excluded.basis').run(id, bps, basis);
      }
      db.exec('UPDATE provider_compensation_state SET version = version + 1');
      const after = get();
      db.exec('COMMIT');
      return { before, after };
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return { get, save, rates };
}
