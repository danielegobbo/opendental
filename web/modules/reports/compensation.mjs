// Compensi degli operatori: percentuali con data di decorrenza, prospetti e conteggi approvati.
// - Il calcolo è per giorno e paziente con la percentuale in vigore quel giorno. La liquidazione è mensile: l'arrotondamento
//   segue il totale progressivo del mese per la stessa percentuale, anche quando il report parte a metà mese. Così giorni
//   letti separatamente e periodo unico danno lo stesso totale, e quello di più mesi è la somma dei mesi.
// - Si approva un mese intero concluso. I conteggi di parti di mese delle versioni precedenti restano validi e si completano.
// - Un conteggio approvato conserva le righe com'erano: i report di quei giorni leggono quelle, non i dati attuali.
// - Se i dati di un periodo approvato cambiano, la differenza va nel periodo seguente come «Conguaglio», nel primo giorno
//   dopo l'ultimo conteggio approvato dell'operatore. Un conteggio che contiene quel giorno la comprende.
import { createHash, randomUUID } from 'node:crypto';
import { studioClock } from '../studio/clock.mjs';
import { add, complete, emptySums } from './income.mjs';

const always = '';
const statuses = { approved: 'Approvato', open: 'Aperto', settlement: 'Conguaglio' };
const basisNames = { income: 'Incassato', production: 'Produzione netta' };

function readDay(value, message) {
  if (typeof value !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(value)
    || new Date(value + 'T00:00:00Z').toJSON()?.slice(0, 10) !== value) throw new TypeError(message);
  return value;
}

const monthStart = day => day.slice(0, 8) + '01';
const isMonthEnd = day => new Date(Date.parse(day + 'T00:00:00Z') + 86_400_000).getUTCDate() === 1;
// Metà centesimo lontano da zero: un addebito e il suo storno in un altro mese si annullano.
const roundCents = value => Math.sign(value) * Math.round(Math.abs(value));

