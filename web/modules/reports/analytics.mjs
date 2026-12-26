// Report analitici con forma comune: colonne tipizzate, righe e totali. Nessun nominativo dei pazienti.
// Giorni e mesi seguono il fuso dello studio; le date inserite come testo (movimenti, prestazioni, scadenze) restano invariate.
import { currencyUnit } from '../agenda/public/currency.mjs';
import { translateValue } from '../agenda/public/i18n.mjs';
import { studioClock } from '../studio/clock.mjs';
import { movements } from './movements.mjs';
const dayMs = 86_400_000;

export const reportTypes = ['production', 'operatories', 'aging', 'recalls', 'patients', 'claims', 'treatment', 'payments'];

function utcDay(date) {
  if (typeof date !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(date)) {
    throw new TypeError('Inserisci date valide tra il 2000 e il 2099.');
  }
  const timestamp = Date.parse(date + 'T00:00:00.000Z');
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) {
    throw new TypeError('Inserisci date valide tra il 2000 e il 2099.');
  }
  return timestamp;
}

export function readRange({ from, to }) {
  const first = utcDay(from);
  const last = utcDay(to);
  if (last < first) throw new TypeError('La data finale precede quella iniziale.');
  if (last - first >= 366 * dayMs) throw new TypeError('Seleziona un periodo di massimo 366 giorni.');
  return { from, to, first, last };
}

