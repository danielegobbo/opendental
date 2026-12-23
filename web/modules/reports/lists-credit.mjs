// Crediti, assicurazioni e piani (Monthly del desktop).
import { claimWorkUsers, openClaimWork } from '../insurance/claim-work.mjs';
import { column, groupRows, keepsProvider, providerFilter, providerName, sumOf } from './list-helpers.mjs';
import { notReversed } from './income.mjs';
import { claimAgeBucket, claimDays } from './outstanding-claims.mjs';

const dayMs = 86_400_000;
const cents = (key, label) => column(key, label, 'cents');
const count = (key, label) => column(key, label, 'count');
const date = (key, label) => column(key, label, 'date');
const enumeration = (key, label) => column(key, label, 'enum');
const patient = column('patient', 'Paziente');
const carrier = column('insurer', 'Compagnia');
const bucketColumns = [cents('days0to30', '0–30 giorni'), cents('days31to60', '31–60 giorni'),
  cents('days61to90', '61–90 giorni'), cents('days90plus', 'Oltre 90 giorni')];
const bucketKeys = bucketColumns.map(({ key }) => key);
const emptyBuckets = () => sumOf([], ...bucketKeys);
const choice = (value, label, literal = false) => ({ value, label, ...(literal && { literal }) });
const select = (key, label, options) => ({ key, label, kind: 'select', options });
const check = (key, label) => ({ key, label, kind: 'check' });
const labels = { draft: 'Bozza', sent: 'Inviata', denied: 'Respinta' };
const planLabels = { active: 'Attivo', closed: 'Chiuso' };
const definitionOptions = (ctx, category) => ctx.definitions(category).map(({ id, name }) => choice(id, name, true));
const nameMap = options => new Map(options.map(({ value, label }) => [value, label]));
const total = cents('totalCents', 'Totale');
const presenter = column('presenter', 'Presentatore');
const presenterFilter = ctx => ({ ...providerFilter(ctx), label: 'Presentatori (nessuna spunta: tutti)' });

function openClaims(ctx) {
  const users = new Map(claimWorkUsers(ctx.db).map(({ id, name }) => [id, name]));
  const statuses = nameMap(definitionOptions(ctx, 'claim-work-status'));
  return ctx.query(`SELECT c.id AS claimId, c.patient_id AS patientId, p.last_name || ' ' || p.first_name AS patient,
      i.insurer, c.status, COALESCE(c.sent_at, c.created_at) AS startAt, w.assignee_id AS assigneeId, w.status_id AS workStatusId,
      (SELECT f.created_at FROM insurance_claim_followups f WHERE f.claim_id = c.id ORDER BY f.created_at DESC, f.rowid DESC LIMIT 1) AS lastAt
    FROM insurance_claims c JOIN patients p ON p.id = c.patient_id JOIN patient_insurance i ON i.id = c.coverage_id
    LEFT JOIN insurance_claim_work w ON w.claim_id = c.id WHERE ${openClaimWork}
    ORDER BY startAt, c.id`).all().map(row => ({ ...row, ageDays: claimDays(ctx.clock, ctx.today, row.startAt),
    lastFollowup: row.lastAt ? ctx.clock.dateOfTime(Date.parse(row.lastAt)) : null, statusLabel: labels[row.status],
    assignee: users.get(row.assigneeId) ?? '', workStatus: statuses.get(row.workStatusId) ?? row.workStatusId ?? '' }));
}

