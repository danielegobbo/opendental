import { randomUUID } from 'node:crypto';
import { PatientError } from './registry.mjs';

// Invii del paziente (FrmReferralsPatient): da chi è stato inviato, a chi lo si invia o un invio personalizzato,
// con referente dell'anagrafica Gestione › Referenti, stato, note, ordine e prestazione collegata facoltativa.
export const referralDirections = ['from', 'to', 'custom'];
export const referralStatuses = ['open', 'in-progress', 'closed'];

const isDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !Number.isNaN(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().startsWith(value);

// Testo libero: `message` è l'errore mostrato se è troppo lungo o contiene caratteri di controllo.
function text(value, message, max, { multiline = false } = {}) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') throw new TypeError(message);
  const trimmed = value.trim();
  const invalid = multiline ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u : /\p{Cc}/u;
  if (trimmed.length > max || invalid.test(trimmed)) throw new TypeError(message);
  return trimmed;
}

export function attachReferrals(db, { write, registry }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS referrers (
      id TEXT PRIMARY KEY NOT NULL,
      last_name TEXT NOT NULL CHECK (length(last_name) BETWEEN 1 AND 80),
      first_name TEXT NOT NULL DEFAULT '',
      specialty TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      is_doctor INTEGER NOT NULL DEFAULT 1 CHECK (is_doctor IN (0, 1)),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS patient_referrals (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      referrer_id TEXT NOT NULL REFERENCES referrers(id),
      direction TEXT NOT NULL CHECK (direction IN ('from', 'to', 'custom')),
      referred_on TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('open', 'in-progress', 'closed')),
      note TEXT NOT NULL DEFAULT '',
      position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
      procedure_id TEXT,
      created_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_referrals_patient ON patient_referrals (patient_id, position);
    CREATE INDEX IF NOT EXISTS patient_referrals_referrer ON patient_referrals (referrer_id);
  `);
  const referrerColumns = `id, last_name AS lastName, first_name AS firstName, specialty, phone, email, address, note,
    is_doctor AS isDoctor, active, version`;
  const publicReferrer = row => row && { ...row, isDoctor: Boolean(row.isDoctor), active: Boolean(row.active) };
  const allReferrers = db.prepare(`SELECT ${referrerColumns} FROM referrers ORDER BY active DESC, last_name, first_name, id`);
  const activeReferrers = db.prepare(`SELECT ${referrerColumns} FROM referrers WHERE active = 1 ORDER BY last_name, first_name, id`);
  const referrerById = db.prepare(`SELECT ${referrerColumns} FROM referrers WHERE id = ?`);
  const insertReferrer = db.prepare(`INSERT INTO referrers (id, last_name, first_name, specialty, phone, email, address, note, is_doctor, active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const updateReferrer = db.prepare(`UPDATE referrers SET last_name = ?, first_name = ?, specialty = ?, phone = ?, email = ?, address = ?,
    note = ?, is_doctor = ?, active = ?, version = version + 1 WHERE id = ? AND version = ?`);

  const rows = db.prepare(`
    SELECT r.id, r.referrer_id AS referrerId, r.direction, r.referred_on AS date, r.status, r.note, r.position,
      r.procedure_id AS procedureId, r.created_at AS createdAt, r.version,
      f.last_name AS referrerLastName, f.first_name AS referrerFirstName, f.specialty AS referrerSpecialty,
      f.active AS referrerActive
    FROM patient_referrals r JOIN referrers f ON f.id = r.referrer_id
    WHERE r.patient_id = ? ORDER BY r.position, r.referred_on, r.created_at, r.id`);
  const referralById = db.prepare('SELECT id, version, referrer_id AS referrerId FROM patient_referrals WHERE patient_id = ? AND id = ?');
  const nextPosition = db.prepare('SELECT COALESCE(MAX(position) + 1, 0) AS position FROM patient_referrals WHERE patient_id = ?');
  const insertReferral = db.prepare(`INSERT INTO patient_referrals
    (id, patient_id, referrer_id, direction, referred_on, status, note, position, procedure_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const updateReferral = db.prepare(`UPDATE patient_referrals SET referrer_id = ?, direction = ?, referred_on = ?, status = ?, note = ?,
    position = ?, procedure_id = ?, version = version + 1 WHERE patient_id = ? AND id = ? AND version = ?`);
  const deleteReferral = db.prepare('DELETE FROM patient_referrals WHERE patient_id = ? AND id = ? AND version = ?');
  const hasProcedures = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'clinical_procedures'").get());
  const procedureOf = hasProcedures
    ? db.prepare('SELECT id, code, label, tooth, date FROM clinical_procedures WHERE patient_id = ? AND id = ?') : null;

  function referrerInput(body) {
    if (!body || typeof body !== 'object') throw new TypeError('Dati del referente non validi.');
    const invalid = 'Controlla i dati del referente: testi troppo lunghi o con caratteri non validi.';
    const email = text(body.email, invalid, 160);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) throw new TypeError('Inserisci un indirizzo e-mail valido.');
    if (body.active !== undefined && typeof body.active !== 'boolean') throw new TypeError('Indica se il referente è attivo.');
    if (body.isDoctor !== undefined && typeof body.isDoctor !== 'boolean') throw new TypeError('Indica se il referente è un medico.');
    const lastName = text(body.lastName, invalid, 80);
    if (!lastName) throw new TypeError('Inserisci il cognome o la denominazione del referente.');
    return {
      lastName, firstName: text(body.firstName, invalid, 80),
      specialty: text(body.specialty, invalid, 80), phone: text(body.phone, invalid, 40), email,
      address: text(body.address, invalid, 200), note: text(body.note, invalid, 500, { multiline: true }),
      isDoctor: body.isDoctor ?? true, active: body.active ?? true,
    };
  }

  function listFor(patientId) {
    return rows.all(patientId).map(({ referrerLastName, referrerFirstName, referrerSpecialty, referrerActive, procedureId, ...row }) => {
      const procedure = procedureId && procedureOf?.get(patientId, procedureId);
      return {
        ...row,
        referrer: { id: row.referrerId, name: [referrerLastName, referrerFirstName].filter(Boolean).join(' '),
          specialty: referrerSpecialty, active: Boolean(referrerActive) },
        ...(procedureId && { procedureId }),
        ...(procedure && { procedure: { ...procedure } }),
      };
    });
  }

  function referralInput(patientId, body, current) {
    if (!body || typeof body !== 'object') throw new TypeError('Dati dell’invio non validi.');
    if (!referralDirections.includes(body.direction)) throw new TypeError('Scegli il tipo di invio: inviato da, inviato a o personalizzato.');
    if (!referralStatuses.includes(body.status ?? 'open')) throw new TypeError('Stato dell’invio non valido.');
    if (!isDate(body.date)) throw new TypeError('Inserisci la data dell’invio.');
    const referrer = typeof body.referrerId === 'string' ? referrerById.get(body.referrerId) : null;
    if (!referrer) throw new TypeError('Scegli un referente dall’elenco.');
    // Un referente disattivato resta sulle righe esistenti ma non si sceglie per un invio nuovo o diverso.
    if (!referrer.active && current?.referrerId !== referrer.id) throw new TypeError('Il referente scelto è disattivato.');
    let procedureId = null;
    if (body.procedureId !== undefined && body.procedureId !== null && body.procedureId !== '') {
      if (typeof body.procedureId !== 'string' || !procedureOf?.get(patientId, body.procedureId)) {
        throw new TypeError('La prestazione collegata non appartiene al paziente.');
      }
      procedureId = body.procedureId;
    }
    let position = body.position;
    if (position !== undefined && (!Number.isSafeInteger(position) || position < 0 || position > 9999)) {
      throw new TypeError('Ordine dell’invio non valido.');
    }
    return { referrerId: referrer.id, direction: body.direction, date: body.date, status: body.status ?? 'open',
      note: text(body.note, 'Le note dell’invio accettano al massimo 1000 caratteri.', 1000, { multiline: true }), position, procedureId };
  }

  function requirePatient(patientId) {
    if (!registry.get(patientId)) throw new PatientError(404, 'Paziente non trovato.');
  }

  return {
    referrers: {
      list: ({ includeInactive = false } = {}) => (includeInactive ? allReferrers : activeReferrers).all().map(publicReferrer),
      get: id => publicReferrer(referrerById.get(id)),
      // Esito come nelle altre tabelle: 'created', 'updated', 'stale' o 'missing'.
      save(body) {
        const input = referrerInput(body);
        return write(() => {
          if (body.id === undefined || body.id === null) {
            insertReferrer.run(randomUUID(), input.lastName, input.firstName, input.specialty, input.phone, input.email, input.address,
              input.note, Number(input.isDoctor), Number(input.active));
            return 'created';
          }
          if (typeof body.id !== 'string' || !referrerById.get(body.id)) return 'missing';
          if (!Number.isSafeInteger(body.version)) throw new TypeError('Versione del referente mancante.');
          const changed = updateReferrer.run(input.lastName, input.firstName, input.specialty, input.phone, input.email, input.address,
            input.note, Number(input.isDoctor), Number(input.active), body.id, body.version).changes;
          return changed ? 'updated' : 'stale';
        });
      },
    },
    list: listFor,
    add(patientId, body) {
      return write(() => {
        requirePatient(patientId);
        const input = referralInput(patientId, body);
        const id = randomUUID();
        insertReferral.run(id, patientId, input.referrerId, input.direction, input.date, input.status, input.note,
          input.position ?? nextPosition.get(patientId).position, input.procedureId, new Date().toISOString());
        return id;
      });
    },
    update(patientId, id, body) {
      return write(() => {
        const current = referralById.get(patientId, id);
        if (!current) throw new PatientError(404, 'Invio non trovato.');
        if (body?.version !== current.version) throw new PatientError(409, 'L’invio è cambiato. Aggiorna e riprova.');
        const input = referralInput(patientId, body, current);
        const position = input.position ?? listFor(patientId).find(row => row.id === id).position;
        updateReferral.run(input.referrerId, input.direction, input.date, input.status, input.note, position, input.procedureId,
          patientId, id, current.version);
      });
    },
    remove(patientId, id, version) {
      return write(() => {
        const current = referralById.get(patientId, id);
        if (!current) throw new PatientError(404, 'Invio non trovato.');
        if (version !== current.version || !deleteReferral.run(patientId, id, version).changes) {
          throw new PatientError(409, 'L’invio è cambiato. Aggiorna e riprova.');
        }
      });
    },
    // Dati del foglio di invio: la stampa si compone nel browser.
    slip(patientId, id) {
      const referral = listFor(patientId).find(row => row.id === id);
      if (!referral) throw new PatientError(404, 'Invio non trovato.');
      const referrer = publicReferrer(referrerById.get(referral.referrerId));
      return { referral, referrer };
    },
  };
}