const shortId = id => id.slice(0, 8);
const percent = (part, whole) => whole ? Math.round(part * 1000 / whole) / 10 : null;
const searchText = value => String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function attachAnalytics(db) {
  const clock = studioClock(db);
  // Limiti del periodo locale come istanti ISO, per confrontarli con i timestamp registrati in UTC.
  const isoBounds = (from, to) => [
    new Date(clock.dayRange(from).start * 60_000).toISOString(), new Date(clock.dayRange(to).end * 60_000).toISOString(),
  ];
  // Preparate al primo uso: alcune tabelle appartengono a moduli collegati dopo i report.
  const lazy = sql => {
    let statement;
    return {
      all: (...args) => (statement ??= db.prepare(sql)).all(...args),
      get: (...args) => (statement ??= db.prepare(sql)).get(...args),
    };
  };
  const procedureCounts = lazy(`
    SELECT p.code, COALESCE(MAX(p.label), MAX(c.label), p.code) AS label, SUM(p.quantity) AS count
    FROM clinical_procedures p LEFT JOIN account_procedure_prices c ON c.code = p.code
    WHERE p.date BETWEEN ? AND ? AND p.voided_at IS NULL AND p.status = 'done' GROUP BY p.code
  `);
  const completedProcedureCounts = lazy(`
    SELECT done.code, MAX(done.label) AS label, SUM(done.quantity) AS count
    FROM completed_appointment_procedures done JOIN appointments visit ON visit.id = done.appointment_id
    WHERE done.date BETWEEN $from AND $to AND visit.completed_at IS NOT NULL
      AND ($providerId IS NULL OR visit.provider_id = $providerId)
      AND ($withoutProvider = 0 OR visit.provider_id IS NULL)
    GROUP BY done.code
  `);
  // Prestazioni registrate in Cartella con l'operatore: contano per lui anche senza una visita completata.
  const chartProviderCounts = lazy(`
    SELECT p.code, COALESCE(MAX(p.label), MAX(c.label), p.code) AS label, SUM(p.quantity) AS count
    FROM clinical_procedures p LEFT JOIN account_procedure_prices c ON c.code = p.code
    WHERE p.date BETWEEN $from AND $to AND p.voided_at IS NULL AND p.status = 'done' AND p.source = 'chart'
      AND p.provider_id IS NOT NULL AND ($providerId IS NULL OR p.provider_id = $providerId)
    GROUP BY p.code
  `);
  const billedByCode = lazy(`
    SELECT COALESCE(e.procedure_code, '') AS code, MAX(e.label) AS label, SUM(m.sign) AS entries, SUM(e.amount_cents * m.sign) AS cents
    FROM ${movements} m JOIN account_entries e ON e.id = m.originalId WHERE e.kind = 'debit' AND e.subtype IS NULL
    GROUP BY COALESCE(e.procedure_code, '') HAVING SUM(m.sign) <> 0 OR SUM(e.amount_cents * m.sign) <> 0
  `);
  const operatoryRows = lazy(`
    SELECT a.operatory_id AS operatoryId, COALESCE(p.name, '') AS provider,
      SUM(CASE WHEN a.status = 'scheduled' AND a.completed_at IS NULL THEN 1 ELSE 0 END) AS scheduled,
      SUM(CASE WHEN a.completed_at IS NOT NULL THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN a.status = 'broken' THEN 1 ELSE 0 END) AS broken,
      SUM(CASE WHEN a.status = 'broken' AND a.broken_kind = 'missed' THEN 1 ELSE 0 END) AS missed,
      SUM(CASE WHEN a.status = 'scheduled' THEN length(a.pattern) * 5 ELSE 0 END) AS minutes
    FROM appointments a LEFT JOIN agenda_providers p ON p.id = a.provider_id
    WHERE a.start_minute >= $start AND a.start_minute < $end
      AND ($providerId IS NULL OR a.provider_id = $providerId)
      AND ($withoutProvider = 0 OR a.provider_id IS NULL)
    GROUP BY a.operatory_id, a.provider_id ORDER BY a.operatory_id, provider
  `);
  const reportProviders = lazy('SELECT id, name FROM agenda_providers ORDER BY name COLLATE NOCASE, id');
  const reportProvider = lazy('SELECT id FROM agenda_providers WHERE id = ?');
  const debitsUntil = lazy(`
    SELECT e.id, e.patient_id AS patientId, e.date, e.amount_cents - COALESCE((
      SELECT SUM(a.amount_cents) FROM account_allocations a JOIN account_entries pay ON pay.id = a.payment_id
      WHERE a.debit_id = e.id AND pay.date <= ?1 AND pay.reverses_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = pay.id AND r.date <= ?1)), 0) AS open
    FROM account_entries e WHERE e.kind = 'debit' AND e.date <= ?1 AND e.reverses_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id AND r.date <= ?1)
      ORDER BY e.patient_id, e.date, e.created_at, e.rowid
  `);
  // Credito alla data: le imputazioni a addebiti successivi non lo riducono ancora.
  const unallocatedCredit = lazy(`
    SELECT pay.id, pay.patient_id AS patientId, pay.date, pay.method, pay.prepayment, pay.amount_cents - COALESCE((
      SELECT SUM(a.amount_cents) FROM account_allocations a JOIN account_entries d ON d.id = a.debit_id
      WHERE a.payment_id = pay.id AND d.date <= ?1 AND d.reverses_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = d.id AND r.date <= ?1)), 0) AS credit
    FROM account_entries pay WHERE pay.kind = 'payment' AND pay.date <= ?1 AND pay.reverses_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = pay.id AND r.date <= ?1)
    ORDER BY pay.date, pay.created_at, pay.rowid
  `);
  const recallRows = lazy(`
    SELECT status, due_date AS dueDate FROM patient_recalls WHERE due_date BETWEEN ? AND ?
  `);
  const registrations = lazy(`
    SELECT patient_id AS patientId, occurred_at AS occurredAt
    FROM patient_registration_events WHERE action LIKE 'created%' AND occurred_at >= ? AND occurred_at < ?
  `);
  const hasClaims = () => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'insurance_claims'").get();
  let claimRows;

  function selectedProvider(provider, { allowUntracked = false } = {}) {
    if (provider === '' || provider === 'unassigned' || (allowUntracked && provider === 'untracked')) return provider;
    if (typeof provider !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(provider) || !reportProvider.get(provider)) {
      throw new TypeError('Operatore non disponibile.');
    }
    return provider;
  }

  function productionCounts(from, to, provider) {
    if (!provider) return procedureCounts.all(from, to);
    const providerId = provider === 'unassigned' || provider === 'untracked' ? null : provider;
    const visits = completedProcedureCounts.all({ $from: from, $to: to, $providerId: providerId, $withoutProvider: Number(provider === 'unassigned') });
    const chart = provider === 'unassigned' ? [] : chartProviderCounts.all({ $from: from, $to: to, $providerId: providerId });
    const merged = new Map();
    for (const row of [...visits, ...chart]) {
      const current = merged.get(row.code);
      merged.set(row.code, current ? { ...current, count: current.count + row.count } : { ...row });
    }
    const tracked = [...merged.values()].sort((a, b) => a.code.localeCompare(b.code));
    if (provider !== 'untracked') return tracked;
    // Il completamento salva la stessa quantità nei due registri, nella stessa transazione.
    // Il residuo aggregato non identifica le singole prestazioni né attribuisce loro un operatore.
    const assignedCounts = new Map(tracked.map(({ code, count }) => [code, count]));
    return procedureCounts.all(from, to).map(row => ({ ...row, count: row.count - (assignedCounts.get(row.code) ?? 0) }))
      .filter(row => row.count > 0);
  }

  function production(range) {
    const { from, to } = readRange(range);
    const { procedure = '', includeProviders = false } = range;
    const provider = selectedProvider(range.provider ?? '', { allowUntracked: true });
    if (typeof procedure !== 'string' || procedure.length > 100) {
      throw new TypeError('Usa al massimo 100 caratteri per filtrare le prestazioni.');
    }
    const query = searchText(procedure.trim());
    const rows = new Map();
    for (const { code, label, count } of productionCounts(from, to, provider)) {
      rows.set(code, { code, label, procedures: count, ...(!provider && { charges: 0, billedCents: 0 }) });
    }
    if (!provider) {
      for (const { code, label, entries, cents } of billedByCode.all(from, to)) {
        const key = code || '—';
        const row = rows.get(key) ?? { code: key, label: code ? label : 'Addebiti manuali', procedures: 0, charges: 0, billedCents: 0 };
        row.charges += entries;
        row.billedCents += cents;
        rows.set(key, row);
      }
    }
    const list = [...rows.values()].filter(row => !query || searchText(row.code).includes(query) || searchText(row.label).includes(query))
      .sort((a, b) => (provider ? b.procedures - a.procedures : b.billedCents - a.billedCents) || a.code.localeCompare(b.code));
    return {
      type: 'production', from, to,
      columns: [
        { key: 'code', label: 'Codice', kind: 'text' }, { key: 'label', label: 'Prestazione', kind: 'text' },
        { key: 'procedures', label: 'Prestazioni registrate', kind: 'count' },
        ...(!provider ? [
          { key: 'charges', label: 'Addebiti', kind: 'count' }, { key: 'billedCents', label: 'Addebitato', kind: 'cents' },
        ] : []),
      ],
      rows: list,
      totals: {
        procedures: list.reduce((sum, row) => sum + row.procedures, 0),
        ...(!provider && {
          charges: list.reduce((sum, row) => sum + row.charges, 0),
          billedCents: list.reduce((sum, row) => sum + row.billedCents, 0),
        }),
      },
      ...(includeProviders && { providers: reportProviders.all() }),
    };
  }

  function operatories(range) {
    const { from, to } = readRange(range);
    const { includeProviders = false } = range;
    const provider = selectedProvider(range.provider ?? '');
    const withoutProvider = provider === 'unassigned';
    const providerId = provider === '' || withoutProvider ? null : provider;
    const rows = operatoryRows.all({
      $start: clock.dayRange(from).start, $end: clock.dayRange(to).end,
      $providerId: providerId, $withoutProvider: Number(withoutProvider),
    }).map(row => ({
      ...row, provider: row.provider || '—', brokenPercent: percent(row.broken, row.scheduled + row.completed + row.broken),
    }));
    const totals = { scheduled: 0, completed: 0, broken: 0, missed: 0, minutes: 0 };
    for (const row of rows) for (const key of Object.keys(totals)) totals[key] += row[key];
    totals.brokenPercent = percent(totals.broken, totals.scheduled + totals.completed + totals.broken);
    return {
      type: 'operatories', from, to,
      columns: [
        { key: 'operatoryId', label: 'Poltrona', kind: 'text' }, { key: 'provider', label: 'Operatore', kind: 'text' },
        { key: 'scheduled', label: 'In programma', kind: 'count' }, { key: 'completed', label: 'Completati', kind: 'count' },
        { key: 'broken', label: 'Disdetti', kind: 'count' }, { key: 'missed', label: 'Di cui mancati', kind: 'count' },
        { key: 'brokenPercent', label: 'Disdette %', kind: 'percent' },
        { key: 'minutes', label: 'Minuti prenotati', kind: 'count' },
      ],
      rows, totals, ...(includeProviders && { providers: reportProviders.all() }),
    };
  }

  const patientName = lazy("SELECT last_name || ' ' || first_name AS name FROM patients WHERE id = ?");
  // Anzianità dei crediti alla data: residui per addebito, poi credito non imputato applicato dal più vecchio.
  // Con `names` la riga ha il nome e l'identificativo completo, per aprire la scheda; altrimenti solo l'inizio dell'identificativo.
  function aging({ asOf, names = false, includeCredits = false }) {
    const reference = utcDay(asOf);
    const credits = new Map();
    for (const { patientId, credit } of unallocatedCredit.all(asOf)) {
      credits.set(patientId, (credits.get(patientId) ?? 0) + credit);
    }
    const patients = new Map();
    for (const debit of debitsUntil.all(asOf)) {
      if (debit.open <= 0) continue;
      if (!patients.has(debit.patientId)) patients.set(debit.patientId, []);
      patients.get(debit.patientId).push(debit);
    }
    const buckets = ['days0to30', 'days31to60', 'days61to90', 'days90plus'];
    const rows = [];
    if (includeCredits) for (const id of credits.keys()) if (!patients.has(id)) patients.set(id, []);
    for (const [patientId, debits] of patients) {
      let credit = Math.max(0, credits.get(patientId) ?? 0);
      const row = { patient: names ? patientName.get(patientId).name : shortId(patientId), ...(names && { patientId }), days0to30: 0, days31to60: 0, days61to90: 0, days90plus: 0, totalCents: 0 };
      for (const debit of debits) {
        const applied = Math.min(credit, debit.open);
        credit -= applied;
        const open = debit.open - applied;
        if (!open) continue;
        const age = Math.floor((reference - utcDay(debit.date)) / dayMs);
        const bucket = age <= 30 ? buckets[0] : age <= 60 ? buckets[1] : age <= 90 ? buckets[2] : buckets[3];
        row[bucket] += open;
        row.totalCents += open;
      }
      if (includeCredits) row.totalCents -= credit;
      if (row.totalCents !== 0) rows.push(row);
    }
    rows.sort((a, b) => b.days90plus - a.days90plus || b.totalCents - a.totalCents || a.patient.localeCompare(b.patient));
    const totals = Object.fromEntries([...buckets, 'totalCents'].map(key => [key, rows.reduce((sum, row) => sum + row[key], 0)]));
    return {
      type: 'aging', asOf,
      columns: [
        { key: 'patient', label: names ? 'Paziente' : 'Paziente (id)', kind: 'text' },
        { key: 'days0to30', label: '0–30 giorni', kind: 'cents' }, { key: 'days31to60', label: '31–60 giorni', kind: 'cents' },
        { key: 'days61to90', label: '61–90 giorni', kind: 'cents' }, { key: 'days90plus', label: 'Oltre 90 giorni', kind: 'cents' },
        { key: 'totalCents', label: 'Totale', kind: 'cents' },
      ],
      rows, totals,
    };
  }

  function recalls(range, today = clock.today()) {
    const { from, to } = readRange(range);
    const months = new Map();
    for (const { status, dueDate } of recallRows.all(from, to)) {
      const month = dueDate.slice(0, 7);
      if (!months.has(month)) months.set(month, { month, due: 0, pending: 0, overdue: 0, completed: 0, cancelled: 0 });
      const row = months.get(month);
      row.due++;
      if (status === 'pending') row[dueDate < today ? 'overdue' : 'pending']++;
      else row[status]++;
    }
    const rows = [...months.values()].sort((a, b) => a.month.localeCompare(b.month))
      .map(row => ({ ...row, completedPercent: percent(row.completed, row.due - row.cancelled) }));
    const totals = { due: 0, pending: 0, overdue: 0, completed: 0, cancelled: 0 };
    for (const row of rows) for (const key of Object.keys(totals)) totals[key] += row[key];
    totals.completedPercent = percent(totals.completed, totals.due - totals.cancelled);
    return {
      type: 'recalls', from, to,
      columns: [
        { key: 'month', label: 'Mese di scadenza', kind: 'text' }, { key: 'due', label: 'In scadenza', kind: 'count' },
        { key: 'pending', label: 'Da fare', kind: 'count' }, { key: 'overdue', label: 'Scaduti', kind: 'count' },
        { key: 'completed', label: 'Completati', kind: 'count' }, { key: 'cancelled', label: 'Annullati', kind: 'count' },
        { key: 'completedPercent', label: 'Completamento %', kind: 'percent' },
      ],
      rows, totals,
    };
  }

  function patients(range) {
    const { from, to, first, last } = readRange(range);
    const patientsByDay = new Map();
    for (const { patientId, occurredAt } of registrations.all(...isoBounds(from, to))) {
      const day = clock.dateOfTime(Date.parse(occurredAt));
      if (!patientsByDay.has(day)) patientsByDay.set(day, new Set());
      patientsByDay.get(day).add(patientId);
    }
    const rows = [];
    for (let timestamp = first; timestamp <= last; timestamp += dayMs) {
      const day = new Date(timestamp).toISOString().slice(0, 10);
      rows.push({ day, created: patientsByDay.get(day)?.size ?? 0 });
    }
    return {
      type: 'patients', from, to,
      columns: [{ key: 'day', label: 'Data', kind: 'text' }, { key: 'created', label: 'Nuove anagrafiche', kind: 'count' }],
      rows, totals: { created: rows.reduce((sum, row) => sum + row.created, 0) },
    };
  }

  function claims(range) {
    const { from, to } = readRange(range);
    const statuses = ['draft', 'sent', 'paid', 'denied', 'cancelled'];
    const empty = () => ({ count: 0, feeCents: 0, estimateCents: 0, paidCents: 0 });
    const byStatus = new Map(statuses.map(status => [status, empty()]));
    if (hasClaims()) {
      claimRows ??= db.prepare(`
        SELECT status, COUNT(*) AS count, SUM(fee_cents) AS feeCents, SUM(estimate_cents) AS estimateCents,
          COALESCE(SUM(paid_cents), 0) AS paidCents
        FROM insurance_claims WHERE service_date BETWEEN ? AND ? GROUP BY status
      `);
      for (const row of claimRows.all(from, to)) Object.assign(byStatus.get(row.status), {
        count: row.count, feeCents: row.feeCents, estimateCents: row.estimateCents, paidCents: row.paidCents,
      });
    }
    const labels = { draft: 'Bozza', sent: 'Inviata', paid: 'Pagata', denied: 'Respinta', cancelled: 'Annullata' };
    const rows = statuses.map(status => ({ status: labels[status], ...byStatus.get(status) }));
    const totals = empty();
    for (const row of rows) for (const key of Object.keys(totals)) totals[key] += row[key];
    return {
      type: 'claims', from, to,
      columns: [
        { key: 'status', label: 'Stato', kind: 'text' }, { key: 'count', label: 'Pratiche', kind: 'count' },
        { key: 'feeCents', label: 'Totale prestazioni', kind: 'cents' }, { key: 'estimateCents', label: 'Stima assicurazione', kind: 'cents' },
        { key: 'paidCents', label: 'Pagato', kind: 'cents' },
      ],
      rows, totals,
    };
  }

  // Accettazione dei piani di cura per mese di proposta (le alternative contano come piani distinti).
  const treatmentRows = lazy(`
    SELECT plan.created_at AS createdAt, plan.status, plan.declined_at AS declinedAt,
      COALESCE(SUM(line.quantity * line.unit_cents), 0) AS cents
    FROM treatment_plans plan LEFT JOIN treatment_plan_lines line ON line.plan_id = plan.id
    WHERE plan.created_at >= ? AND plan.created_at < ? GROUP BY plan.id`);
  function treatment(range) {
    const { from, to } = readRange(range);
    const months = new Map();
    for (const plan of treatmentRows.all(...isoBounds(from, to))) {
      plan.month = clock.dateOfTime(Date.parse(plan.createdAt)).slice(0, 7);
      if (!months.has(plan.month)) months.set(plan.month, { month: plan.month, proposed: 0, accepted: 0, declined: 0, open: 0, proposedCents: 0, acceptedCents: 0 });
      const row = months.get(plan.month);
      row.proposed++;
      row.proposedCents += plan.cents;
      if (plan.status === 'accepted') { row.accepted++; row.acceptedCents += plan.cents; }
      else if (plan.declinedAt) row.declined++;
      else row.open++;
    }
    const rows = [...months.values()].sort((a, b) => a.month.localeCompare(b.month))
      .map(row => ({ ...row, acceptedPercent: percent(row.accepted, row.accepted + row.declined) }));
    const totals = { proposed: 0, accepted: 0, declined: 0, open: 0, proposedCents: 0, acceptedCents: 0 };
    for (const row of rows) for (const key of Object.keys(totals)) totals[key] += row[key];
    totals.acceptedPercent = percent(totals.accepted, totals.accepted + totals.declined);
    return {
      type: 'treatment', from, to,
      columns: [
        { key: 'month', label: 'Mese della proposta', kind: 'text' }, { key: 'proposed', label: 'Proposti', kind: 'count' },
        { key: 'accepted', label: 'Accettati', kind: 'count' }, { key: 'declined', label: 'Rifiutati', kind: 'count' },
        { key: 'open', label: 'In attesa', kind: 'count' }, { key: 'proposedCents', label: 'Valore proposto', kind: 'cents' },
        { key: 'acceptedCents', label: 'Valore accettato', kind: 'cents' }, { key: 'acceptedPercent', label: 'Accettazione %', kind: 'percent' },
      ],
      rows, totals,
    };
  }

  // Incassi per metodo di pagamento; i rimborsi riducono il netto. Uno storno conta nella propria data, con il metodo
  // del movimento originale; le rettifiche restano escluse.
  const hasDefinitions = () => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'studio_definitions'").get();
  const definitionRows = lazy("SELECT id, name, active FROM studio_definitions WHERE category = 'payment-method' ORDER BY position, name COLLATE NOCASE");
  const paymentRows = lazy(`
    SELECT COALESCE(e.method, 'other') AS method,
      SUM(CASE WHEN e.subtype IS NULL THEN m.sign ELSE 0 END) AS payments,
      SUM(CASE WHEN e.subtype IS NULL THEN e.amount_cents * m.sign ELSE 0 END) AS receivedCents,
      SUM(CASE WHEN e.subtype = 'refund' THEN m.sign ELSE 0 END) AS refunds,
      SUM(CASE WHEN e.subtype = 'refund' THEN e.amount_cents * m.sign ELSE 0 END) AS refundedCents
    FROM ${movements} m JOIN account_entries e ON e.id = m.originalId
    WHERE (e.kind = 'payment' AND e.subtype IS NULL) OR e.subtype = 'refund'
    GROUP BY COALESCE(e.method, 'other')`);
  function payments(range) {
    const { from, to } = readRange(range);
    // Metodi attivi dello studio, più quelli disattivati o sconosciuti che hanno movimenti nel periodo.
    const labels = { cash: 'Contanti', card: 'Carta', transfer: 'Bonifico', check: 'Assegno', other: 'Altro' };
    const configured = hasDefinitions() ? definitionRows.all() : null;
    if (configured) for (const row of configured) labels[row.id] = row.name;
    const found = new Map(paymentRows.all(from, to).map(row => [row.method, row]));
    const shown = configured ? configured.filter(row => row.active === 1).map(row => row.id) : Object.keys(labels);
    for (const method of found.keys()) if (!shown.includes(method)) shown.push(method);
    const rows = shown.map(method => {
      const row = found.get(method) ?? { payments: 0, receivedCents: 0, refunds: 0, refundedCents: 0 };
      return { method: labels[method] ?? method, payments: row.payments, receivedCents: row.receivedCents, refunds: row.refunds,
        refundedCents: row.refundedCents, netCents: row.receivedCents - row.refundedCents };
    });
    const totals = { payments: 0, receivedCents: 0, refunds: 0, refundedCents: 0, netCents: 0 };
    for (const row of rows) for (const key of Object.keys(totals)) totals[key] += row[key];
    return {
      type: 'payments', from, to,
      columns: [
        { key: 'method', label: 'Metodo', kind: 'text' }, { key: 'payments', label: 'Incassi', kind: 'count' },
        { key: 'receivedCents', label: 'Incassato', kind: 'cents' }, { key: 'refunds', label: 'Rimborsi', kind: 'count' },
        { key: 'refundedCents', label: 'Rimborsato', kind: 'cents' }, { key: 'netCents', label: 'Netto', kind: 'cents' },
      ],
      rows, totals,
    };
  }

  return {
    unallocated: asOf => unallocatedCredit.all(asOf),
    run(type, params) {
      db.exec('SAVEPOINT read_analytics');
      try {
        switch (type) {
          case 'production': return production(params);
          case 'operatories': return operatories(params);
          case 'aging': return aging(params);
          case 'recalls': return recalls(params);
          case 'patients': return patients(params);
          case 'claims': return claims(params);
          case 'treatment': return treatment(params);
          case 'payments': return payments(params);
          default: throw new TypeError('Tipo di report non valido.');
        }
      } finally {
        db.exec('RELEASE read_analytics');
      }
    },
  };
}

