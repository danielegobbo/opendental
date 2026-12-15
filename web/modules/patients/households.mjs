import { randomUUID } from 'node:crypto';
import { studioClock } from '../studio/clock.mjs';
import { PatientError } from './registry.mjs';

const isDate = value => typeof value === 'string' && /^20\d\d-\d\d-\d\d$/.test(value)
  && new Date(Date.parse(value + 'T00:00:00Z') || 0).toISOString().slice(0, 10) === value;
const addDays = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
const personFields = `p.id, p.first_name AS firstName, p.last_name AS lastName,
  COALESCE(r.address, '') AS address, COALESCE(r.postal_code, '') AS postalCode, COALESCE(r.city, '') AS city,
  COALESCE(r.country, '') AS country FROM patients p LEFT JOIN patient_registration r ON r.patient_id = p.id WHERE p.id = ?`;

// Garante del nucleo alla data: l'ultima assegnazione valida con decorrenza non successiva, altrimenti il referente.
// Lettura condivisa con gli estratti conto (anche a lotti): le istruzioni si preparano al primo uso.
export function householdGuarantorReader(db, { historical = false } = {}) {
  const clock = studioClock(db);
  let query;
  const ready = db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'patient_household_guarantors'");
  return (patientId, date) => {
    // Archivi senza nuclei familiari (moduli usati da soli): nessun garante.
    if (!query && !ready.get()) return null;
    query ??= {
      home: db.prepare(`SELECT h.id, h.contact_id AS contactId FROM patient_household_members m
        JOIN patient_households h ON h.id = m.household_id WHERE m.patient_id = ?`),
      explicit: db.prepare(`SELECT patient_id AS patientId, valid_from AS validFrom FROM patient_household_guarantors
        WHERE household_id = ? AND superseded_at IS NULL AND valid_from <= ? ORDER BY valid_from DESC, created_at DESC LIMIT 1`),
      person: db.prepare('SELECT ' + personFields),
      ...(historical && {
        contact: db.prepare('SELECT contact_id AS contactId FROM patient_households WHERE id = ?'),
        membership: db.prepare(`SELECT household_id AS id, action FROM patient_household_history
          WHERE patient_id = ? AND occurred_at < ? AND action IN ('created', 'joined', 'left', 'moved-in', 'moved-out')
          ORDER BY occurred_at DESC, rowid DESC LIMIT 1`),
        nextMembership: db.prepare(`SELECT household_id AS id, action FROM patient_household_history
          WHERE patient_id = ? AND occurred_at >= ? AND action IN ('created', 'joined', 'left', 'moved-in', 'moved-out')
          ORDER BY occurred_at, rowid LIMIT 1`),
        pastContact: db.prepare(`SELECT patient_id AS id FROM patient_household_history
          WHERE household_id = ? AND occurred_at < ? AND action IN ('created', 'contact')
          ORDER BY occurred_at DESC, rowid DESC LIMIT 1`),
        nextContact: db.prepare(`SELECT patient_id AS id, action, detail FROM patient_household_history
          WHERE household_id = ? AND occurred_at >= ? AND action IN ('contact', 'dissolved')
          ORDER BY occurred_at, rowid LIMIT 1`),
      }),
    };
    let home = query.home.get(patientId);
    if (historical && date < clock.today()) {
      const end = new Date(clock.dayRange(date).end * 60_000).toISOString();
      const last = query.membership.get(patientId, end);
      const left = event => event.action === 'left' || event.action === 'moved-out';
      // I nuclei già presenti quando è stato introdotto lo storico hanno come primo evento anche un'uscita.
      const next = last ? null : query.nextMembership.get(patientId, end);
      const id = last ? (left(last) ? null : last.id) : next ? (left(next) ? next.id : null) : home?.id;
      if (!id) return null;
      const previous = query.pastContact.get(id, end);
      const following = previous ? null : query.nextContact.get(id, end);
      const contactId = previous?.id ?? (following?.action === 'contact' ? following.detail : following?.id)
        ?? query.contact.get(id)?.contactId;
      home = { id, contactId };
    }
    if (!home) return null;
    const explicit = query.explicit.get(home.id, date);
    const recipient = explicit?.patientId ?? home.contactId;
    const person = recipient ? query.person.get(recipient) : null;
    return person ? { ...person, householdId: home.id, explicit: Boolean(explicit), validFrom: explicit?.validFrom ?? null } : null;
  };
}