function breakdown(ctx) {
  const signed = "CASE e.kind WHEN 'debit' THEN e.amount_cents ELSE -e.amount_cents END";
  const openingCents = ctx.query(`SELECT COALESCE(SUM(${signed}), 0) AS balance FROM account_entries e WHERE e.date < ?`).get(ctx.from).balance;
  const days = new Map(ctx.query(`WITH ledger AS (
    SELECT e.date, ${signed} AS amount, CASE
      WHEN e.transfer_id IS NOT NULL THEN 'transfer'
      WHEN e.reverses_id IS NOT NULL OR NOT ${notReversed('e')} THEN 'reversal'
      WHEN e.subtype = 'adjustment' THEN 'adjustment'
      WHEN e.subtype = 'refund' THEN 'refund'
      WHEN e.kind = 'payment' THEN 'income'
      ELSE 'production' END AS category
    FROM account_entries e WHERE e.date BETWEEN ? AND ?
  )
  SELECT date, SUM(CASE WHEN category = 'production' THEN amount ELSE 0 END) AS productionCents,
    SUM(CASE WHEN category = 'adjustment' THEN amount ELSE 0 END) AS adjustmentCents,
    SUM(CASE WHEN category = 'income' THEN -amount ELSE 0 END) AS incomeCents,
    SUM(CASE WHEN category = 'refund' THEN amount ELSE 0 END) AS refundCents,
    SUM(CASE WHEN category = 'reversal' THEN amount ELSE 0 END) AS reversalCents,
    SUM(CASE WHEN category = 'transfer' THEN amount ELSE 0 END) AS transferCents, SUM(amount) AS changeCents
  FROM ledger GROUP BY date`).all(ctx.from, ctx.to).map(row => [row.date, row]));
  const fields = ['productionCents', 'adjustmentCents', 'incomeCents', 'refundCents', 'reversalCents', 'transferCents', 'changeCents'];
  const rows = [];
  let balanceCents = openingCents;
  for (let time = ctx.first; time <= ctx.last; time += dayMs) {
    const date = new Date(time).toISOString().slice(0, 10);
    const day = days.get(date) ?? sumOf([], ...fields);
    const startCents = balanceCents;
    balanceCents += day.changeCents;
    rows.push({ date, ...day, openingCents: startCents, balanceCents });
  }
  return { rows, columns: [date('date', 'Data'), cents('openingCents', 'Saldo iniziale'), cents('productionCents', 'Produzione'),
    cents('adjustmentCents', 'Rettifiche'), cents('incomeCents', 'Incassi'), cents('refundCents', 'Rimborsi'),
    cents('reversalCents', 'Effetto degli storni'), cents('transferCents', 'Saldo dei trasferimenti'),
    cents('changeCents', 'Variazione'), cents('balanceCents', 'Saldo progressivo')],
  totals: { ...sumOf(rows, ...fields), openingCents, balanceCents } };
}

// L’Agenda registra anche una copia in Cartella: le righe della visita si leggono dal registro dei completamenti.
const executions = `SELECT d.plan_id AS planId, d.position, d.date, d.code, d.label, d.quantity, d.quantity * d.unit_cents AS amountCents
    FROM completed_appointment_procedures d JOIN appointments a ON a.id = d.appointment_id
    WHERE a.completed_at IS NOT NULL AND (d.charge_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM account_entries r WHERE r.reverses_id = d.charge_id))
  UNION ALL
  SELECT c.plan_id, c.plan_position, c.date, c.code, COALESCE(c.label, c.code), c.quantity, c.quantity * COALESCE(c.unit_cents, l.unit_cents)
    FROM clinical_procedures c JOIN treatment_plan_lines l ON l.plan_id = c.plan_id AND l.position = c.plan_position
    WHERE c.source = 'chart' AND c.status = 'done' AND c.voided_at IS NULL
      AND (c.charge_id IS NULL OR NOT EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = c.charge_id))`;
const treatmentReads = ['treatment:read', 'clinical:read', 'agenda:read', 'account:read'];

