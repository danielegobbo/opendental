// Report giornalieri e controlli (Daily del desktop).
import { column, groupRows, keepsProvider, plainText, providerFilter, providerName, sumOf } from './list-helpers.mjs';
import { notReversed, tableProvider } from './income.mjs';

const choice = (value, label) => ({ value, label });
const named = ({ id, name }) => ({ value: id, label: name, literal: true });
const patientName = "p.last_name || ' ' || p.first_name";
const providerColumn = column('provider', 'Operatore');
const dateColumn = column('date', 'Data', 'date');
const patientColumn = column('patient', 'Paziente');
// Metodi storici, usati quando mancano le Definizioni.
const methodNames = { cash: 'Contanti', card: 'Carta', transfer: 'Bonifico', check: 'Assegno', other: 'Altro' };

export const dailyLists = [
  {
    id: 'adjustments', label: 'Rettifiche', production: 'own', permissions: ['patients:read'],
    note: 'Rettifiche del periodo, con il segno che hanno sul saldo: quelle a credito sono negative. Uno storno ha una riga propria, con segno opposto, nella sua data. I trasferimenti nel nucleo sono esclusi.',
    filters: ctx => [
      { key: 'kind', label: 'Tipo di rettifica', kind: 'select', options: [{ value: '', label: 'Tutti i tipi' }, { value: 'none', label: 'Senza tipo' },
        ...ctx.definitions('adjustment-type').map(({ id, name }) => ({ value: id, label: name, literal: true }))] },
      providerFilter(ctx),
    ],
    run(ctx, { kind, providers }) {
      const types = new Map(ctx.definitions('adjustment-type').map(({ id, name }) => [id, name]));
      const rows = ctx.facts(keepsProvider(ctx, providers)).filter(item => item.adjustmentCents && (!kind || (kind === 'none' ? !item.adjustmentType : item.adjustmentType === kind)))
        .map(item => ({ date: item.date, patientId: item.patientId, patient: item.patient, kind: types.get(item.adjustmentType) ?? item.adjustmentType ?? '', label: item.label,
          provider: providerName(ctx, item.provider), note: item.note ?? '', amountCents: item.adjustmentCents }));
      return { columns: [column('date', 'Data', 'date'), column('patient', 'Paziente'), column('kind', 'Tipo di rettifica'), column('label', 'Descrizione'), column('provider', 'Operatore'),
        column('note', 'Motivazione'), column('amountCents', 'Importo', 'cents')], rows, totals: sumOf(rows, 'amountCents') };
    },
  },
  {
    id: 'payment-list', label: 'Pagamenti uno per uno', production: 'own', permissions: ['patients:read'],
    note: 'Pagamenti e rimborsi del periodo. Un pagamento imputato ad addebiti di più operatori ha una riga per ciascuno; la parte non imputata è indicata a parte. Uno storno ha una riga propria, con segno opposto, nella sua data.',
    filters: ctx => [
      { key: 'source', label: 'Provenienza', kind: 'select', options: [choice('', 'Pazienti e compagnie'), choice('patient', 'Pazienti'), choice('insurance', 'Compagnie')] },
      { key: 'method', label: 'Metodo di pagamento', kind: 'select', options: [choice('', 'Tutti i metodi'), choice('none', 'Senza metodo'), ...ctx.definitions('payment-method').map(named)] },
      { key: 'group', label: 'Raggruppa per', kind: 'select', options: [choice('', 'Nessun raggruppamento'), choice('method', 'Metodo di pagamento'), choice('patient', 'Paziente'),
        choice('provider', 'Operatore'), choice('insurer', 'Compagnia')] },
      { ...providerFilter(ctx), options: [...providerFilter(ctx).options, choice('unallocated', 'Incassi non imputati')] },
    ],
    run(ctx, { source, method, group, providers }) {
      const methods = new Map(ctx.definitions('payment-method').map(({ id, name }) => [id, name]));
      const insurers = new Map(ctx.has('insurance_claims') ? ctx.query(`SELECT c.payment_entry_id AS id, i.insurer FROM insurance_claims c JOIN patient_insurance i ON i.id = c.coverage_id
        WHERE c.payment_entry_id IS NOT NULL UNION ALL SELECT payment_id, insurer FROM account_reversed_claim_payments`).all().map(row => [row.id, row.insurer]) : []);
      const lines = ctx.facts(keepsProvider(ctx, providers)).filter(item => item.patientCents || item.insuranceCents)
        .filter(item => (!source || (source === 'insurance') === Boolean(item.insuranceCents)) && (!method || (method === 'none' ? !item.method : item.method === method)))
        .map(item => ({ date: item.date, patientId: item.patientId, patient: item.patient, insurer: insurers.get(item.originalId) ?? '', label: item.label,
          method: item.method ? methods.get(item.method) ?? methodNames[item.method] ?? item.method : '', receipt: item.receipt ?? '',
          provider: item.provider === 'unallocated' ? 'Incassi non imputati' : providerName(ctx, item.provider), entry: item.id, amountCents: item.patientCents ?? item.insuranceCents }));
      const amount = column('amountCents', 'Importo', 'cents');
      if (!group) {
        return { columns: [dateColumn, patientColumn, column('insurer', 'Compagnia'), column('label', 'Descrizione'), column('method', 'Metodo di pagamento'), column('receipt', 'Ricevuta'), providerColumn, amount],
          rows: lines.map(({ entry, ...row }) => row), totals: sumOf(lines, 'amountCents') };
      }
      const heading = { method: column('method', 'Metodo di pagamento'), patient: patientColumn, provider: providerColumn, insurer: column('insurer', 'Compagnia') }[group];
      const empty = { method: 'Senza metodo', insurer: 'Pazienti' }[group] ?? '';
      // Un pagamento diviso tra operatori si conta una volta in ogni gruppo.
      const rows = groupRows(lines, row => group === 'patient' ? row.patientId : row[group],
        row => ({ [group]: row[group] || empty, ...(group === 'patient' && { patientId: row.patientId }), entries: new Set(), amountCents: 0 }),
        (sum, row) => { sum.entries.add(row.entry); sum.amountCents += row.amountCents; })
        .map(({ entries, ...row }) => ({ ...row, count: entries.size })).sort((a, b) => b.amountCents - a.amountCents);
      return { bars: true, columns: [heading, column('count', 'Movimenti', 'count'), amount], rows,
        totals: { count: new Set(lines.map(row => row.entry)).size, ...sumOf(rows, 'amountCents') } };
    },
  },
  {
    id: 'procedure-list', label: 'Prestazioni eseguite', production: 'own', permissions: ['patients:read', 'clinical:read'],
    note: 'Prestazioni eseguite in Cartella con la data nel periodo, al prezzo registrato; quelle annullate sono escluse. Una prestazione senza prezzo ha l’importo vuoto.',
    filters: ctx => [
      { key: 'code', label: 'Codice o descrizione prestazione', kind: 'text' },
      { key: 'category', label: 'Categoria', kind: 'select', options: [choice('', 'Tutte le categorie'), choice('none', 'Senza categoria'),
        ...ctx.query("SELECT DISTINCT category AS name FROM account_procedure_prices WHERE category <> '' ORDER BY category COLLATE NOCASE").all().map(({ name }) => named({ id: name, name }))] },
      { key: 'group', label: 'Raggruppa per', kind: 'select', options: [choice('', 'Nessun raggruppamento'), choice('code', 'Codice')] },
      providerFilter(ctx),
    ],
    run(ctx, { code, category, group, providers }) {
      const keep = keepsProvider(ctx, providers);
      const wanted = plainText(code);
      const lines = ctx.query(`SELECT c.date, c.patient_id AS patientId, ${patientName} AS patient, c.code, COALESCE(c.label, price.label, c.code) AS label, COALESCE(price.category, '') AS category,
          COALESCE(c.tooth, '') AS tooth, c.provider_id AS providerId, c.quantity,
          COALESCE(c.quantity * COALESCE(c.unit_cents, done.unit_cents), (SELECT e.amount_cents FROM account_entries e WHERE e.id = c.charge_id)) AS amountCents
        FROM clinical_procedures c JOIN patients p ON p.id = c.patient_id LEFT JOIN account_procedure_prices price ON price.code = c.code
        LEFT JOIN completed_appointment_procedures done ON done.id = c.completed_line_id
        WHERE c.status = 'done' AND c.voided_at IS NULL AND c.date BETWEEN ? AND ? ORDER BY c.date, patient COLLATE NOCASE, c.created_at, c.rowid`).all(ctx.from, ctx.to)
        .filter(row => keep(row.providerId) && (!wanted || plainText(row.code).includes(wanted) || plainText(row.label).includes(wanted))
          && (!category || (category === 'none' ? !row.category : row.category === category)));
      const code_ = [column('code', 'Codice'), column('label', 'Prestazione'), column('category', 'Categoria')];
      const quantity = column('quantity', 'Quantità', 'count');
      if (!group) {
        return { columns: [dateColumn, patientColumn, ...code_, column('tooth', 'Dente'), providerColumn, quantity, column('amountCents', 'Importo', 'cents')],
          rows: lines.map(({ providerId, ...row }) => ({ ...row, provider: providerName(ctx, providerId) })), totals: sumOf(lines, 'quantity', 'amountCents') };
      }
      const rows = groupRows(lines, row => row.code, ({ code, label, category }) => ({ code, label, category, quantity: 0, priced: 0, amountCents: 0 }), (sum, row) => {
        sum.quantity += row.quantity;
        if (row.amountCents !== null) sum.priced += row.quantity;
        sum.amountCents += row.amountCents ?? 0;
      }).map(({ priced, ...row }) => ({ ...row, averageCents: priced ? Math.round(row.amountCents / priced) : null })).sort((a, b) => b.amountCents - a.amountCents || a.code.localeCompare(b.code));
      return { columns: [...code_, quantity, column('averageCents', 'Prezzo medio', 'cents'), column('amountCents', 'Importo', 'cents')], rows,
        totals: { ...sumOf(rows, 'quantity', 'amountCents'), averageCents: null } };
    },
  },
  {
    id: 'incomplete-notes', label: 'Note cliniche da completare', production: 'own', permissions: ['patients:read', 'clinical:read'], open: 'clinical',
    note: 'Prestazioni eseguite nel periodo senza una nota, oppure collegate a una nota clinica non ancora firmata. La nota breve scritta nella prestazione vale come nota.',
    filters: ctx => [
      { key: 'state', label: 'Stato della nota', kind: 'select', options: [choice('', 'Mancanti e da firmare'), choice('missing', 'Nota mancante'), choice('unsigned', 'Nota da firmare')] },
      providerFilter(ctx),
    ],
    run(ctx, { state, providers }) {
      const keep = keepsProvider(ctx, providers);
      const rows = ctx.query(`SELECT c.date, c.patient_id AS patientId, ${patientName} AS patient, c.code, COALESCE(c.label, c.code) AS label, COALESCE(c.tooth, '') AS tooth, c.provider_id AS providerId,
          TRIM(COALESCE(c.note, '')) <> '' AS short, COUNT(link.note_id) AS linked, COUNT(link.note_id) - COUNT(valid.note_id) AS unsigned
        FROM clinical_procedures c JOIN patients p ON p.id = c.patient_id LEFT JOIN clinical_note_procedures link ON link.procedure_id = c.id
        LEFT JOIN clinical_note_validations valid ON valid.note_id = link.note_id
        WHERE c.status = 'done' AND c.voided_at IS NULL AND c.date BETWEEN ? AND ? GROUP BY c.id ORDER BY c.date, patient COLLATE NOCASE, c.rowid`).all(ctx.from, ctx.to)
        .map(row => ({ ...row, state: row.unsigned ? 'unsigned' : row.linked || row.short ? null : 'missing' }))
        .filter(row => row.state && (!state || row.state === state) && keep(row.providerId))
        .map(({ short, linked, unsigned, providerId, state: found, ...row }) => ({ ...row, provider: providerName(ctx, providerId), state: found === 'missing' ? 'Nota mancante' : 'Nota da firmare' }));
      return { columns: [dateColumn, patientColumn, column('code', 'Codice'), column('label', 'Prestazione'), column('tooth', 'Dente'), providerColumn, column('state', 'Stato della nota', 'enum')], rows, totals: {} };
    },
  },
  {
    id: 'overpaid-procedures', label: 'Prestazioni pagate più del dovuto', production: 'own', permissions: ['patients:read', 'account:read'],
    note: 'Addebiti del periodo per cui pagamenti e rettifiche superano l’importo. L’eccedenza è la parte del pagamento di una pratica che non trova più residuo nelle sue prestazioni e resta a credito: è indicata sull’ultima prestazione della pratica.',
    filters: ctx => [providerFilter(ctx)],
    run(ctx, { providers }) {
      const columns = [dateColumn, patientColumn, column('code', 'Codice'), column('label', 'Prestazione'), providerColumn, column('feeCents', 'Addebito', 'cents'), column('patientCents', 'Pagato dal paziente', 'cents'),
        column('insuranceCents', 'Pagato dalla compagnia', 'cents'), column('creditCents', 'Rettifiche a credito', 'cents'), column('overCents', 'Eccedenza', 'cents')];
      if (!ctx.has('insurance_claims')) return { columns, rows: [], totals: sumOf([], 'overCents') };
      const keep = keepsProvider(ctx, providers);
      const rows = [];
      const charge = ctx.query(`SELECT e.id, e.date, e.patient_id AS patientId, ${patientName} AS patient, COALESCE(e.procedure_code, '') AS code, e.label, e.amount_cents AS feeCents, ${tableProvider('e')} AS providerId
        FROM insurance_claim_lines l JOIN account_entries e ON e.id = l.entry_id JOIN patients p ON p.id = e.patient_id
        WHERE l.claim_id = ? AND ${notReversed('e')} ORDER BY l.position DESC LIMIT 1`);
      // Pagamenti di pratiche con una parte rimasta a credito.
      for (const claim of ctx.query(`SELECT c.id, e.amount_cents - COALESCE((SELECT SUM(x.amount_cents) FROM account_allocations x WHERE x.payment_id = e.id), 0) AS overCents
          FROM insurance_claims c JOIN account_entries e ON e.id = c.payment_entry_id WHERE c.status = 'paid' AND ${notReversed('e')}`).all()) {
        if (claim.overCents <= 0) continue;
        const row = charge.get(claim.id);
        if (!row || row.date < ctx.from || row.date > ctx.to || !keep(row.providerId)) continue;
        const { id, providerId, ...shown } = row;
        rows.push({ ...shown, provider: providerName(ctx, providerId), ...received(ctx, id), overCents: claim.overCents });
      }
      rows.sort((a, b) => a.date.localeCompare(b.date) || a.patient.localeCompare(b.patient, 'it'));
      return { columns, rows, totals: sumOf(rows, 'feeCents', 'patientCents', 'insuranceCents', 'creditCents', 'overCents') };
    },
  },
  {
    id: 'patient-portion', label: 'Quota del paziente da incassare', production: 'own', permissions: ['patients:read', 'account:read', 'insurance:read'],
    note: 'Addebiti del periodo con una quota del paziente non ancora pagata: addebito, meno le rettifiche a credito, meno quanto pagato dalla compagnia o atteso dalle pratiche in bozza o inviate.',
    filters: ctx => [{ key: 'minimum', label: 'Importo minimo (EUR)', kind: 'number' }, { key: 'insured', label: 'Solo con una pratica assicurativa', kind: 'check' }, providerFilter(ctx)],
    run(ctx, { minimum, insured, providers }) {
      const keep = keepsProvider(ctx, providers);
      const expected = ctx.has('insurance_claims') ? ctx.query(`SELECT COUNT(*) AS claims, COALESCE(SUM(CASE WHEN c.status IN ('draft', 'sent') THEN l.estimate_cents END), 0) AS cents
        FROM insurance_claim_lines l JOIN insurance_claims c ON c.id = l.claim_id WHERE l.entry_id = ? AND c.status <> 'cancelled'`) : null;
      const rows = [];
      for (const { id, providerId, ...row } of ctx.query(`SELECT e.id, e.date, e.patient_id AS patientId, ${patientName} AS patient, COALESCE(e.procedure_code, '') AS code, e.label, e.amount_cents AS feeCents,
          ${tableProvider('e')} AS providerId FROM account_entries e JOIN patients p ON p.id = e.patient_id
          WHERE e.kind = 'debit' AND e.subtype IS NULL AND e.reverses_id IS NULL AND ${notReversed('e')} AND e.date BETWEEN ? AND ? ORDER BY e.date, patient COLLATE NOCASE, e.rowid`).all(ctx.from, ctx.to)) {
        if (!keep(providerId)) continue;
        const paid = received(ctx, id);
        const pending = expected?.get(id) ?? { claims: 0, cents: 0 };
        if (insured && !pending.claims) continue;
        // La stima non può superare quello che resta da coprire.
        const open = row.feeCents - paid.creditCents - paid.insuranceCents;
        const expectedCents = Math.min(pending.cents, Math.max(0, open));
        const portionCents = open - expectedCents;
        const dueCents = portionCents - paid.patientCents;
        if (dueCents <= 0 || dueCents < (minimum || 0) * 100) continue;
        rows.push({ ...row, provider: providerName(ctx, providerId), ...paid, expectedCents, portionCents, dueCents });
      }
      return { columns: [dateColumn, patientColumn, column('code', 'Codice'), column('label', 'Prestazione'), providerColumn, column('feeCents', 'Addebito', 'cents'), column('creditCents', 'Rettifiche a credito', 'cents'),
        column('insuranceCents', 'Pagato dalla compagnia', 'cents'), column('expectedCents', 'Atteso dalla compagnia', 'cents'), column('portionCents', 'Quota del paziente', 'cents'),
        column('patientCents', 'Pagato dal paziente', 'cents'), column('dueCents', 'Da incassare', 'cents')], rows,
      totals: sumOf(rows, 'feeCents', 'creditCents', 'insuranceCents', 'expectedCents', 'portionCents', 'patientCents', 'dueCents') };
    },
  },
  {
    id: 'unfinalized-payments', label: 'Pagamenti delle compagnie da completare', production: 'all', permissions: ['patients:read', 'insurance:read'], open: 'claim',
    note: 'Pratiche pagate nel periodo senza un pagamento della compagnia registrato, e pagamenti ricevuti nel periodo il cui importo non coincide con le pratiche collegate. Si completano in Assicurazioni › Pagamenti delle compagnie.',
    filters: () => [{ key: 'kind', label: 'Mostra', kind: 'select', options: [choice('', 'Tutti'), choice('claim', 'Pratica senza pagamento della compagnia'), choice('payment', 'Pagamento da quadrare')] }],
    run(ctx, { kind }) {
      const rows = [];
      const present = ctx.has('insurance_claims') && ctx.has('carrier_payments');
      if (present && kind !== 'payment') {
        for (const row of ctx.query(`SELECT e.date, c.id AS claimId, c.patient_id AS patientId, ${patientName} AS patient, i.insurer, c.paid_cents AS amountCents FROM insurance_claims c
            JOIN account_entries e ON e.id = c.payment_entry_id JOIN patients p ON p.id = c.patient_id JOIN patient_insurance i ON i.id = c.coverage_id
            WHERE c.status = 'paid' AND c.carrier_payment_id IS NULL AND ${notReversed('e')} AND e.date BETWEEN ? AND ?`).all(ctx.from, ctx.to)) {
          rows.push({ ...row, kind: 'Pratica senza pagamento della compagnia', attachedCents: 0, reference: '' });
        }
      }
      if (present && kind !== 'claim') {
        for (const row of ctx.query(`SELECT m.received_on AS date, m.carrier_name AS insurer, m.amount_cents AS amountCents, m.reference,
            COALESCE((SELECT SUM(c.paid_cents) FROM insurance_claims c WHERE c.carrier_payment_id = m.id), 0) AS attachedCents FROM carrier_payments m WHERE m.received_on BETWEEN ? AND ?`).all(ctx.from, ctx.to)) {
          if (row.amountCents !== row.attachedCents) rows.push({ ...row, kind: 'Pagamento da quadrare', patient: '' });
        }
      }
      for (const row of rows) row.differenceCents = row.amountCents - row.attachedCents;
      rows.sort((a, b) => a.date.localeCompare(b.date) || a.insurer.localeCompare(b.insurer, 'it') || a.patient.localeCompare(b.patient, 'it'));
      return { columns: [dateColumn, column('insurer', 'Compagnia'), column('kind', 'Da completare', 'enum'), patientColumn, column('reference', 'Riferimento'), column('amountCents', 'Importo', 'cents'),
        column('attachedCents', 'Collegato', 'cents'), column('differenceCents', 'Differenza', 'cents')], rows, totals: sumOf(rows, 'amountCents', 'attachedCents', 'differenceCents') };
    },
  },
];

// Quanto ha ricevuto un addebito: dal paziente, dalla compagnia e con rettifiche a credito. Le imputazioni degli storni non esistono più.
function received(ctx, entryId) {
  const insurance = ctx.has('insurance_claims') ? 'EXISTS (SELECT 1 FROM insurance_claims c WHERE c.payment_entry_id = pay.id)' : '0';
  const sums = { patientCents: 0, insuranceCents: 0, creditCents: 0 };
  // Un credito trasferito da un familiare è un pagamento, non uno sconto.
  for (const row of ctx.query(`SELECT x.amount_cents AS amount, CASE WHEN ${insurance} THEN 'insuranceCents' WHEN pay.subtype = 'adjustment' AND pay.transfer_id IS NULL THEN 'creditCents' ELSE 'patientCents' END AS key
    FROM account_allocations x JOIN account_entries pay ON pay.id = x.payment_id WHERE x.debit_id = ?`).all(entryId)) sums[row.key] += row.amount;
  return sums;
}
