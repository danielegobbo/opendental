export class AllocationError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function attachAllocations(db, write) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_allocations (
      payment_id TEXT NOT NULL REFERENCES account_entries(id),
      debit_id TEXT NOT NULL REFERENCES account_entries(id),
      amount_cents INTEGER NOT NULL CHECK (amount_cents BETWEEN 1 AND 9007199254740991),
      PRIMARY KEY (payment_id, debit_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS account_allocations_debit ON account_allocations(debit_id);
  `);
  const entry = db.prepare(`SELECT kind, amount_cents AS amount FROM account_entries WHERE patient_id = ? AND id = ?`);
  const current = db.prepare('SELECT amount_cents AS amount FROM account_allocations WHERE payment_id = ? AND debit_id = ?');
  const paid = db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS total FROM account_allocations WHERE payment_id = ?');
  const received = db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS total FROM account_allocations WHERE debit_id = ?');
  const put = db.prepare(`INSERT INTO account_allocations (payment_id, debit_id, amount_cents) VALUES (?, ?, ?)
    ON CONFLICT(payment_id, debit_id) DO UPDATE SET amount_cents = excluded.amount_cents`);
  const remove = db.prepare('DELETE FROM account_allocations WHERE payment_id = ? AND debit_id = ?');
  const list = db.prepare(`
    SELECT a.payment_id AS paymentId, a.debit_id AS debitId, a.amount_cents AS amountCents
    FROM account_allocations a JOIN account_entries e ON e.id = a.payment_id
    WHERE e.patient_id = ? ORDER BY a.payment_id, a.debit_id
  `);

  function apply(patientId, { paymentId, debitId, amountCents, expectedCents }) {
    if (![amountCents, expectedCents].every(value => Number.isSafeInteger(value) && value >= 0)
      || typeof paymentId !== 'string' || typeof debitId !== 'string') {
      throw new AllocationError(400, 'Indica un pagamento, un addebito e un importo validi.');
    }
    return write(() => {
      const payment = entry.get(patientId, paymentId);
      const debit = entry.get(patientId, debitId);
      if (payment?.kind !== 'payment' || debit?.kind !== 'debit') {
        throw new AllocationError(404, 'Pagamento o addebito non trovato nel conto del paziente.');
      }
      const previous = current.get(paymentId, debitId)?.amount ?? 0;
      if (previous === amountCents) return;
      if (previous !== expectedCents) throw new AllocationError(409, 'L’imputazione è cambiata. Aggiorna il conto e riprova.');
      if (amountCents > payment.amount - (paid.get(paymentId).total - previous)
        || amountCents > debit.amount - (received.get(debitId).total - previous)) {
        throw new AllocationError(409, 'L’importo supera il credito disponibile o il residuo dell’addebito.');
      }
      if (amountCents === 0) remove.run(paymentId, debitId);
      else put.run(paymentId, debitId, amountCents);
    });
  }

  return { apply, list: patientId => list.all(patientId) };
}