export const creditLists = [
  {
    id: 'insurance-aging', label: 'Anzianità dei crediti verso le compagnie', period: 'none', production: 'all', permissions: ['insurance:read'],
    run(ctx) {
      const claims = ctx.query(`SELECT i.insurer, LOWER(i.insurer) AS carrierKey, COALESCE(c.sent_at, c.created_at) AS startAt, c.estimate_cents AS estimateCents
        FROM insurance_claims c JOIN patient_insurance i ON i.id = c.coverage_id JOIN patients p ON p.id = c.patient_id
        WHERE c.status = 'sent' ORDER BY i.insurer COLLATE NOCASE, c.id`).all();
      const rows = groupRows(claims, row => row.carrierKey, row => ({ insurer: row.insurer, claims: 0, estimateCents: 0, ...emptyBuckets() }),
        (group, row) => {
          group.claims++;
          group.estimateCents += row.estimateCents;
          group[claimAgeBucket(claimDays(ctx.clock, ctx.today, row.startAt))] += row.estimateCents;
        });
      return { rows, columns: [carrier, count('claims', 'Pratiche'), ...bucketColumns, cents('estimateCents', 'Importo atteso')],
        totals: sumOf(rows, 'claims', ...bucketKeys, 'estimateCents') };
    },
  },
  {
    id: 'patient-aging', label: 'Anzianità dei crediti per nominativo', period: 'asOf', production: 'own', permissions: ['patients:read', 'account:read'],
    filters: ctx => [
      select('billingType', 'Tipo di fatturazione', [choice('', 'Tutti i tipi'), choice('none', 'Senza tipo'), ...definitionOptions(ctx, 'billing-type')]),
      { ...providerFilter(ctx), label: 'Operatori primari (nessuna spunta: tutti)' },
      select('minAge', 'Fascia minima', [choice('', 'Tutte'), ...bucketColumns.slice(1).map(({ key, label }) => choice(key, label))]),
      check('creditsOnly', 'Solo saldi a credito'), check('excludeArchived', 'Escludi archiviati'), check('requireAddress', 'Escludi senza indirizzo'),
    ],
    run(ctx, { billingType, providers, minAge, creditsOnly, excludeArchived, requireAddress }) {
      const { rows: aging } = ctx.analytics.run('aging', { asOf: ctx.asOf, names: true, includeCredits: true });
      const read = ctx.query(`SELECT billing_type_id AS billingType, primary_provider_id AS providerId, archived_at AS archivedAt,
        TRIM(address) AS address FROM patient_registration WHERE patient_id = ?`);
      const keep = keepsProvider(ctx, providers);
      const types = nameMap(definitionOptions(ctx, 'billing-type'));
      const selectedBuckets = minAge ? bucketKeys.slice(bucketKeys.indexOf(minAge)) : [];
      const rows = aging.flatMap(row => {
        const info = read.get(row.patientId) ?? {};
        if (!keep(info.providerId) || billingType && (billingType === 'none' ? info.billingType : info.billingType !== billingType)
          || creditsOnly && row.totalCents >= 0 || excludeArchived && info.archivedAt || requireAddress && !info.address
          || minAge && !selectedBuckets.some(key => row[key] > 0)) return [];
        return [{ ...row, provider: providerName(ctx, info.providerId), billingType: types.get(info.billingType) ?? '' }];
      });
      return { rows, columns: [patient, column('provider', 'Operatore primario'), column('billingType', 'Tipo di fatturazione'), ...bucketColumns, total],
        totals: sumOf(rows, ...bucketKeys, 'totalCents') };
    },
  },
  {
    id: 'claim-work', label: 'Lavorazione delle pratiche', period: 'none', open: 'claim', permissions: ['patients:read', 'insurance:read'],
    filters: ctx => [
      select('status', 'Stato', [choice('', 'Tutti gli stati'), ...Object.entries(labels).map(([id, label]) => choice(id, label))]),
      select('workStatus', 'Stato di lavorazione', [choice('', 'Tutti gli stati'), choice('none', 'Senza stato di lavorazione'),
        ...definitionOptions(ctx, 'claim-work-status')]),
      select('assignee', 'Assegnatario', [choice('', 'Tutti gli assegnatari'), choice('none', 'Senza assegnatario'),
        ...claimWorkUsers(ctx.db).map(({ id, name }) => choice(id, name, true))]),
      select('insurer', 'Compagnia', [choice('', 'Tutte le compagnie'), ...ctx.query(`SELECT DISTINCT i.insurer
        FROM insurance_claims c JOIN patient_insurance i ON i.id = c.coverage_id WHERE ${openClaimWork} ORDER BY i.insurer COLLATE NOCASE`)
        .all().map(({ insurer }) => choice(insurer, insurer, true))]),
    ],
    run(ctx, { status, workStatus, assignee, insurer }) {
      const matches = (value, id) => !value || (value === 'none' ? id === null : value === id);
      const rows = openClaims(ctx).filter(row => (!status || row.status === status) && (!insurer || row.insurer === insurer)
        && matches(assignee, row.assigneeId) && matches(workStatus, row.workStatusId));
      return { rows, columns: [patient, carrier, enumeration('statusLabel', 'Stato'), count('ageDays', 'Giorni'), date('lastFollowup', 'Ultimo sollecito'),
        column('workStatus', 'Stato di lavorazione'), column('assignee', 'Assegnatario')], totals: {} };
    },
  },
  {
    id: 'payment-plans', label: 'Piani di rateizzazione', period: 'none', production: 'all',
    permissions: ['patients:read', 'insurance:read', ...treatmentReads],
    filters: () => [select('status', 'Stato', [choice('', 'Tutti gli stati'), ...Object.entries(planLabels).map(([id, label]) => choice(id, label))]),
      check('overdueOnly', 'Solo con rate scadute')],
    run(ctx, { status, overdueOnly }) {
      const rows = (ctx.paymentPlans?.listAll(ctx.today) ?? []).filter(plan => (!status || plan.status === status) && (!overdueOnly || plan.overdue))
        .map(plan => ({ patientId: plan.patientId, patient: plan.patientName, status: planLabels[plan.status], totalCents: plan.dueCents,
          interestCents: plan.interestCents, paidCents: plan.paidCents, remainingCents: plan.remainingCents,
          overdueCents: plan.schedule.reduce((sum, item) => sum + (item.status === 'overdue' ? item.amountCents - item.paidCents : 0), 0),
          nextDue: plan.status === 'active' ? plan.schedule.find(item => ['due', 'partial'].includes(item.status))?.dueDate ?? null : null }));
      return { rows, columns: [patient, enumeration('status', 'Stato'), total, cents('interestCents', 'Interessi'), cents('paidCents', 'Pagato'),
        cents('overdueCents', 'Scaduto'), cents('remainingCents', 'Residuo'), date('nextDue', 'Prossima scadenza')],
      totals: sumOf(rows, 'totalCents', 'interestCents', 'paidCents', 'overdueCents', 'remainingCents') };
    },
  },
  {
    id: 'receivables-breakdown', label: 'Composizione dei crediti', production: 'all', permissions: ['account:read'],
    note: 'L’effetto degli storni raccorda i movimenti originali e gli storni alle rispettive date contabili.',
    run: breakdown,
  },
  {
    id: 'unearned-income', label: 'Credito non imputato', period: 'asOf', production: 'all', permissions: ['patients:read', 'account:read'],
    filters: () => [select('group', 'Raggruppa per', [choice('', 'Paziente'), choice('entry', 'Movimento')])],
    run(ctx, { group }) {
      const person = ctx.query("SELECT last_name || ' ' || first_name AS name FROM patients WHERE id = ?");
      const methods = nameMap(definitionOptions(ctx, 'payment-method'));
      const moves = ctx.analytics.unallocated(ctx.asOf).filter(row => row.credit > 0).map(row => ({ ...row,
        patient: person.get(row.patientId).name, method: methods.get(row.method) ?? row.method ?? '',
        prepayment: Boolean(row.prepayment), prepaymentCents: row.prepayment ? row.credit : 0 }));
      const rows = group === 'entry' ? moves : groupRows(moves, row => row.patientId,
        row => ({ patientId: row.patientId, patient: row.patient, method: row.method, prepayment: row.prepayment, credit: 0, prepaymentCents: 0 }),
        (result, row) => {
          result.credit += row.credit;
          result.prepaymentCents += row.prepaymentCents;
          if (result.method !== row.method) result.method = 'Misti';
          if (result.prepayment !== row.prepayment) result.prepayment = null;
        }).sort((a, b) => a.patient.localeCompare(b.patient, 'it'));
      return { rows: rows.map(row => ({ ...row, prepaymentLabel: row.prepayment === null ? 'Misti' : row.prepayment ? 'Sì' : 'No' })),
        columns: [patient, ...(group === 'entry' ? [date('date', 'Data')] : []), enumeration('method', 'Metodo'),
          enumeration('prepaymentLabel', 'Acconto'), cents('prepaymentCents', 'Importo degli acconti'), cents('credit', 'Credito non imputato')],
      totals: sumOf(rows, 'credit', 'prepaymentCents') };
    },
  },
  {
    id: 'insurance-overpaid', label: 'Pagamenti della compagnia oltre il dovuto', open: 'claim', permissions: ['patients:read', 'insurance:read', 'account:read'],
    run(ctx) {
      const credit = new Map(ctx.analytics.unallocated(ctx.today).map(row => [row.id, row.credit]));
      const bounds = [ctx.from, ctx.to].map((day, index) => new Date(ctx.clock.dayRange(day)[index ? 'end' : 'start'] * 60_000).toISOString());
      const rows = ctx.query(`SELECT c.id AS claimId, c.patient_id AS patientId, p.last_name || ' ' || p.first_name AS patient,
        i.insurer, c.closed_at AS closedAt, c.paid_cents AS paidCents, c.fee_cents AS feeCents, c.payment_entry_id AS entryId
        FROM insurance_claims c JOIN patients p ON p.id = c.patient_id JOIN patient_insurance i ON i.id = c.coverage_id
        LEFT JOIN account_entries e ON e.id = c.payment_entry_id
        WHERE c.status = 'paid' AND c.closed_at >= ? AND c.closed_at < ?
          AND (e.id IS NULL OR (e.reverses_id IS NULL AND ${notReversed('e')}))
        ORDER BY c.closed_at, c.id`).all(...bounds).map(row => ({ ...row, date: ctx.clock.dateOfTime(Date.parse(row.closedAt)),
        excessCents: Math.max(0, row.paidCents - row.feeCents), credit: credit.get(row.entryId) ?? 0 }))
        .filter(row => row.excessCents > 0 || row.credit > 0);
      return { rows, columns: [patient, carrier, date('date', 'Data di chiusura'), cents('feeCents', 'Totale prestazioni'),
        cents('paidCents', 'Pagato'), cents('excessCents', 'Eccedenza'), cents('credit', 'Credito non imputato')],
      totals: sumOf(rows, 'feeCents', 'paidCents', 'excessCents', 'credit') };
    },
  },
  {
    id: 'presented-treatment', label: 'Produzione dai piani presentati', open: 'treatment', production: 'own', permissions: ['patients:read', ...treatmentReads],
    filters: ctx => [presenterFilter(ctx), check('group', 'Raggruppa per presentatore')],
    run(ctx, { providers, group }) {
      const keep = keepsProvider(ctx, providers);
      const lines = ctx.query(`WITH executed AS (${executions})
        SELECT d.date, d.code, d.label, d.quantity, d.amountCents, plan.title, plan.presented_on AS presentedOn, plan.presenter_id AS presenterId,
          p.id AS patientId, p.last_name || ' ' || p.first_name AS patient
        FROM executed d JOIN treatment_plans plan ON plan.id = d.planId JOIN patients p ON p.id = plan.patient_id
        WHERE d.date BETWEEN ? AND ? AND plan.presented_on <= d.date ORDER BY d.date, plan.id, d.position`).all(ctx.from, ctx.to)
        .filter(row => keep(row.presenterId)).map(row => ({ ...row, presenter: providerName(ctx, row.presenterId) }))
        .sort((a, b) => a.presenter.localeCompare(b.presenter, 'it'));
      const rows = group ? groupRows(lines, row => row.presenterId, row => ({ presenter: row.presenter, quantity: 0, amountCents: 0 }),
        (result, row) => { result.quantity += row.quantity; result.amountCents += row.amountCents; }) : lines;
      return { rows, columns: [presenter, ...(!group ? [patient, column('title', 'Piano di cura'), date('presentedOn', 'Presentato il'),
        date('date', 'Data di esecuzione'), column('code', 'Codice'), column('label', 'Prestazione')] : []),
        count('quantity', 'Quantità'), cents('amountCents', 'Produzione')], totals: sumOf(rows, 'quantity', 'amountCents') };
    },
  },
  {
    id: 'treatment-presentation', label: 'Statistiche di presentazione', production: 'own', permissions: treatmentReads,
    note: 'La quota prenotata conta una volta il valore di ogni piano collegato a una visita in programma o completata.',
    filters: ctx => [presenterFilter(ctx)],
    run(ctx, { providers }) {
      const keep = keepsProvider(ctx, providers);
      const plans = ctx.query(`WITH executed AS (${executions}), positions AS (
          SELECT planId, position, MAX(amountCents) AS amountCents FROM executed WHERE date <= :to GROUP BY planId, position
        )
        SELECT p.presenter_id AS presenterId, p.status, p.declined_at AS declinedAt,
          COALESCE((SELECT SUM(l.quantity * l.unit_cents) FROM treatment_plan_lines l WHERE l.plan_id = p.id), 0) AS amountCents,
          EXISTS (SELECT 1 FROM appointment_treatment_plans link JOIN appointments a ON a.id = link.appointment_id
            WHERE link.plan_id = p.id AND (a.completed_at IS NOT NULL OR a.status = 'scheduled')) AS booked,
          COALESCE((SELECT SUM(d.amountCents) FROM positions d WHERE d.planId = p.id), 0) AS doneCents
        FROM treatment_plans p WHERE p.presented_on BETWEEN :from AND :to ORDER BY p.presented_on, p.id`).all({ from: ctx.from, to: ctx.to })
        .filter(row => keep(row.presenterId));
      const keys = ['presented', 'accepted', 'declined', 'amountCents', 'bookedCents', 'doneCents'];
      const withShares = row => ({ ...row, bookedPercent: row.amountCents ? Math.round(row.bookedCents * 1000 / row.amountCents) / 10 : null,
        donePercent: row.amountCents ? Math.round(row.doneCents * 1000 / row.amountCents) / 10 : null });
      const rows = groupRows(plans, row => row.presenterId, row => ({ presenter: providerName(ctx, row.presenterId), ...sumOf([], ...keys) }),
        (group, row) => {
          group.presented++;
          if (row.status === 'accepted') group.accepted++;
          if (row.declinedAt) group.declined++;
          group.amountCents += row.amountCents;
          if (row.booked) group.bookedCents += row.amountCents;
          group.doneCents += row.doneCents;
        }).map(withShares).sort((a, b) => a.presenter.localeCompare(b.presenter, 'it'));
      return { rows, columns: [presenter, count('presented', 'Presentati'), count('accepted', 'Accettati'), count('declined', 'Rifiutati'),
        cents('amountCents', 'Valore dei piani'), cents('bookedCents', 'Valore prenotato'), column('bookedPercent', 'Quota prenotata %', 'percent'),
        cents('doneCents', 'Valore eseguito'), column('donePercent', 'Quota eseguita %', 'percent')], totals: withShares(sumOf(rows, ...keys)) };
    },
  },
];