function transaction(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Percentuali facoltative, separate dall'anagrafica degli operatori perché quella è leggibile da tutta l'Agenda. */
export function attachCompensation(db, { conflict }) {
  const clock = studioClock(db);
  const has = name => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  const migrate = !has('provider_compensation_rates') && has('provider_compensation');
  db.exec('SAVEPOINT attach_compensation');
  try {
    // `effective_from` vuoto: da sempre. `bps` nullo: da quella data nessun compenso.
    db.exec(`
      CREATE TABLE IF NOT EXISTS provider_compensation_rates (
        provider_id TEXT NOT NULL,
        effective_from TEXT NOT NULL,
        bps INTEGER CHECK (bps BETWEEN 1 AND 10000),
        basis TEXT NOT NULL CHECK (basis IN ('production', 'income')),
        PRIMARY KEY (provider_id, effective_from)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS provider_compensation_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
      ) STRICT;
      INSERT INTO provider_compensation_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
    `);
    // Percentuali uniche delle versioni precedenti: valgono anche per il passato finché non se ne indica un'altra.
    if (migrate) db.exec(`INSERT INTO provider_compensation_rates (provider_id, effective_from, bps, basis) SELECT provider_id, '', bps, basis FROM provider_compensation`);
    db.exec('RELEASE attach_compensation');
  } catch (error) {
    db.exec('ROLLBACK TO attach_compensation; RELEASE attach_compensation');
    throw error;
  }

  const readAll = db.prepare('SELECT provider_id AS id, effective_from AS effectiveFrom, bps, basis FROM provider_compensation_rates ORDER BY provider_id, effective_from DESC');
  function history() {
    const rates = new Map();
    for (const { id, ...rate } of readAll.all()) {
      if (!rates.has(id)) rates.set(id, []);
      rates.get(id).push(rate);
    }
    return rates;
  }
  /** Lettore delle percentuali: (operatore, giorno) → percentuale in vigore, oppure null. */
  function reader() {
    const rates = history();
    return (id, day) => {
      const rate = rates.get(id)?.find(({ effectiveFrom }) => effectiveFrom <= day);
      return rate?.bps ? rate : null;
    };
  }
  function get() {
    const rates = history();
    const today = clock.today();
    return { version: db.prepare('SELECT version FROM provider_compensation_state WHERE id = 1').get().version, today,
      providers: db.prepare("SELECT id, name, active FROM agenda_providers WHERE role <> 'assistant' ORDER BY name COLLATE NOCASE, id").all()
        .filter(({ id, active }) => active || rates.has(id))
        .map(({ id, name }) => {
          const list = (rates.get(id) ?? []).map(rate => ({ ...rate }));
          const current = list.find(({ effectiveFrom }) => effectiveFrom <= today);
          return { id, name, bps: current?.bps ?? null, basis: current?.basis ?? 'production', history: list };
        }) };
  }
  // Si registrano solo le percentuali diverse da quelle già in vigore alla data indicata. `remove` toglie decorrenze sbagliate.
  function save(body) {
    const { providers = [], remove = [], effectiveFrom, version } = body ?? {};
    if (!Array.isArray(providers) || !Array.isArray(remove)) throw new TypeError('Indica gli operatori e le percentuali.');
    return transaction(db, () => {
      const before = get();
      const known = new Map(before.providers.map(provider => [provider.id, provider]));
      const ids = providers.map(item => item?.id);
      if (new Set(ids).size !== ids.length || [...ids, ...remove.map(item => item?.id)].some(id => !known.has(id))) throw new TypeError('Scegli operatori esistenti, senza ripetizioni.');
      if (providers.length && effectiveFrom !== always) readDay(effectiveFrom, 'Indica da quando vale la percentuale.');
      for (const { bps, basis } of providers) {
        if (bps !== null && (!Number.isSafeInteger(bps) || bps < 1 || bps > 10_000)) throw new TypeError('La percentuale va da 0,01 a 100, oppure resta vuota.');
        if (!Object.hasOwn(basisNames, basis)) throw new TypeError('Scegli la base del compenso: produzione netta o incassato.');
      }
      if (version !== before.version) conflict('I compensi sono cambiati. Aggiorna e riprova.');
      for (const { id, effectiveFrom: day } of remove) {
        if (!db.prepare('DELETE FROM provider_compensation_rates WHERE provider_id = ? AND effective_from = ?').run(id, String(day)).changes) throw new TypeError('Decorrenza non trovata.');
      }
      const rateAt = reader();
      for (const { id, bps, basis } of providers) {
        const current = rateAt(id, effectiveFrom);
        if ((current?.bps ?? null) === bps && (bps === null || current.basis === basis)) continue;
        db.prepare(`INSERT INTO provider_compensation_rates (provider_id, effective_from, bps, basis) VALUES (?, ?, ?, ?)
          ON CONFLICT (provider_id, effective_from) DO UPDATE SET bps = excluded.bps, basis = excluded.basis`).run(id, effectiveFrom, bps, basis);
      }
      db.exec('UPDATE provider_compensation_state SET version = version + 1');
      return { before, after: get() };
    });
  }
  return { get, save, reader };
}

const sumKeys = ['billedCents', 'adjustmentCents', 'patientCents', 'insuranceCents'];
const pick = sums => Object.fromEntries(sumKeys.map(key => [key, sums[key] ?? 0]));
const zero = () => ({ ...emptySums(), baseCents: 0, compensationCents: 0 });
const amountKeys = [...sumKeys, 'baseCents', 'compensationCents'];
function addAmounts(target, item, sign = 1) {
  for (const key of amountKeys) target[key] += sign * (item[key] ?? 0);
  return target;
}
const hasAmounts = item => amountKeys.some(key => item[key]);
const cents = (key, label) => ({ key, label, kind: 'cents' });
const text = (key, label) => ({ key, label, kind: 'text' });

/** Prospetti dei compensi e conteggi approvati. `facts` sono le voci di income.mjs, `rateAt()` dà il lettore delle percentuali. */
export function attachPayroll(db, { readRange, facts, rateAt, fail }) {
  const clock = studioClock(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS compensation_approvals (
      id TEXT PRIMARY KEY NOT NULL,
      provider_id TEXT NOT NULL,
      from_day TEXT NOT NULL,
      to_day TEXT NOT NULL CHECK (to_day >= from_day),
      -- Righe del periodo com'erano all'approvazione (solo identificativi dei pazienti) e conguaglio compreso.
      lines TEXT NOT NULL CHECK (json_valid(lines)),
      settlement TEXT NOT NULL CHECK (json_valid(settlement)),
      settlement_day TEXT,
      compensation_cents INTEGER NOT NULL,
      approved_at TEXT NOT NULL,
      approved_by TEXT NOT NULL,
      cancelled_at TEXT,
      cancelled_by TEXT,
      cancel_reason TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS compensation_approvals_provider ON compensation_approvals(provider_id, from_day);
  `);
  const readApprovals = db.prepare(`SELECT id, provider_id AS providerId, from_day AS "from", to_day AS "to", lines, settlement, settlement_day AS settlementDay,
    compensation_cents AS compensationCents, approved_at AS approvedAt, approved_by AS approvedBy, cancelled_at AS cancelledAt, cancelled_by AS cancelledBy, cancel_reason AS cancelReason
    FROM compensation_approvals ORDER BY from_day, approved_at, rowid`);
  const approvals = () => readApprovals.all().map(row => ({ ...row, lines: JSON.parse(row.lines), settlement: JSON.parse(row.settlement) }));

  // Righe per giorno e paziente con base e compenso, per un operatore. Le voci sono dell'operatore e partono dall'inizio di un mese.
  function calculate(items, provider, rate) {
    const groups = new Map();
    for (const item of items) {
      const key = item.date + '|' + item.patientId;
      if (!groups.has(key)) groups.set(key, { date: item.date, patientId: item.patientId, sums: emptySums() });
      add(groups.get(key).sums, item);
    }
    const progress = new Map();
    return [...groups.values()].sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.patientId < b.patientId ? -1 : 1).map(({ date, patientId, sums }) => {
      const line = { date, patientId, ...pick(sums), basis: null, bps: null, baseCents: 0, compensationCents: null };
      const current = rate(provider, date);
      if (!current) return line;
      const { netCents, collectedCents } = complete(sums);
      const baseCents = current.basis === 'income' ? collectedCents : netCents;
      const step = monthStart(date) + '|' + current.effectiveFrom;
      const before = progress.get(step) ?? { base: 0, reached: 0 };
      const base = before.base + baseCents;
      const reached = roundCents(base * current.bps / 10_000);
      progress.set(step, { base, reached });
      return { ...line, basis: current.basis, bps: current.bps, baseCents, compensationCents: reached - before.reached };
    });
  }

  // Situazione dei conteggi attivi: per ogni operatore i periodi approvati, il calcolo attuale di quei giorni e il conguaglio aperto.
  function approvedState(keep = () => true) {
    const active = approvals().filter(item => !item.cancelledAt && keep(item.providerId));
    const state = new Map();
    if (!active.length) return state;
    const providers = new Set(active.map(({ providerId }) => providerId));
    const first = active.reduce((day, item) => item.from < day ? item.from : day, active[0].from);
    const last = active.reduce((day, item) => item.to > day ? item.to : day, active[0].to);
    const items = Map.groupBy(facts(monthStart(first), last, provider => providers.has(provider)), item => item.provider);
    const rate = rateAt();
    for (const approval of active) {
      const { providerId, from, to } = approval;
      if (!state.has(providerId)) state.set(providerId, { approvals: [], settlement: zero(), day: null });
      const entry = state.get(providerId);
      const current = calculate((items.get(providerId) ?? []).filter(({ date }) => date >= monthStart(from) && date <= to), providerId, rate)
        .filter(({ date }) => date >= from).reduce((sum, line) => addAmounts(sum, line), zero());
      const difference = approval.lines.reduce((sum, line) => addAmounts(sum, line, -1), current);
      entry.approvals.push({ ...approval, differenceCents: difference.compensationCents });
      addAmounts(entry.settlement, difference);
      addAmounts(entry.settlement, approval.settlement, -1);
      if (!entry.day || to > entry.day) entry.day = to;
    }
    for (const entry of state.values()) entry.day = clock.addDays(entry.day, 1);
    return state;
  }

  // Righe di un operatore nel periodo (`items` parte dall'inizio del mese di `from`): giorni approvati com'erano, giorni aperti dal calcolo attuale, più i conguagli.
  function linesOf(provider, { from, to }, items, state, rate) {
    const inside = day => day >= from && day <= to;
    const entry = state.get(provider);
    const approved = entry?.approvals ?? [];
    const lines = calculate(items, provider, rate).filter(({ date }) => inside(date) && !approved.some(item => date >= item.from && date <= item.to)).map(line => ({ ...line, status: 'open' }));
    for (const approval of approved) {
      lines.push(...approval.lines.filter(({ date }) => inside(date)).map(line => ({ ...line, status: 'approved' })));
      if (approval.settlementDay && inside(approval.settlementDay)) lines.push({ ...approval.settlement, date: approval.settlementDay, patientId: null, basis: null, bps: null, status: 'settlement', approved: true });
    }
    if (entry && inside(entry.day) && hasAmounts(entry.settlement)) lines.push({ ...entry.settlement, date: entry.day, patientId: null, basis: null, bps: null, status: 'settlement' });
    return lines;
  }

  function report({ items, names, chosen, name, from, to, full, limited }, detailed) {
    // I giorni del mese che precedono il periodo servono solo all'arrotondamento progressivo.
    const earlier = from > monthStart(from) ? facts(monthStart(from), clock.addDays(from, -1), id => names.has(id) && (!chosen || chosen.has(id))) : [];
    const own = Map.groupBy([...earlier, ...items], item => item.provider);
    const state = approvedState(id => !chosen || chosen.has(id));
    const rate = rateAt();
    const patients = new Map(items.map(item => [item.patientId, item.patient]));
    const readPatient = db.prepare("SELECT last_name || ' ' || first_name AS name FROM patients WHERE id = ?");
    const patientName = id => {
      if (id && !patients.has(id)) patients.set(id, readPatient.get(id)?.name ?? '');
      return patients.get(id) ?? '';
    };
    const rows = [];
    const paid = [];
    const totals = zero();
    for (const provider of names.keys()) {
      if (chosen && !chosen.has(provider)) continue;
      const lines = linesOf(provider, { from, to }, own.get(provider) ?? [], state, rate);
      const groups = new Map();
      for (const line of lines) {
        const key = [line.date, line.status, detailed ? line.patientId : ''].join('|');
        if (!groups.has(key)) groups.set(key, { ...line, ...zero(), compensationCents: null });
        const group = groups.get(key);
        const compensationCents = line.compensationCents === null ? group.compensationCents : (group.compensationCents ?? 0) + line.compensationCents;
        addAmounts(group, line);
        group.compensationCents = compensationCents;
        addAmounts(totals, line);
      }
      const order = ['settlement', 'approved', 'open'];
      rows.push(...[...groups.values()].map(line => ({ line, patient: patientName(line.patientId) }))
        .sort((a, b) => a.line.date.localeCompare(b.line.date) || order.indexOf(a.line.status) - order.indexOf(b.line.status) || a.patient.localeCompare(b.patient, 'it'))
        .map(({ line, patient }) => ({ provider: name(provider), date: line.date, ...(detailed && { patientId: line.patientId, patient }), ...complete({ ...emptySums(), ...pick(line) }),
          basis: basisNames[line.basis] ?? '', percent: line.bps === null ? null : line.bps / 100, compensationCents: line.compensationCents, status: statuses[line.status] })));
      const counted = lines.filter(line => line.compensationCents !== null);
      if (counted.length) {
        const sum = counted.reduce((total, line) => addAmounts(total, line), zero());
        paid.push({ provider: name(provider), baseCents: sum.baseCents, compensationCents: sum.compensationCents });
      }
    }
    return { columns: [text('provider', 'Operatore'), { key: 'date', label: 'Data', kind: 'date' }, ...(detailed ? [text('patient', 'Paziente')] : []),
      cents('billedCents', 'Produzione'), cents('adjustmentCents', 'Rettifiche'), cents('netCents', 'Produzione netta'),
      cents('patientCents', 'Incassi dei pazienti'), cents('insuranceCents', 'Incassi delle compagnie'), cents('collectedCents', 'Incassato'),
      text('basis', 'Base del compenso'), { key: 'percent', label: 'Percentuale', kind: 'percent' }, cents('compensationCents', 'Compenso'), { key: 'status', label: 'Conteggio', kind: 'enum' }],
    ...limited(rows, full), compensation: paid, totals: { ...complete({ ...emptySums(), ...pick(totals) }), percent: null, compensationCents: totals.compensationCents } };
  }

  const providerNames = () => new Map(db.prepare('SELECT id, name FROM agenda_providers ORDER BY name COLLATE NOCASE, id').all().map(({ id, name }) => [id, name]));

  // Proposta di conteggio di un operatore: importi, impronta delle righe ed eventuale motivo per cui non si può approvare.
  function proposal(provider, range, items, state, rate) {
    const lines = linesOf(provider, range, items, state, rate);
    const entry = state.get(provider);
    const overlapping = entry?.approvals.some(item => item.from <= range.to && item.to >= range.from) ?? false;
    // Mese intero, oppure il resto di un mese già approvato in parte con una versione precedente.
    const starts = range.from === monthStart(range.from) || (entry?.approvals.some(item => clock.addDays(item.to, 1) === range.from) ?? false);
    const monthly = starts && isMonthEnd(range.to) && monthStart(range.from) === monthStart(range.to);
    const settlement = lines.find(line => line.status === 'settlement' && !line.approved);
    const calculated = lines.filter(line => line.status === 'open').map(({ status, ...line }) => line);
    // Con giorni già approvati si mostrano gli importi del periodo com'è, senza poterlo approvare di nuovo.
    const total = (overlapping ? lines : [...calculated, ...(settlement ? [settlement] : [])]).reduce((sum, line) => addAmounts(sum, line), zero());
    const block = overlapping ? 'Il periodo comprende giorni già approvati.' : range.to >= clock.today() ? 'Si approvano solo periodi conclusi: la fine deve precedere oggi.'
      : !monthly ? 'Si approva un mese alla volta: scegli il periodo dal primo all’ultimo giorno del mese.'
      : !settlement && !calculated.some(line => line.compensationCents !== null) ? 'Nessun compenso da approvare nel periodo.' : null;
    return { calculated, settlement, block, empty: !lines.length, baseCents: total.baseCents, settlementCents: settlement?.compensationCents ?? 0, compensationCents: total.compensationCents,
      version: createHash('sha256').update(JSON.stringify([provider, range.from, range.to, calculated, settlement ?? null])).digest('hex') };
  }

  const publicApproval = (item, names) => ({ id: item.id, providerId: item.providerId, provider: names.get(item.providerId) ?? '', from: item.from, to: item.to,
    compensationCents: item.compensationCents, settlementCents: item.settlement.compensationCents ?? 0, differenceCents: item.differenceCents ?? 0, approvedAt: item.approvedAt, approvedBy: item.approvedBy,
    cancelledAt: item.cancelledAt, cancelledBy: item.cancelledBy, cancelReason: item.cancelReason });

  /** Proposte per il periodo e conteggi registrati. `own` limita la lettura a un operatore. */
  function get(params, own = null) {
    const { from, to } = readRange(params);
    const keep = id => !own || id === own;
    db.exec('SAVEPOINT read_payroll');
    try {
      const names = providerNames();
      const state = approvedState(keep);
      const items = Map.groupBy(facts(monthStart(from), to, provider => names.has(provider) && keep(provider)), item => item.provider);
      const rate = rateAt();
      const differences = new Map([...state.values()].flatMap(entry => entry.approvals.map(item => [item.id, item.differenceCents])));
      return { from, to,
        proposals: [...names].filter(([id]) => keep(id)).flatMap(([id, name]) => {
          const { calculated, settlement, empty, ...item } = proposal(id, { from, to }, items.get(id) ?? [], state, rate);
          return empty ? [] : [{ providerId: id, provider: name, ...item }];
        }),
        approvals: approvals().filter(item => keep(item.providerId)).reverse().map(item => publicApproval({ ...item, differenceCents: differences.get(item.id) }, names)) };
    } finally {
      db.exec('RELEASE read_payroll');
    }
  }

  function approve({ providerId, from, to, version } = {}, actor) {
    const range = readRange({ from, to });
    return transaction(db, () => {
      const names = providerNames();
      if (!names.has(providerId)) throw new TypeError('Operatore non disponibile.');
      const { calculated, settlement, block, compensationCents, version: current } = proposal(providerId, { from: range.from, to: range.to },
        facts(monthStart(range.from), range.to, provider => provider === providerId), approvedState(id => id === providerId), rateAt());
      if (block) fail(409, block);
      if (version !== current) fail(409, 'Il conteggio è cambiato. Aggiorna, controlla gli importi e riprova.');
      const id = randomUUID();
      db.prepare(`INSERT INTO compensation_approvals (id, provider_id, from_day, to_day, lines, settlement, settlement_day, compensation_cents, approved_at, approved_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, providerId, range.from, range.to, JSON.stringify(calculated),
        JSON.stringify(settlement ? Object.fromEntries(amountKeys.map(key => [key, settlement[key]])) : {}), settlement?.date ?? null, compensationCents, new Date().toISOString(), actor?.name ?? 'Demo locale');
      return publicApproval(approvals().find(item => item.id === id), names);
    });
  }

  function cancel(id, body, actor) {
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
    if (!reason || reason.length > 500 || /[\p{Cc}\p{Bidi_Control}]/u.test(reason)) throw new TypeError('Indica il motivo dell’annullamento.');
    return transaction(db, () => {
      const list = approvals();
      const found = list.find(item => item.id === id);
      if (!found) fail(404, 'Conteggio non trovato.');
      if (found.cancelledAt) fail(409, 'Il conteggio è già annullato.');
      // Un conguaglio già pagato dipende dai periodi che lo precedono: prima si annulla il conteggio che lo contiene.
      if (list.some(item => !item.cancelledAt && item.id !== id && item.providerId === found.providerId && item.settlementDay && item.settlementDay > found.from)) {
        fail(409, 'Un conteggio successivo contiene un conguaglio: annulla prima quello.');
      }
      db.prepare('UPDATE compensation_approvals SET cancelled_at = ?, cancelled_by = ?, cancel_reason = ? WHERE id = ?').run(new Date().toISOString(), actor?.name ?? 'Demo locale', reason, id);
      return publicApproval(approvals().find(item => item.id === id), providerNames());
    });
  }

  return { report, get, approve, cancel };
}
