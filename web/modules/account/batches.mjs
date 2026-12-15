import { randomUUID } from 'node:crypto';
import { statementRecipientReader } from '../patients/households.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const pageSize = 25;

export function attachStatementBatches(db, { write, requireDate, statement, AccountEntryError }) {
  const recipientOf = statementRecipientReader(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_statement_batches (
      id TEXT PRIMARY KEY NOT NULL,
      date_from TEXT NOT NULL,
      date_to TEXT NOT NULL,
      created_at TEXT NOT NULL,
      actor TEXT NOT NULL,
      patient_count INTEGER NOT NULL,
      statements TEXT NOT NULL CHECK (json_valid(statements))
    ) STRICT
  `);

  const patientColumns = 'id, first_name AS firstName, last_name AS lastName';
  const patient = db.prepare(`SELECT ${patientColumns} FROM patients
    WHERE id = ? AND EXISTS (SELECT 1 FROM account_entries WHERE patient_id = patients.id AND date <= ?)`);
  const candidates = db.prepare(`SELECT ${patientColumns} FROM patients
    WHERE EXISTS (SELECT 1 FROM account_entries WHERE patient_id = patients.id AND date <= ?)
      AND (instr(patient_fold(first_name || ' ' || last_name), ?) > 0 OR instr(patient_fold(last_name || ' ' || first_name), ?) > 0)
    ORDER BY patient_fold(last_name), patient_fold(first_name), id LIMIT ? OFFSET ?`);
  const columns = 'id, date_from AS "from", date_to AS "to", created_at AS createdAt, actor, patient_count AS patientCount';
  const recent = db.prepare(`SELECT ${columns} FROM account_statement_batches ORDER BY rowid DESC LIMIT 20`);
  const find = db.prepare(`SELECT ${columns}, statements FROM account_statement_batches WHERE id = ?`);
  const insert = db.prepare(`INSERT INTO account_statement_batches (id, date_from, date_to, created_at, actor, patient_count, statements)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);

  function get(id) {
    const row = find.get(id);
    if (!row) throw new AccountEntryError(404, 'Lotto di estratti conto non trovato.');
    return { ...row, statements: JSON.parse(row.statements) };
  }

  function preview({ to, query = '', offset = 0 }) {
    requireDate(to);
    if (typeof query !== 'string' || query.length > 120 || !Number.isSafeInteger(offset) || offset < 0) {
      throw new TypeError('Ricerca degli estratti conto non valida.');
    }
    const term = query.trim().normalize('NFC').toUpperCase();
    const rows = candidates.all(to, term, term, pageSize + 1, offset);
    return { patients: rows.slice(0, pageSize), nextOffset: rows.length > pageSize ? offset + pageSize : null };
  }

  function create(body, actor) {
    const { from, to, patientIds } = body ?? {};
    requireDate(from);
    requireDate(to);
    if (to < from) throw new TypeError('La data finale precede quella iniziale.');
    if (!Array.isArray(patientIds) || !patientIds.length || patientIds.length > 50
      || new Set(patientIds).size !== patientIds.length || patientIds.some(id => typeof id !== 'string' || !uuid.test(id))) {
      throw new TypeError('Seleziona da 1 a 50 pazienti diversi per il lotto.');
    }
    return write(() => {
      const statements = patientIds.map(id => {
        const selected = patient.get(id, to);
        if (!selected) throw new AccountEntryError(409, 'Un paziente selezionato non ha movimenti fino alla data finale.');
        // Destinatario: il garante del nucleo in vigore alla data finale, altrimenti il paziente.
        const recipient = recipientOf(id, to);
        return { patient: selected, ...(recipient && { recipient }), statement: statement(id, { from, to, exact: true }) };
      });
      const id = randomUUID();
      insert.run(id, from, to, new Date().toISOString(), actor?.name ?? 'Demo locale', statements.length, JSON.stringify(statements));
      return get(id);
    });
  }

  return { preview, list: () => recent.all(), get, create };
}
