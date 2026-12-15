import { householdGuarantorReader } from '../patients/households.mjs';
import { studioClock } from '../studio/clock.mjs';

const parts = ['openingCents', 'debitsCents', 'creditsCents'];
const amounts = () => ({ openingCents: 0n, debitsCents: 0n, creditsCents: 0n });
const asStrings = values => Object.fromEntries(Object.entries(values).map(([field, amount]) => [field, String(amount)]));

export function attachHouseholdAccount(db) {
  const rows = db.prepare(`
    SELECT p.id, p.first_name AS firstName, p.last_name AS lastName,
      h.contact_id AS contactId, r.archived_at AS archivedAt,
      e.amount_cents AS amountCents, e.kind, e.date
    FROM patient_household_members AS current
    JOIN patient_households AS h ON h.id = current.household_id
    JOIN patient_household_members AS member ON member.household_id = h.id
    JOIN patients AS p ON p.id = member.patient_id
    LEFT JOIN patient_registration AS r ON r.patient_id = p.id
    LEFT JOIN account_entries AS e ON e.patient_id = p.id AND e.date <= ?
    WHERE current.patient_id = ?
    ORDER BY p.id = h.contact_id DESC, p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE, p.id
  `);
  rows.setReadBigInts(true);
  const clock = studioClock(db);
  const guarantorAt = householdGuarantorReader(db);
  return function householdAccount(patientId, { from, to } = {}) {
    const balances = new Map();
    for (const { id, firstName, lastName, contactId, archivedAt, amountCents, kind, date } of rows.iterate(to ?? '9999-12-31', patientId)) {
      if (!balances.has(id)) balances.set(id, {
        id, firstName, lastName, isContact: id === contactId, archived: archivedAt !== null, totals: amounts(),
      });
      if (amountCents === null) continue;
      const { totals } = balances.get(id);
      if (from && date < from) totals.openingCents += kind === 'payment' ? -amountCents : amountCents;
      else if (kind === 'payment') totals.creditsCents += amountCents;
      else totals.debitsCents += amountCents;
    }
    if (!balances.size) return null;
    let debit = 0n;
    let credit = 0n;
    const period = amounts();
    const members = [...balances.values()].map(({ totals, ...member }) => {
      const balance = totals.openingCents + totals.debitsCents - totals.creditsCents;
      if (balance > 0n) debit += balance;
      else credit -= balance;
      for (const field of parts) period[field] += totals[field];
      return { ...member, balanceCents: String(balance), ...(from && asStrings(totals)) };
    });
    // Destinatario dell'estratto del nucleo: il garante in vigore alla data finale (oggi senza intervallo).
    const { householdId, ...guarantor } = guarantorAt(patientId, to ?? clock.today()) ?? {};
    return { members: members.map(member => ({ ...member, isGuarantor: member.id === guarantor.id })),
      ...(guarantor.id && { guarantor }), debitCents: String(debit), creditCents: String(credit), netCents: String(debit - credit),
      ...(from && { from, to, ...asStrings(period) }) };
  };
}