// CSV comune: per i fogli di calcolo separatore punto e virgola, virgola decimale e BOM.
export function analyticsCsv(report, { spreadsheet = false, translate = text => text, currency = 'EUR' } = {}) {
  const separator = spreadsheet ? ';' : ',';
  const quote = value => {
    const text = String(value ?? '');
    return text.includes(separator) || /["\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
  };
  const euro = cents => {
    const value = BigInt(cents);
    const digits = (value < 0n ? -value : value).toString().padStart(3, '0');
    return (value < 0n ? '-' : '') + digits.slice(0, -2) + ',' + digits.slice(-2);
  };
  const format = (column, value) => {
    if (value === null || value === undefined) return '';
    if (column.kind === 'cents') return spreadsheet ? euro(value) : value;
    if (column.kind === 'percent') return spreadsheet ? String(value).replace('.', ',') : value;
    if (column.kind === 'enum') return text(translate(String(value)));
    // Nel foglio di calcolo i testi sono quelli mostrati a schermo; il CSV per le integrazioni conserva i valori registrati.
    if (spreadsheet && column.kind === 'text') return text(translateValue(value, translate));
    // Un testo che inizia come una formula resta testo nel foglio di calcolo.
    return /^[=+\-@\t\r]/.test(String(value)) ? "'" + value : value;
  };
  const heading = report.columns.map(column => spreadsheet
    ? translate(column.label) + (column.kind === 'cents' ? ` (${currencyUnit(currency)})` : '')
    : column.key);
  const text = value => /^[=+\-@\t\r]/.test(String(value)) ? "'" + value : value;
  const lines = [heading.map(quote).join(separator)];
  for (const row of report.rows) lines.push(report.columns.map(column => quote(format(column, row[column.key]))).join(separator));
  // Un file con una parte delle righe (Costruttore) porta il totale di quelle righe, quello complessivo e quante sono.
  if (report.type === 'builder' && report.truncated) {
    const numeric = column => ['cents', 'count'].includes(column.kind);
    const exported = Object.fromEntries(report.columns.filter(numeric).map(({ key }) => [key, report.rows.reduce((sum, row) => sum + (Number(row[key]) || 0), 0)]));
    const labelAt = report.columns.findIndex(column => !numeric(column));
    const addTotals = (label, totals) => {
      if (labelAt < 0) lines.push(quote(text(translate(label))));
      lines.push(report.columns.map((column, index) => quote(index === labelAt ? text(translate(label)) : numeric(column) ? format(column, totals[column.key]) : '')).join(separator));
    };
    addTotals('Totale delle righe esportate', exported);
    addTotals('Totale complessivo', report.totals);
    lines.push(quote(translate(report.grouped ? 'Gruppi esportati' : 'Righe esportate')) + separator + report.rows.length + (report.grouped ? '' : separator + quote(translate('su')) + separator + report.matched));
    return (spreadsheet ? '\uFEFF' : '') + lines.join('\r\n') + '\r\n';
  }
  const totals = report.columns.map((column, index) => index === 0 && !['cents', 'count', 'percent'].includes(column.kind) ? text(translate('Totale')) : format(column, report.totals[column.key]));
  lines.push(totals.map(quote).join(separator));
  return (spreadsheet ? '﻿' : '') + lines.join('\r\n') + '\r\n';
}
