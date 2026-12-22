// Prestazioni non fatturate alla compagnia (Procedures Not Billed to Insurance del desktop): addebiti del periodo di pazienti
// con una copertura primaria valida in quella data e senza una pratica aperta, inviata o pagata.
export const unclaimedRowLimit = 2000;

export function attachUnclaimedProcedures(db, { readRange }) {
  const has = name => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  let query;
  function prepare() {
    const named = ['agenda_providers', 'completed_appointment_procedures', 'clinical_procedures'].every(has);
    const provider = named ? `(SELECT n.name FROM agenda_providers n WHERE n.id = COALESCE(e.provider_id,
      (SELECT a.provider_id FROM completed_appointment_procedures d JOIN appointments a ON a.id = d.appointment_id WHERE d.charge_id = e.id LIMIT 1),
      (SELECT c.provider_id FROM clinical_procedures c WHERE c.charge_id = e.id LIMIT 1)))` : 'NULL';
    return db.prepare(`SELECT e.id, e.patient_id AS patientId, p.last_name || ' ' || p.first_name AS patient, e.date, COALESCE(e.procedure_code, '') AS code, e.label,
        i.insurer, COALESCE(${provider}, '—') AS provider, e.amount_cents AS amountCents
      FROM account_entries e JOIN patients p ON p.id = e.patient_id
      JOIN patient_insurance i ON i.id = (SELECT v.id FROM patient_insurance v WHERE v.patient_id = e.patient_id AND v.ordinal = 1 AND v.valid_from <= e.date
        AND (v.valid_to IS NULL OR v.valid_to >= e.date) ORDER BY v.valid_from DESC, v.created_at DESC, v.rowid DESC LIMIT 1)
      WHERE e.date BETWEEN $from AND $to AND e.kind = 'debit' AND e.subtype IS NULL AND e.reverses_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id)
        AND NOT EXISTS (SELECT 1 FROM insurance_claim_lines l JOIN insurance_claims c ON c.id = l.claim_id
          WHERE l.entry_id = e.id AND (c.status IN ('draft', 'sent', 'paid') OR c.status = 'denied' AND c.resubmitted_as IS NULL))
      ORDER BY e.date, patient COLLATE NOCASE, e.rowid`);
  }

  return function unclaimedProcedures(params) {
    const { from, to } = readRange(params);
    const columns = [{ key: 'date', label: 'Data', kind: 'date' }, { key: 'patient', label: 'Paziente', kind: 'text' }, { key: 'code', label: 'Codice', kind: 'text' },
      { key: 'label', label: 'Prestazione', kind: 'text' }, { key: 'insurer', label: 'Compagnia', kind: 'text' }, { key: 'provider', label: 'Operatore', kind: 'text' },
      { key: 'amountCents', label: 'Importo', kind: 'cents' }];
    const found = has('insurance_claims') && has('account_entries') ? (query ??= prepare()).all({ from, to }) : [];
    return { type: 'unclaimed-procedures', from, to, columns, rows: found.slice(0, unclaimedRowLimit).map(row => ({ ...row })),
      totals: { amountCents: found.reduce((sum, row) => sum + row.amountCents, 0) }, truncated: found.length > unclaimedRowLimit };
  };
}
