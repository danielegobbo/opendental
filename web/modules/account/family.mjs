import { actorContext } from '../agenda/history.mjs';

// Strumenti del conto legati al nucleo (modulo Account di Open Dental): note finanziarie del nucleo e nota urgente,
// comunicazioni del paziente o del nucleo, conto della super famiglia.
export class FinancialNoteError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const noteLimit = 2000;

export function attachAccountFamily(db, { write }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_financial_notes (
      owner_key TEXT PRIMARY KEY NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      urgent_note TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
      updated_at TEXT NOT NULL,
      updated_by TEXT NOT NULL
    ) STRICT;
  `);
  const tableExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
  const lazy = (table, sql) => {
    let statement;
    return () => tableExists.get(table) ? (statement ??= db.prepare(sql)) : null;
  };
  const householdOf = lazy('patient_household_members', 'SELECT household_id AS id FROM patient_household_members WHERE patient_id = ?');
  const householdMembers = lazy('patient_household_members', `SELECT m.patient_id AS id FROM patient_household_members m
    WHERE m.household_id = (SELECT household_id FROM patient_household_members WHERE patient_id = ?)`);
  const readNote = db.prepare(`SELECT note, urgent_note AS urgentNote, version, updated_at AS updatedAt, updated_by AS updatedBy
    FROM account_financial_notes WHERE owner_key = ?`);
  const insertNote = db.prepare(`INSERT INTO account_financial_notes (owner_key, note, urgent_note, updated_at, updated_by)
    VALUES (?, ?, ?, ?, ?)`);
  const updateNote = db.prepare(`UPDATE account_financial_notes SET note = ?, urgent_note = ?, version = version + 1, updated_at = ?,
    updated_by = ? WHERE owner_key = ? AND version = ?`);

  // La nota appartiene al nucleo (come la nota finanziaria del garante nel desktop); senza nucleo al paziente.
  function ownerOf(patientId) {
    const household = householdOf()?.get(patientId);
    return household ? { key: 'household:' + household.id, scope: 'household' } : { key: 'patient:' + patientId, scope: 'patient' };
  }

  function getNote(patientId) {
    const owner = ownerOf(patientId);
    const row = readNote.get(owner.key);
    return { scope: owner.scope, note: row?.note ?? '', urgentNote: row?.urgentNote ?? '', version: row?.version ?? 0,
      ...(row && { updatedAt: row.updatedAt, updatedBy: row.updatedBy }) };
  }

  function text(value, message) {
    if (typeof value !== 'string' || value.length > noteLimit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
      throw new TypeError(message);
    }
    return value.trim();
  }

  function saveNote(patientId, body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError('Inserisci le note finanziarie.');
    if (!Number.isSafeInteger(body.version) || body.version < 0) throw new TypeError('Versione delle note mancante o non valida.');
    const note = text(body.note ?? '', 'La nota finanziaria ha al massimo 2000 caratteri.');
    const urgentNote = text(body.urgentNote ?? '', 'La nota urgente ha al massimo 2000 caratteri.');
    const actor = actorContext.getStore()?.user?.name ?? 'Demo locale';
    return write(() => {
      const owner = ownerOf(patientId);
      const now = new Date().toISOString();
      const current = readNote.get(owner.key);
      if ((current?.version ?? 0) !== body.version) throw new FinancialNoteError(409, 'Le note finanziarie sono cambiate. Aggiorna il conto e riprova.');
      if (!current) insertNote.run(owner.key, note, urgentNote, now, actor);
      else if (current.note !== note || current.urgentNote !== urgentNote) updateNote.run(note, urgentNote, now, actor, owner.key, current.version);
      return getNote(patientId);
    });
  }

  // Comunicazioni del conto: contatti registrati (Richiami) e messaggi SMS o e-mail; le automatiche sono le campagne
  // simulate e i messaggi dei richiami o della prenotazione online. Con il nucleo si aggiungono quelle dei membri.
  const contactRows = lazy('patient_communications', `SELECT c.id, c.patient_id AS patientId, c.created_at AS at, c.channel,
    c.outcome, c.note AS text, c.outcome = 'simulated' AS automated, 'contact' AS source
    FROM patient_communications c WHERE c.patient_id IN (SELECT value FROM json_each(?))`);
  const messageRows = lazy('patient_messages', `SELECT m.id, m.patient_id AS patientId, m.created_at AS at, m.channel, m.direction,
    CASE WHEN m.subject <> '' THEN m.subject || ' · ' || m.body ELSE m.body END AS text,
    (m.direction = 'out' AND EXISTS (SELECT 1 FROM outbound_messages o WHERE o.id = m.outbound_id AND o.kind IN ('recall', 'booking'))) AS automated,
    'message' AS source FROM patient_messages m WHERE m.patient_id IN (SELECT value FROM json_each(?))`);
  const names = db.prepare('SELECT id, first_name AS firstName, last_name AS lastName FROM patients WHERE id IN (SELECT value FROM json_each(?))');

  function communications(patientId, { household = false, automated = false, limit = 100 } = {}) {
    const ids = household ? (householdMembers()?.all(patientId).map(row => row.id) ?? []) : [];
    if (!ids.includes(patientId)) ids.push(patientId);
    const list = JSON.stringify(ids);
    const people = new Map(names.all(list).map(row => [row.id, row.firstName + ' ' + row.lastName]));
    const rows = [...(contactRows()?.all(list) ?? []), ...(messageRows()?.all(list) ?? [])]
      .filter(row => automated || !row.automated)
      .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
    return {
      total: rows.length,
      items: rows.slice(0, limit).map(({ automated: auto, direction, outcome, ...row }) => ({
        ...row, patientName: people.get(row.patientId) ?? '', automated: Boolean(auto),
        ...(direction && { direction }), ...(outcome && { outcome }),
      })),
    };
  }

  // Conto della super famiglia: per ogni nucleo, membri con saldo e totale; il capofila per primo.
  const superOf = lazy('patient_super_family_households', `SELECT f.id, f.head_household_id AS headHouseholdId
    FROM patient_super_family_households s JOIN patient_super_families f ON f.id = s.super_family_id
    WHERE s.household_id = (SELECT household_id FROM patient_household_members WHERE patient_id = ?)`);
  const superRows = lazy('patient_super_family_households', `SELECT s.household_id AS householdId, s.billing, h.contact_id AS contactId,
    p.id, p.first_name AS firstName, p.last_name AS lastName,
    COALESCE((SELECT SUM(CASE e.kind WHEN 'payment' THEN -e.amount_cents ELSE e.amount_cents END) FROM account_entries e WHERE e.patient_id = p.id), 0) AS balanceCents
    FROM patient_super_family_households s JOIN patient_households h ON h.id = s.household_id
    JOIN patient_household_members m ON m.household_id = s.household_id JOIN patients p ON p.id = m.patient_id
    WHERE s.super_family_id = ? ORDER BY s.household_id = ? DESC, s.household_id, p.id = h.contact_id DESC,
      p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE, p.id`);

  function superFamily(patientId) {
    const group = superOf()?.get(patientId);
    if (!group) return null;
    const households = new Map();
    for (const row of superRows().all(group.id, group.headHouseholdId)) {
      if (!households.has(row.householdId)) {
        households.set(row.householdId, { householdId: row.householdId, isHead: row.householdId === group.headHouseholdId,
          billing: row.billing === 1, members: [], balanceCents: 0 });
      }
      const household = households.get(row.householdId);
      household.members.push({ id: row.id, firstName: row.firstName, lastName: row.lastName, isContact: row.id === row.contactId,
        balanceCents: row.balanceCents });
      household.balanceCents += row.balanceCents;
    }
    const list = [...households.values()];
    return { id: group.id, households: list, balanceCents: list.reduce((total, item) => total + item.balanceCents, 0) };
  }

  // Pazienti dello stesso nucleo o della stessa super famiglia: tra loro si trasferiscono gli incassi.
  function relatedPatients(patientId) {
    const group = superFamily(patientId);
    if (group) return group.households.flatMap(household => household.members.map(member => member.id));
    return householdMembers()?.all(patientId).map(row => row.id) ?? [];
  }

  return { getNote, saveNote, communications, superFamily, relatedPatients };
}
