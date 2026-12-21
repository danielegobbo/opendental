// Riepilogo del conto per il modulo Contabilità: anzianità del saldo, credito non imputato con il dettaglio
// per movimento e quota attesa dalle pratiche assicurative, come le etichette del modulo Account di Open Dental.
const dayMs = 86_400_000;
const utcDay = date => Date.parse(date + 'T00:00:00Z');
export const agingBuckets = ['days0to30', 'days31to60', 'days61to90', 'days90plus'];

export function attachAccountSummary(db, { today }) {
  const tableExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
  // Stesse regole del report «Anzianità dei crediti»: residuo per addebito, poi credito non imputato dal più vecchio.
  const openDebits = db.prepare(`
    SELECT e.id, e.date, e.amount_cents - COALESCE((SELECT SUM(a.amount_cents) FROM account_allocations a WHERE a.debit_id = e.id), 0) AS open
    FROM account_entries e WHERE e.patient_id = ? AND e.kind = 'debit' AND e.reverses_id IS NULL AND NOT EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id) ORDER BY e.date, e.created_at, e.rowid`);
  // Crediti con una parte non imputata: pagamenti e rettifiche a credito. Un movimento stornato e il suo storno
  // si compensano e restano fuori (lo storno libera le imputazioni del movimento).
  const openCredits = db.prepare(`
    SELECT e.id, e.date, e.label, e.subtype, e.method,
      e.amount_cents - COALESCE((SELECT SUM(a.amount_cents) FROM account_allocations a WHERE a.payment_id = e.id), 0) AS open
    FROM account_entries e WHERE e.patient_id = ? AND e.kind = 'payment' AND e.reverses_id IS NULL AND NOT EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id) ORDER BY e.date, e.created_at, e.rowid`);
  let pendingClaims;

  function insurancePending(patientId) {
    if (!tableExists.get('insurance_claims')) return 0;
    pendingClaims ??= db.prepare(`SELECT COALESCE(SUM(estimate_cents), 0) AS cents FROM insurance_claims
      WHERE patient_id = ? AND status IN ('draft', 'sent')`);
    return pendingClaims.get(patientId).cents;
  }

  // Chiamata dentro la lettura del conto (stesso SAVEPOINT): i valori sono coerenti con i movimenti restituiti.
  return function summary(patientId) {
    const reference = utcDay(today());
    const credits = openCredits.all(patientId).filter(row => row.open > 0).map(row => ({ ...row }));
    const unallocatedCents = credits.reduce((total, row) => total + row.open, 0);
    let credit = unallocatedCents;  // applicato agli addebiti aperti dal più vecchio
    const aging = Object.fromEntries(agingBuckets.map(bucket => [bucket, 0]));
    for (const debit of openDebits.all(patientId)) {
      if (debit.open <= 0) continue;
      const applied = Math.min(credit, debit.open);
      credit -= applied;
      const open = debit.open - applied;
      if (!open) continue;
      const age = Math.floor((reference - utcDay(debit.date)) / dayMs);
      aging[age <= 30 ? 'days0to30' : age <= 60 ? 'days31to60' : age <= 90 ? 'days61to90' : 'days90plus'] += open;
    }
    const insurancePendingCents = insurancePending(patientId);
    return {
      aging,
      unallocatedCents,
      unallocated: credits.map(({ open, subtype, method, ...row }) => ({
        ...row, openCents: open, ...(subtype && { subtype }), ...(method && { method }),
      })),
      insurancePendingCents,
    };
  };
}
