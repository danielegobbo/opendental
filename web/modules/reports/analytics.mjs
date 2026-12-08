// Report analitici con forma comune: colonne tipizzate, righe e totali. Nessun nominativo dei pazienti.
const dayMs = 86_400_000;

export const reportTypes = ['production', 'operatories', 'aging', 'recalls', 'patients', 'claims'];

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

function readRange({ from, to }) {
  const first = utcDay(from);
  const last = utcDay(to);
  if (last < first) throw new TypeError('La data finale precede quella iniziale.');
  if (last - first >= 366 * dayMs) throw new TypeError('Seleziona un periodo di massimo 366 giorni.');
  return { from, to, first, last };
}

const shortId = id => id.slice(0, 8);
const percent = (part, whole) => whole ? Math.round(part * 1000 / whole) / 10 : null;

export function attachAnalytics(db) {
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
    WHERE p.date BETWEEN ? AND ? GROUP BY p.code
  `);
  const billedByCode = lazy(`
    SELECT COALESCE(e.procedure_code, '') AS code, MAX(e.label) AS label, COUNT(*) AS entries, SUM(e.amount_cents) AS cents
    FROM account_entries e WHERE e.kind = 'debit' AND e.subtype IS NULL AND e.date BETWEEN ? AND ? GROUP BY COALESCE(e.procedure_code, '')
  `);
  const operatoryRows = lazy(`
    SELECT a.operatory_id AS operatoryId, COALESCE(p.name, '') AS provider,
      SUM(CASE WHEN a.status = 'scheduled' AND a.completed_at IS NULL THEN 1 ELSE 0 END) AS scheduled,
      SUM(CASE WHEN a.completed_at IS NOT NULL THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN a.status = 'broken' THEN 1 ELSE 0 END) AS broken,
      SUM(CASE WHEN a.status = 'scheduled' THEN length(a.pattern) * 5 ELSE 0 END) AS minutes
    FROM appointments a LEFT JOIN agenda_providers p ON p.id = a.provider_id
    WHERE a.start_minute >= ? AND a.start_minute < ?
    GROUP BY a.operatory_id, provider ORDER BY a.operatory_id, provider
  `);
  const debitsUntil = lazy(`
    SELECT e.id, e.patient_id AS patientId, e.date, e.amount_cents - COALESCE((
      SELECT SUM(a.amount_cents) FROM account_allocations a JOIN account_entries pay ON pay.id = a.payment_id
      WHERE a.debit_id = e.id AND pay.date <= ?), 0) AS open
    FROM account_entries e WHERE e.kind = 'debit' AND e.date <= ? ORDER BY e.patient_id, e.date, e.created_at, e.rowid
  `);
  const unallocatedCredit = lazy(`
    SELECT pay.patient_id AS patientId, SUM(pay.amount_cents - COALESCE((
      SELECT SUM(a.amount_cents) FROM account_allocations a WHERE a.payment_id = pay.id), 0)) AS credit
    FROM account_entries pay WHERE pay.kind = 'payment' AND pay.date <= ? GROUP BY pay.patient_id
  `);
  const recallRows = lazy(`
    SELECT status, due_date AS dueDate FROM patient_recalls WHERE due_date BETWEEN ? AND ?
  `);
  const registrations = lazy(`
    SELECT substr(occurred_at, 1, 10) AS day, COUNT(DISTINCT patient_id) AS count
    FROM patient_registration_events WHERE action LIKE 'created%' AND substr(occurred_at, 1, 10) BETWEEN ? AND ?
    GROUP BY day
  `);
  const hasClaims = () => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'insurance_claims'").get();
  let claimRows;

  function production(range) {
    const { from, to } = readRange(range);
    const rows = new Map();
    for (const { code, label, count } of procedureCounts.all(from, to)) {
      rows.set(code, { code, label, procedures: count, charges: 0, billedCents: 0 });
    }
    for (const { code, label, entries, cents } of billedByCode.all(from, to)) {
      const key = code || '—';
      const row = rows.get(key) ?? { code: key, label: code ? label : 'Addebiti manuali', procedures: 0, charges: 0, billedCents: 0 };
      row.charges += entries;
      row.billedCents += cents;
      rows.set(key, row);
    }
    const list = [...rows.values()].sort((a, b) => b.billedCents - a.billedCents || a.code.localeCompare(b.code));
    return {
      type: 'production', from, to,
      columns: [
        { key: 'code', label: 'Codice', kind: 'text' }, { key: 'label', label: 'Prestazione', kind: 'text' },
        { key: 'procedures', label: 'Prestazioni registrate', kind: 'count' }, { key: 'charges', label: 'Addebiti', kind: 'count' },
        { key: 'billedCents', label: 'Addebitato', kind: 'cents' },
      ],
      rows: list,
      totals: {
        procedures: list.reduce((sum, row) => sum + row.procedures, 0),
        charges: list.reduce((sum, row) => sum + row.charges, 0),
        billedCents: list.reduce((sum, row) => sum + row.billedCents, 0),
      },
    };
  }

  function operatories(range) {
    const { from, to, first, last } = readRange(range);
    const rows = operatoryRows.all(first / 60_000, (last + dayMs) / 60_000).map(row => ({
      ...row, provider: row.provider || '—', brokenPercent: percent(row.broken, row.scheduled + row.completed + row.broken),
    }));
    const totals = { scheduled: 0, completed: 0, broken: 0, minutes: 0 };
    for (const row of rows) for (const key of Object.keys(totals)) totals[key] += row[key];
    totals.brokenPercent = percent(totals.broken, totals.scheduled + totals.completed + totals.broken);
    return {
      type: 'operatories', from, to,
      columns: [
        { key: 'operatoryId', label: 'Poltrona', kind: 'text' }, { key: 'provider', label: 'Operatore', kind: 'text' },
        { key: 'scheduled', label: 'In programma', kind: 'count' }, { key: 'completed', label: 'Completati', kind: 'count' },
        { key: 'broken', label: 'Disdetti', kind: 'count' }, { key: 'brokenPercent', label: 'Disdette %', kind: 'percent' },
        { key: 'minutes', label: 'Minuti prenotati', kind: 'count' },
      ],
      rows, totals,
    };
  }

  // Anzianità dei crediti alla data: residui per addebito, poi credito non imputato applicato dal più vecchio.
  function aging({ asOf }) {
    const reference = utcDay(asOf);
    const credits = new Map(unallocatedCredit.all(asOf).map(row => [row.patientId, row.credit]));
    const patients = new Map();
    for (const debit of debitsUntil.all(asOf, asOf)) {
      if (debit.open <= 0) continue;
      if (!patients.has(debit.patientId)) patients.set(debit.patientId, []);
      patients.get(debit.patientId).push(debit);
    }
    const buckets = ['days0to30', 'days31to60', 'days61to90', 'days90plus'];
    const rows = [];
    for (const [patientId, debits] of patients) {
      let credit = Math.max(0, credits.get(patientId) ?? 0);
      const row = { patient: shortId(patientId), days0to30: 0, days31to60: 0, days61to90: 0, days90plus: 0, totalCents: 0 };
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
      if (row.totalCents > 0) rows.push(row);
    }
    rows.sort((a, b) => b.days90plus - a.days90plus || b.totalCents - a.totalCents || a.patient.localeCompare(b.patient));
    const totals = Object.fromEntries([...buckets, 'totalCents'].map(key => [key, rows.reduce((sum, row) => sum + row[key], 0)]));
    return {
      type: 'aging', asOf,
      columns: [
        { key: 'patient', label: 'Paziente (id)', kind: 'text' },
        { key: 'days0to30', label: '0–30 giorni', kind: 'cents' }, { key: 'days31to60', label: '31–60 giorni', kind: 'cents' },
        { key: 'days61to90', label: '61–90 giorni', kind: 'cents' }, { key: 'days90plus', label: 'Oltre 90 giorni', kind: 'cents' },
        { key: 'totalCents', label: 'Totale', kind: 'cents' },
      ],
      rows, totals,
    };
  }

  function recalls(range, today = new Date().toISOString().slice(0, 10)) {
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
    const counts = new Map(registrations.all(from, to).map(row => [row.day, row.count]));
    const rows = [];
    for (let timestamp = first; timestamp <= last; timestamp += dayMs) {
      const day = new Date(timestamp).toISOString().slice(0, 10);
      rows.push({ day, created: counts.get(day) ?? 0 });
    }
    return {
      type: 'patients', from, to,
      columns: [{ key: 'day', label: 'Data UTC', kind: 'text' }, { key: 'created', label: 'Nuove anagrafiche', kind: 'count' }],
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

  return {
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
          default: throw new TypeError('Tipo di report non valido.');
        }
      } finally {
        db.exec('RELEASE read_analytics');
      }
    },
  };
}

// CSV comune: per i fogli di calcolo separatore punto e virgola, virgola decimale e BOM.
export function analyticsCsv(report, { spreadsheet = false, translate = text => text } = {}) {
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
    return value;
  };
  const heading = report.columns.map(column => spreadsheet
    ? translate(column.label) + (column.kind === 'cents' ? ' (EUR)' : '')
    : column.key);
  const lines = [heading.map(quote).join(separator)];
  for (const row of report.rows) lines.push(report.columns.map(column => quote(format(column, row[column.key]))).join(separator));
  const totals = report.columns.map((column, index) => index === 0 ? translate('Totale') : format(column, report.totals[column.key]));
  lines.push(totals.map(quote).join(separator));
  return (spreadsheet ? '﻿' : '') + lines.join('\r\n') + '\r\n';
}
