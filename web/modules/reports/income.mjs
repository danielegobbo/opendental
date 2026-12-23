// Produzione e incassi (Production and Income del desktop): movimenti, giorni, mesi, operatori, produzione netta e compensi.
// Tutti i report partono dalle stesse voci, quindi a parità di periodo e operatori i totali coincidono.
// - Produzione: addebiti ordinari. Rettifiche con segno. Uno storno conta nella propria data, con segno opposto (movements.mjs).
// - Operatore di un addebito: quello scritto sul movimento, poi quello della visita, poi quello della prestazione in Cartella.
// - Incassi: seguono gli addebiti a cui sono imputati; il resto è in «Incassi non imputati». I rimborsi li riducono.
// - I trasferimenti di incassi tra pazienti non sono né produzione né incassi.
import { attachProduction } from '../agenda/production.mjs';
import { studioClock } from '../studio/clock.mjs';
import { movements } from './movements.mjs';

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

export const emptySums = () => ({ billedCents: 0, adjustmentCents: 0, patientCents: 0, insuranceCents: 0, scheduledCents: 0, goalCents: 0 });
export function add(sums, item) {
  for (const key of Object.keys(sums)) sums[key] += item[key] ?? 0;
  return sums;
}
// Colonne derivate: produzione netta, totale previsto, incassato e percentuale dell'obiettivo.
export function complete(sums) {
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

export function attachIncomeReports(db, { readRange, payroll }) {
  const clock = studioClock(db);
  const has = name => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  let prepared;
  // Preparate al primo uso: le tabelle appartengono a moduli collegati dopo i report.
  function statements() {
    if (prepared) return prepared;
    if (!['agenda_providers', 'account_allocations', 'completed_appointment_procedures', 'clinical_procedures', 'patients'].every(has)) return null;
    const insurance = has('insurance_claims') ? '(EXISTS (SELECT 1 FROM insurance_claims i WHERE i.payment_entry_id = e.id) OR EXISTS (SELECT 1 FROM account_reversed_claim_payments s WHERE s.payment_id = e.id))' : '0';
    const columns = "m.id, m.originalId, m.sign, e.patient_id AS patientId, p.last_name || ' ' || p.first_name AS patient, m.date, m.createdAt, m.label, e.amount_cents * m.sign AS amount, e.method, m.note, e.receipt_number AS receipt, e.adjustment_type AS adjustmentType";
    const from = `FROM ${movements} m JOIN account_entries e ON e.id = m.originalId JOIN patients p ON p.id = e.patient_id`;
    prepared = {
      providers: db.prepare('SELECT id, name FROM agenda_providers ORDER BY name COLLATE NOCASE, id'),
      production: db.prepare(`SELECT ${columns}, e.kind, e.subtype, COALESCE(e.procedure_code, '') AS code, e.related_entry_id AS relatedId,
          COALESCE(${tableProvider('e')}, ${relatedProvider('e')}, '') AS provider
        ${from} WHERE e.kind = 'debit' AND e.subtype IS NULL OR e.subtype = 'adjustment' AND e.transfer_id IS NULL
        ORDER BY m.date, m.createdAt, m.position`),
      income: db.prepare(`SELECT ${columns}, e.subtype, CASE WHEN e.subtype = 'refund' THEN ${refundProvider('e')} END AS provider, ${insurance} AS insurance
        ${from} WHERE e.kind = 'payment' AND e.subtype IS NULL OR e.subtype = 'refund' ORDER BY m.date, m.createdAt, m.position`),
      allocations: db.prepare(`SELECT x.payment_id AS paymentId, x.amount_cents AS amount,
          CASE WHEN d.transfer_id IS NOT NULL THEN '${unallocated}' WHEN d.subtype = 'refund' THEN ${refundProvider('d')}
            ELSE COALESCE(${tableProvider('d')}, ${relatedProvider('d')}, e.provider_id, '') END AS provider
        FROM (SELECT * FROM account_allocations UNION ALL SELECT * FROM account_released_allocations) x JOIN account_entries e ON e.id = x.payment_id JOIN account_entries d ON d.id = x.debit_id
        WHERE e.kind = 'payment' AND e.subtype IS NULL AND e.id IN (SELECT m.originalId FROM ${movements} m)`),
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

  // Voci del periodo: una per movimento e operatore. Un pagamento imputato a più operatori dà una voce per ciascuno, e il suo
  // storno anche. `id` è il movimento mostrato, `originalId` quello stornato (uguale a `id` se non è uno storno).
  function facts(query, from, to, keep) {
    const items = [];
    const push = ({ id, originalId, patientId, patient, date, createdAt, label, method, note, receipt, adjustmentType, code = '', relatedId = null }, provider, amounts) => {
      if (keep(provider)) items.push({ id, originalId, patientId, patient, date, createdAt, label, method, note, receipt, adjustmentType, code, relatedId, provider, ...amounts });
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
      const share = shares.get(row.originalId) ?? new Map();
      const rest = row.amount * row.sign - [...share.values()].reduce((sum, amount) => sum + amount, 0);
      if (rest) share.set(unallocated, (share.get(unallocated) ?? 0) + rest);
      for (const [provider, amount] of share) push(row, provider, { [key]: amount * row.sign });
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

  // A schermo un numero massimo di righe; il CSV le chiede tutte.
  const limited = (rows, full) => ({ rows: full ? rows : rows.slice(0, incomeRowLimit), truncated: !full && rows.length > incomeRowLimit });
  const totalOf = items => complete(items.reduce(add, emptySums()));
  const withGoal = (columns, totals) => totals.goalCents ? [...columns, ...goalColumns] : columns;

  function daily({ items, name, full }) {
    const rows = items.map(item => ({ ...complete(add(emptySums(), item)), date: item.date, patientId: item.patientId, patient: item.patient, label: item.label, provider: name(item.provider) }));
    return { columns: [{ key: 'date', label: 'Data', kind: 'date' }, text('patient', 'Paziente'), text('label', 'Descrizione'), text('provider', 'Operatore'),
      ...productionColumns.slice(0, 2), ...incomeColumns.slice(0, 2)], ...limited(rows, full), totals: totalOf(items) };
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
      row.charges += Math.sign(item.billedCents ?? 0);
    }
    const totals = { charges: items.reduce((sum, item) => sum + Math.sign(item.billedCents ?? 0), 0), ...totalOf(all) };
    return { columns: withGoal([text('provider', 'Operatore'), { key: 'charges', label: 'Addebiti', kind: 'count' }, ...productionColumns, ...planColumns, ...incomeColumns], totals),
      rows: [...rows].map(([id, { charges, sums }]) => ({ provider: name(id), charges, ...complete(sums) })), totals };
  }

  // Una riga per addebito, con le rettifiche del periodo riferite a lui; storni e altre rettifiche hanno una riga propria.
  function netProduction({ items, name, full }) {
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
      ...limited(lines.map(({ item, sums }) => ({ date: item.date, patientId: item.patientId, patient: item.patient, code: item.code, label: item.label, provider: name(item.provider), ...complete(sums) })), full),
      totals: totalOf(produced) };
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
      const data = { range, full: params.full, names, chosen, name: id => names.get(id) ?? specialNames.get(id) ?? 'Senza operatore',
        items: query ? facts(query, from, to, keep) : [], planned: query && planning ? [...plans(query, range, keep)] : [] };
      const report = type === 'income-daily' ? daily(data) : type === 'income-monthly' ? byPeriod(data, false) : type === 'income-annual' ? byPeriod(data, true)
        : type === 'providers' ? byProvider(data) : type === 'net-production' ? netProduction(data) : payroll({ ...data, from, to, keep, limited }, type === 'payroll-detail');
      return { type, from, to, ...report, ...(params.includeProviders && { providers: [...names].map(([id, name]) => ({ id, name })) }) };
    } finally {
      db.exec('RELEASE read_income');
    }
  } };
}