/** Destinatario dell'estratto conto: il garante del nucleo alla data finale, altrimenti il paziente stesso. */
export function statementRecipientReader(db) {
  const guarantor = householdGuarantorReader(db, { historical: true });
  let person;
  return (patientId, date) => {
    const found = guarantor(patientId, date);
    if (found) {
      const { householdId, ...recipient } = found;
      return { ...recipient, role: found.id === patientId ? 'self' : 'guarantor' };
    }
    if (!person && !db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'patient_registration'").get()) return null;
    person ??= db.prepare('SELECT ' + personFields);
    const self = person.get(patientId);
    return self ? { ...self, role: 'self', explicit: false, validFrom: null } : null;
  };
}

export function attachPatientHouseholds(db, { write, registry }) {
  const clock = studioClock(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS patient_households (
      id TEXT PRIMARY KEY NOT NULL,
      contact_id TEXT NOT NULL REFERENCES patients(id),
      version INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    CREATE TABLE IF NOT EXISTS patient_household_members (
      patient_id TEXT PRIMARY KEY NOT NULL REFERENCES patients(id),
      household_id TEXT NOT NULL REFERENCES patient_households(id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_household_member_group ON patient_household_members(household_id);
    -- Garante (responsabile dei pagamenti) distinto dal referente, con decorrenza; le assegnazioni sostituite restano nello storico.
    -- Il nucleo non è una chiave esterna: lo storico resta anche quando il nucleo si scioglie.
    CREATE TABLE IF NOT EXISTS patient_household_guarantors (
      id TEXT PRIMARY KEY NOT NULL,
      household_id TEXT NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      valid_from TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      actor TEXT NOT NULL,
      created_at TEXT NOT NULL,
      superseded_at TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_household_guarantors_household ON patient_household_guarantors(household_id, valid_from);
    CREATE TABLE IF NOT EXISTS patient_household_history (
      id TEXT PRIMARY KEY NOT NULL,
      household_id TEXT NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      action TEXT NOT NULL CHECK (action IN ('created', 'joined', 'left', 'moved-in', 'moved-out', 'contact', 'guarantor', 'dissolved')),
      detail TEXT NOT NULL DEFAULT '',
      actor TEXT NOT NULL,
      occurred_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_household_history_household ON patient_household_history(household_id, occurred_at);
    CREATE INDEX IF NOT EXISTS patient_household_history_patient ON patient_household_history(patient_id, occurred_at);
  `);
  const membership = db.prepare(`SELECT h.id, h.contact_id AS contactId, h.version FROM patient_households h
    JOIN patient_household_members m ON m.household_id = h.id WHERE m.patient_id = ?`);
  const members = db.prepare(`SELECT p.id, p.first_name AS firstName, p.last_name AS lastName,
    p.birth_date AS birthDate, r.archived_at AS archivedAt
    FROM patient_household_members m JOIN patients p ON p.id = m.patient_id
    LEFT JOIN patient_registration r ON r.patient_id = p.id WHERE m.household_id = ?
    ORDER BY p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE, p.id`);
  const create = db.prepare('INSERT INTO patient_households (id, contact_id) VALUES (?, ?)');
  const join = db.prepare('INSERT INTO patient_household_members (patient_id, household_id) VALUES (?, ?)');
  const leave = db.prepare('DELETE FROM patient_household_members WHERE patient_id = ?');
  const dissolve = db.prepare('DELETE FROM patient_households WHERE id = ?');
  const touch = db.prepare('UPDATE patient_households SET version = version + 1 WHERE id = ?');
  const setContact = db.prepare('UPDATE patient_households SET contact_id = ?, version = version + 1 WHERE id = ?');
  const guarantorRows = db.prepare(`SELECT g.id, g.patient_id AS patientId, p.first_name AS firstName, p.last_name AS lastName,
    g.valid_from AS validFrom, g.note, g.actor, g.created_at AS createdAt, g.superseded_at AS supersededAt
    FROM patient_household_guarantors g JOIN patients p ON p.id = g.patient_id WHERE g.household_id = ?
    ORDER BY g.valid_from DESC, g.created_at DESC`);
  const assign = db.prepare(`INSERT INTO patient_household_guarantors (id, household_id, patient_id, valid_from, note, actor, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  // Una nuova decorrenza sostituisce le assegnazioni dalla stessa data in poi; quelle precedenti restano valide fino ad allora.
  const supersedeFrom = db.prepare(`UPDATE patient_household_guarantors SET superseded_at = ?
    WHERE household_id = ? AND superseded_at IS NULL AND valid_from >= ?`);
  const historyRows = db.prepare(`SELECT h.id, h.patient_id AS patientId, p.first_name AS firstName, p.last_name AS lastName,
    h.action, h.detail, h.actor, h.occurred_at AS occurredAt FROM patient_household_history h JOIN patients p ON p.id = h.patient_id
    WHERE h.household_id = ? ORDER BY h.occurred_at DESC, h.rowid DESC LIMIT 50`);
  const historyInsert = db.prepare(`INSERT INTO patient_household_history (id, household_id, patient_id, action, detail, actor, occurred_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const guarantorAt = householdGuarantorReader(db);
  const actorName = actor => actor?.name ?? 'Demo locale';
  const history = (householdId, patientId, action, detail, actor) =>
    historyInsert.run(randomUUID(), householdId, patientId, action, detail, actorName(actor), new Date().toISOString());

  // Stato delle assegnazioni: in vigore oggi, con decorrenza futura, concluse oppure sostituite prima di decorrere.
  function guarantorList(householdId, today) {
    const rows = guarantorRows.all(householdId);
    const current = rows.find(row => !row.supersededAt && row.validFrom <= today);
    return rows.map(row => ({ ...row, status: row.supersededAt ? 'superseded' : row.validFrom > today ? 'scheduled'
      : row === current ? 'current' : 'past' }));
  }

  function get(patientId) {
    const household = membership.get(patientId);
    if (!household) return null;
    const today = clock.today();
    const current = guarantorAt(patientId, today);
    const guarantors = guarantorList(household.id, today);
    const scheduled = guarantors.filter(row => row.status === 'scheduled').at(-1);
    return {
      ...household, members: members.all(household.id),
      guarantor: current && { id: current.id, firstName: current.firstName, lastName: current.lastName,
        explicit: current.explicit, validFrom: current.validFrom },
      ...(scheduled && { scheduledGuarantor: { id: scheduled.patientId, firstName: scheduled.firstName, lastName: scheduled.lastName,
        validFrom: scheduled.validFrom } }),
      guarantors, history: historyRows.all(household.id),
    };
  }

  function requireActive(id) {
    const patient = registry.get(id);
    if (!patient || patient.archivedAt) throw new PatientError(400, 'Seleziona un paziente attivo.');
  }
  // Garante esplicito attuale o con decorrenza futura: va sostituito prima di uscire dal nucleo o di archiviare la scheda.
  const isGuarantor = (patientId, householdId) => guarantorList(householdId, clock.today())
    .some(row => row.patientId === patientId && ['current', 'scheduled'].includes(row.status));

  function readValidFrom(value) {
    const today = clock.today();
    const date = value === undefined || value === null || value === '' ? today : value;
    if (!isDate(date)) throw new PatientError(400, 'Indica una data di decorrenza valida per il garante.');
    if (date > addDays(today, 366)) throw new PatientError(400, 'La decorrenza del garante può essere al massimo tra un anno.');
    return date;
  }
  function readNote(value = '') {
    if (typeof value !== 'string' || value.length > 200 || /\p{Cc}/u.test(value)) {
      throw new PatientError(400, 'La nota del garante può avere al massimo 200 caratteri.');
    }
    return value.trim();
  }

  // Esce dal nucleo di partenza: l'ultimo membro lo scioglie e chiude le assegnazioni del garante.
  function leaveHousehold(household, memberId, actor, action, detail = '') {
    leave.run(memberId);
    history(household.id, memberId, action, detail, actor);
    if (household.members.length === 1) {
      supersedeFrom.run(new Date().toISOString(), household.id, clock.today());
      dissolve.run(household.id);
      history(household.id, memberId, 'dissolved', '', actor);
    } else touch.run(household.id);
  }
  function requireCanLeave(household, memberId) {
    if (household.members.length === 1) return;
    if (household.contactId === memberId) throw new PatientError(409, 'Assegna un altro referente prima di rimuovere questa persona.');
    if (isGuarantor(memberId, household.id)) {
      throw new PatientError(409, 'Assegna un altro garante prima di rimuovere o spostare questa persona.');
    }
  }

  return {
    get,
    guarantorAt,
    // Chiamato nell'unione delle schede, all'interno della transazione che trasferisce la partecipazione.
    recordMergeWithin(sourceId, targetId, source, target, actor) {
      history(source.householdId, sourceId, 'left', '', actor);
      if (!target) history(source.householdId, targetId, 'joined', '', actor);
      if (source.contactId === sourceId) history(source.householdId, targetId, 'contact', sourceId, actor);
    },
    // Garante esplicito attuale o futuro: la scheda non si archivia finché non è sostituito.
    isGuarantor: patientId => {
      const household = membership.get(patientId);
      return household ? isGuarantor(patientId, household.id) : false;
    },
    isContact(patientId) {
      return membership.get(patientId)?.contactId === patientId;
    },
    create(patientId, actor) {
      return write(() => {
        requireActive(patientId);
        if (membership.get(patientId)) throw new PatientError(409, 'Il paziente appartiene già a un nucleo familiare.');
        const id = randomUUID();
        create.run(id, patientId);
        join.run(patientId, id);
        history(id, patientId, 'created', '', actor);
        registry.event(patientId, 'household-created', [], actor);
        return get(patientId);
      });
    },
    change(patientId, { action, version, memberId, validFrom, note, targetId }, actor) {
      return write(() => {
        const household = get(patientId);
        if (!household) throw new PatientError(404, 'Nucleo familiare non trovato.');
        if (household.version !== version) throw new PatientError(409, 'Il nucleo familiare è cambiato. Ricarica e riprova.');
        if (action === 'add') {
          requireActive(memberId);
          if (membership.get(memberId)) throw new PatientError(409, 'Il paziente appartiene già a un nucleo familiare.');
          join.run(memberId, household.id);
          touch.run(household.id);
          history(household.id, memberId, 'joined', '', actor);
          registry.event(memberId, 'household-joined', [], actor);
        } else {
          if (!household.members.some(item => item.id === memberId)) {
            throw new PatientError(404, 'Il paziente non appartiene a questo nucleo familiare.');
          }
          if (action === 'contact') {
            requireActive(memberId);
            if (memberId === household.contactId) return household;
            setContact.run(memberId, household.id);
            history(household.id, memberId, 'contact', household.contactId, actor);
            registry.event(household.contactId, 'household-contact-changed', [], actor);
            registry.event(memberId, 'household-contact-changed', [], actor);
          } else if (action === 'guarantor') {
            requireActive(memberId);
            const date = readValidFrom(validFrom);
            const text = readNote(note);
            const effective = guarantorAt(patientId, date);
            const later = household.guarantors.some(row => row.status === 'scheduled' && row.validFrom > date);
            if (effective?.explicit && effective.id === memberId && !later) return household;
            const now = new Date().toISOString();
            supersedeFrom.run(now, household.id, date);
            assign.run(randomUUID(), household.id, memberId, date, text, actorName(actor), now);
            touch.run(household.id);
            history(household.id, memberId, 'guarantor', date, actor);
            registry.event(memberId, 'household-guarantor-changed', [], actor);
          } else if (action === 'remove') {
            requireCanLeave(household, memberId);
            leaveHousehold(household, memberId, actor, 'left');
            registry.event(memberId, 'household-left', [], actor);
          } else if (action === 'move') {
            // Spostamento in un altro nucleo (indicato da un suo membro) oppure in un nucleo nuovo di cui diventa referente.
            requireActive(memberId);
            let target = null;
            if (targetId !== null && targetId !== undefined) {
              target = membership.get(targetId);
              if (!target) throw new PatientError(404, 'Il nucleo di destinazione non esiste.');
              if (target.id === household.id) throw new PatientError(409, 'Il paziente appartiene già a questo nucleo familiare.');
            } else if (household.members.length === 1) {
              throw new PatientError(409, 'Il paziente è l’unico membro del nucleo: non serve un nucleo nuovo.');
            }
            requireCanLeave(household, memberId);
            const destination = target?.id ?? randomUUID();
            leaveHousehold(household, memberId, actor, 'moved-out', destination);
            if (target) {
              join.run(memberId, target.id);
              touch.run(target.id);
            } else {
              create.run(destination, memberId);
              join.run(memberId, destination);
              history(destination, memberId, 'created', '', actor);
            }
            history(destination, memberId, 'moved-in', household.id, actor);
            registry.event(memberId, 'household-moved', [], actor);
            if (memberId !== patientId) registry.event(patientId, 'household-updated', [], actor);
            return get(patientId);
          } else {
            throw new PatientError(400, 'Scegli un’azione e un membro del nucleo validi.');
          }
        }
        if (memberId !== patientId && !['contact', 'guarantor'].includes(action)) registry.event(patientId, 'household-updated', [], actor);
        return get(patientId);
      });
    },
  };
}
