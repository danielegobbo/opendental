import { randomUUID } from 'node:crypto';

// Scheda ortodontica (C07, «Ortho Chart» del desktop): tabella per paziente con una riga per data di visita e
// colonne configurabili dallo studio (testo, numero, sì/no). Le colonne disattivate conservano i valori registrati.
// Ogni riga ha autore, data di modifica e versione; i valori si validano per tipo di colonna.
export class OrthoChartError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'OrthoChartError';
    this.status = status;
  }
}

const kinds = ['text', 'number', 'boolean'];
const plainText = (value, max) => typeof value === 'string' && value.trim().length <= max && !/[\u0000-\u0009\u000B-\u001F\u007F]/u.test(value);
const isDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;

export function attachOrthoChart(db, write) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ortho_chart_columns (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL CHECK (kind IN ('text', 'number', 'boolean')),
      position INTEGER NOT NULL,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      version INTEGER NOT NULL CHECK (version > 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS ortho_chart_rows (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      visit_date TEXT NOT NULL,
      appointment_id TEXT REFERENCES appointments(id) ON DELETE SET NULL,
      cells TEXT NOT NULL CHECK (json_valid(cells)),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      version INTEGER NOT NULL CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS ortho_chart_rows_patient ON ortho_chart_rows(patient_id, visit_date);
  `);
  const columnAll = db.prepare('SELECT id, name, kind, position, active, version FROM ortho_chart_columns ORDER BY position, name COLLATE NOCASE, id');
  const columnById = db.prepare('SELECT id, name, kind, position, active, version FROM ortho_chart_columns WHERE id = ?');
  const insertColumn = db.prepare(`INSERT INTO ortho_chart_columns (id, name, kind, position, active, version)
    VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM ortho_chart_columns), 1, 1)`);
  const updateColumn = db.prepare('UPDATE ortho_chart_columns SET name = ?, position = ?, active = ?, version = version + 1 WHERE id = ? AND version = ?');
  const rowColumns = `id, patient_id AS patientId, visit_date AS visitDate, appointment_id AS appointmentId, cells, created_by AS createdBy,
    created_at AS createdAt, updated_by AS updatedBy, updated_at AS updatedAt, version`;
  const rowsOf = db.prepare(`SELECT ${rowColumns} FROM ortho_chart_rows WHERE patient_id = ? ORDER BY visit_date DESC, created_at DESC, id`);
  const rowById = db.prepare(`SELECT ${rowColumns} FROM ortho_chart_rows WHERE id = ? AND patient_id = ?`);
  const insertRow = db.prepare(`INSERT INTO ortho_chart_rows (id, patient_id, visit_date, appointment_id, cells, created_by, created_at, updated_by, updated_at, version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`);
  const updateRow = db.prepare(`UPDATE ortho_chart_rows SET visit_date = ?, cells = ?, updated_by = ?, updated_at = ?, version = version + 1
    WHERE id = ? AND patient_id = ? AND version = ?`);
  const visitOf = db.prepare('SELECT patient_id AS patientId FROM appointments WHERE id = ?');

  const publicColumn = row => row && { ...row, active: row.active === 1 };
  const publicRow = row => {
    if (!row) return null;
    const { appointmentId, cells, ...rest } = row;
    return { ...rest, cells: JSON.parse(cells), ...(appointmentId !== null && { appointmentId }) };
  };
  const columns = () => columnAll.all().map(publicColumn);

  function saveColumn(body) {
    const { id, version, name, kind, position, active = true } = body;
    if (typeof name !== 'string' || !name.trim() || !plainText(name, 60)) throw new OrthoChartError(400, 'Inserisci il nome della colonna, fino a 60 caratteri.');
    if (typeof active !== 'boolean') throw new OrthoChartError(400, 'Dati della colonna non validi.');
    return write(() => {
      try {
        if (id === undefined) {
          if (!kinds.includes(kind)) throw new OrthoChartError(400, 'Scegli il tipo della colonna: testo, numero o sì/no.');
          const created = randomUUID();
          insertColumn.run(created, name.trim(), kind);
          return publicColumn(columnById.get(created));
        }
        const current = columnById.get(id);
        if (!current) throw new OrthoChartError(404, 'Colonna non trovata.');
        if (kind !== undefined && kind !== current.kind) throw new OrthoChartError(400, 'Il tipo di una colonna non si cambia: crea una nuova colonna.');
        const nextPosition = position ?? current.position;
        if (!Number.isInteger(nextPosition) || nextPosition < 0 || nextPosition > 10_000) throw new OrthoChartError(400, 'Dati della colonna non validi.');
        if (updateColumn.run(name.trim(), nextPosition, active ? 1 : 0, id, version).changes !== 1) {
          throw new OrthoChartError(409, 'La colonna è cambiata. Ricarica e riprova.');
        }
        return publicColumn(columnById.get(id));
      } catch (error) {
        if (/UNIQUE/.test(error.message)) throw new OrthoChartError(409, 'Esiste già una colonna con questo nome.');
        throw error;
      }
    });
  }

  // Valori per colonna attiva: stringa vuota, null o false tolgono il valore; le colonne disattivate restano com'erano.
  function mergeCells(previous, changes) {
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new OrthoChartError(400, 'Valori della scheda non validi.');
    const byId = new Map(columns().map(column => [column.id, column]));
    const cells = { ...previous };
    for (const [columnId, value] of Object.entries(changes)) {
      const column = byId.get(columnId);
      if (!column) throw new OrthoChartError(400, 'Colonna della scheda ortodontica non trovata.');
      if (!column.active) throw new OrthoChartError(409, 'La colonna «' + column.name + '» non è più attiva.');
      if (value === null || value === '' || value === false) {
        delete cells[columnId];
        continue;
      }
      if (column.kind === 'text' && !(typeof value === 'string' && plainText(value, 500))) {
        throw new OrthoChartError(400, 'La colonna «' + column.name + '» accetta un testo fino a 500 caratteri.');
      }
      if (column.kind === 'number' && !(typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 1e9)) {
        throw new OrthoChartError(400, 'La colonna «' + column.name + '» accetta un numero.');
      }
      if (column.kind === 'boolean' && value !== true) throw new OrthoChartError(400, 'La colonna «' + column.name + '» accetta sì o no.');
      cells[columnId] = typeof value === 'string' ? value.trim() : value;
      if (cells[columnId] === '') delete cells[columnId];
    }
    return cells;
  }

  function chart(patientId) {
    return { columns: columns(), rows: rowsOf.all(patientId).map(publicRow) };
  }

  function addRow(patientId, { visitDate, appointmentId = null, cells = {} }, actor) {
    if (!isDate(visitDate)) throw new OrthoChartError(400, 'Indica una data di visita valida.');
    return write(() => {
      if (appointmentId !== null && visitOf.get(appointmentId)?.patientId !== patientId) {
        throw new OrthoChartError(400, 'La visita collegata non è di questo paziente.');
      }
      const id = randomUUID();
      const now = new Date().toISOString();
      insertRow.run(id, patientId, visitDate, appointmentId, JSON.stringify(mergeCells({}, cells)), actor, now, actor, now);
      return publicRow(rowById.get(id, patientId));
    });
  }

  function updateRowCells(patientId, rowId, { version, visitDate, cells = {} }, actor) {
    return write(() => {
      const current = rowById.get(rowId, patientId);
      if (!current) throw new OrthoChartError(404, 'Riga della scheda ortodontica non trovata.');
      const date = visitDate ?? current.visitDate;
      if (!isDate(date)) throw new OrthoChartError(400, 'Indica una data di visita valida.');
      const next = mergeCells(JSON.parse(current.cells), cells);
      if (updateRow.run(date, JSON.stringify(next), actor, new Date().toISOString(), rowId, patientId, version).changes !== 1) {
        throw new OrthoChartError(409, 'La riga è stata modificata da un altro utente: ricarica la scheda.');
      }
      return publicRow(rowById.get(rowId, patientId));
    });
  }

  return { columns, saveColumn, chart, addRow, updateRow: updateRowCells };
}
