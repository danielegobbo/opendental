import { randomUUID } from 'node:crypto';
import { studioClock } from '../studio/clock.mjs';
import { PatientError } from './registry.mjs';

const isDate = value => typeof value === 'string' && /^20\d\d-\d\d-\d\d$/.test(value)
  && new Date(Date.parse(value + 'T00:00:00Z') || 0).toISOString().slice(0, 10) === value;
// Posizione nel nucleo (PatientPosition del desktop): vuota se non indicata.
export const householdPositions = ['', 'single', 'married', 'child', 'widowed', 'divorced'];
// Campi che «Uguale per tutta la famiglia» copia dalla scheda corrente agli altri membri.
export const sharedFieldGroups = {
  address: ['address', 'address2', 'city', 'province', 'postalCode', 'country'],
  phoneHome: ['phoneHome'],
  billing: ['billingTypeId', 'feeScheduleId'],
  providers: ['primaryProviderId', 'secondaryProviderId'],
  language: ['preferredLanguage'],
};
// Dati della scheda corrente proposti a un familiare nuovo.
const inheritedFields = ['lastName', 'address', 'address2', 'city', 'province', 'postalCode', 'country', 'phoneHome',
  'billingTypeId', 'feeScheduleId', 'primaryProviderId', 'secondaryProviderId', 'preferredLanguage'];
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

export function attachPatientHouseholds(db, { write, registry, relationships, definitions }) {
  // Posizioni in Definizioni (voci attive dello studio); senza Definizioni, quelle predefinite.
  const validPosition = (position, current = null) => typeof position === 'string' && (position === '' || position === current
    || (definitions ? definitions.isActive('household-position', position) : householdPositions.includes(position)));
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
  // Super famiglia (SuperFamily del desktop): più nuclei con un nucleo capofila; «billing» include il nucleo
  // nell'estratto conto della super famiglia intestato al garante del capofila.
  db.exec(`
    CREATE TABLE IF NOT EXISTS patient_super_families (
      id TEXT PRIMARY KEY NOT NULL,
      head_household_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS patient_super_family_households (
      household_id TEXT PRIMARY KEY NOT NULL REFERENCES patient_households(id) ON DELETE CASCADE,
      super_family_id TEXT NOT NULL REFERENCES patient_super_families(id) ON DELETE CASCADE,
      billing INTEGER NOT NULL DEFAULT 0 CHECK (billing IN (0, 1))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_super_family_households_group ON patient_super_family_households(super_family_id);
  `);
  if (!db.prepare('PRAGMA table_info(patient_household_members)').all().some(column => column.name === 'position')) {
    db.exec("ALTER TABLE patient_household_members ADD COLUMN position TEXT NOT NULL DEFAULT ''");
  }
  const hasRecalls = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'patient_recalls'").get());
  const membership = db.prepare(`SELECT h.id, h.contact_id AS contactId, h.version FROM patient_households h
    JOIN patient_household_members m ON m.household_id = h.id WHERE m.patient_id = ?`);
  // Elenco dei membri come la griglia Family Members: posizione, sesso, stato, età (dalla nascita) e prossimo richiamo.
  const members = db.prepare(`SELECT p.id, p.first_name AS firstName, p.last_name AS lastName,
    p.birth_date AS birthDate, r.archived_at AS archivedAt, m.position, COALESCE(r.sex, '') AS sex,
    COALESCE(r.inactive, 0) AS inactive, COALESCE(r.deceased_on, '') AS deceasedOn,
    ${hasRecalls ? `(SELECT MIN(due_date) FROM patient_recalls c WHERE c.patient_id = p.id AND c.status = 'pending')` : 'NULL'} AS nextRecall
    FROM patient_household_members m JOIN patients p ON p.id = m.patient_id
    LEFT JOIN patient_registration r ON r.patient_id = p.id WHERE m.household_id = ?
    ORDER BY p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE, p.id`);
  const create = db.prepare('INSERT INTO patient_households (id, contact_id) VALUES (?, ?)');
  const join = db.prepare('INSERT INTO patient_household_members (patient_id, household_id) VALUES (?, ?)');
  const leave = db.prepare('DELETE FROM patient_household_members WHERE patient_id = ?');
  const setPosition = db.prepare('UPDATE patient_household_members SET position = ? WHERE patient_id = ?');
  const superOf = db.prepare(`SELECT f.id, f.head_household_id AS headHouseholdId, f.version, s.billing
    FROM patient_super_family_households s JOIN patient_super_families f ON f.id = s.super_family_id WHERE s.household_id = ?`);
  const superHouseholds = db.prepare(`SELECT s.household_id AS householdId, s.billing, h.contact_id AS contactId
    FROM patient_super_family_households s JOIN patient_households h ON h.id = s.household_id WHERE s.super_family_id = ?`);
  const superCreate = db.prepare('INSERT INTO patient_super_families (id, head_household_id, created_at) VALUES (?, ?, ?)');
  const superJoin = db.prepare('INSERT INTO patient_super_family_households (household_id, super_family_id, billing) VALUES (?, ?, ?)');
  const superLeave = db.prepare('DELETE FROM patient_super_family_households WHERE household_id = ?');
  const superDisband = db.prepare('DELETE FROM patient_super_families WHERE id = ?');
  const superTouch = db.prepare('UPDATE patient_super_families SET version = version + 1 WHERE id = ?');
  const superHead = db.prepare('UPDATE patient_super_families SET head_household_id = ?, version = version + 1 WHERE id = ?');
  const superBilling = db.prepare('UPDATE patient_super_family_households SET billing = ? WHERE household_id = ?');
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
      ...household, members: members.all(household.id).map(({ inactive, deceasedOn, nextRecall, ...member }) => ({
        ...member, status: member.archivedAt ? 'archived' : deceasedOn ? 'deceased' : inactive ? 'inactive' : 'active',
        ...(nextRecall && { nextRecall }),
      })),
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
      leaveSuperFamily(household.id, memberId, actor);
      dissolve.run(household.id);
      history(household.id, memberId, 'dissolved', '', actor);
    } else touch.run(household.id);
  }
  // Un nucleo esce dalla super famiglia: se era il capofila subentra il primo rimasto; con un solo nucleo la super famiglia si scioglie.
  function leaveSuperFamily(householdId, patientId, actor) {
    const group = superOf.get(householdId);
    if (!group) return;
    superLeave.run(householdId);
    const remaining = superHouseholds.all(group.id);
    if (remaining.length < 2) {
      for (const row of remaining) registry.event(row.contactId, 'super-family-disbanded', [], actor);
      superDisband.run(group.id);
    } else if (group.headHouseholdId === householdId) {
      superHead.run(remaining[0].householdId, group.id);
    } else superTouch.run(group.id);
    registry.event(patientId, 'super-family-left', [], actor);
  }

  function superFamily(patientId) {
    const home = membership.get(patientId);
    const group = home && superOf.get(home.id);
    if (!group) return null;
    const today = clock.today();
    const families = superHouseholds.all(group.id).map(row => {
      const guarantor = guarantorAt(row.contactId, today);
      return {
        householdId: row.householdId, contactId: row.contactId, billing: Boolean(row.billing), head: row.householdId === group.headHouseholdId,
        guarantor: guarantor && { id: guarantor.id, firstName: guarantor.firstName, lastName: guarantor.lastName },
        members: members.all(row.householdId).map(({ id, firstName, lastName, archivedAt }) => ({ id, firstName, lastName, archived: Boolean(archivedAt) })),
      };
    }).sort((a, b) => Number(b.head) - Number(a.head) || (a.guarantor?.lastName ?? '').localeCompare(b.guarantor?.lastName ?? ''));
    return { id: group.id, version: group.version, headHouseholdId: group.headHouseholdId, families };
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
    change(patientId, { action, version, memberId, validFrom, note, targetId, position }, actor) {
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
          } else if (action === 'position') {
            if (!validPosition(position, household.members.find(member => member.id === memberId)?.position ?? null)) {
              throw new PatientError(400, 'Scegli una posizione nel nucleo valida.');
            }
            setPosition.run(position, memberId);
            touch.run(household.id);
            registry.event(memberId, 'household-updated', [], actor);
          } else {
            throw new PatientError(400, 'Scegli un’azione e un membro del nucleo validi.');
          }
        }
        if (memberId !== patientId && !['contact', 'guarantor', 'position'].includes(action)) registry.event(patientId, 'household-updated', [], actor);
        return get(patientId);
      });
    },
    superFamily,
    // Super famiglia: add (il nucleo di targetId entra in quella della scheda, creata se manca), remove (esce il nucleo
    // di targetId), billing (inclusione nell'estratto conto), disband (scioglie). La versione è quella della super famiglia.
    changeSuperFamily(patientId, { action, version, targetId, billing }, actor) {
      return write(() => {
        const home = membership.get(patientId);
        if (!home) throw new PatientError(409, 'Crea prima il nucleo familiare del paziente.');
        let group = superFamily(patientId);
        if (group && group.version !== version) throw new PatientError(409, 'La super famiglia è cambiata. Ricarica e riprova.');
        const target = targetId === undefined || targetId === null ? null : membership.get(targetId);
        if (action === 'add') {
          if (!target) throw new PatientError(400, 'Scegli un paziente che appartiene a un nucleo familiare.');
          if (target.id === home.id) throw new PatientError(409, 'Il nucleo appartiene già a questa super famiglia.');
          if (superOf.get(target.id)) throw new PatientError(409, 'Il nucleo scelto appartiene già a una super famiglia.');
          if (!group) {
            const id = randomUUID();
            superCreate.run(id, home.id, new Date().toISOString());
            superJoin.run(home.id, id, 0);
            registry.event(home.contactId, 'super-family-joined', [], actor);
            group = { id };
          } else superTouch.run(group.id);
          superJoin.run(target.id, group.id, 0);
          registry.event(target.contactId, 'super-family-joined', [], actor);
        } else {
          if (!group) throw new PatientError(404, 'Il paziente non appartiene a una super famiglia.');
          if (action === 'disband') {
            for (const family of group.families) registry.event(family.contactId, 'super-family-disbanded', [], actor);
            superDisband.run(group.id);
            return null;
          }
          const chosen = target ?? home;
          if (!group.families.some(family => family.householdId === chosen.id)) {
            throw new PatientError(404, 'Il nucleo non appartiene a questa super famiglia.');
          }
          if (action === 'remove') {
            leaveSuperFamily(chosen.id, chosen.contactId, actor);
          } else if (action === 'billing') {
            if (typeof billing !== 'boolean') throw new PatientError(400, 'Indica se il nucleo è incluso nell’estratto conto.');
            superBilling.run(Number(billing), chosen.id);
            superTouch.run(group.id);
          } else if (action === 'head') {
            superHead.run(chosen.id, group.id);
          } else {
            throw new PatientError(400, 'Scegli un’azione valida per la super famiglia.');
          }
        }
        return superFamily(patientId);
      });
    },
    // Aggiungi familiari (Add Family / Add Many): schede nuove con cognome, indirizzo e dati amministrativi della scheda
    // corrente, nel suo nucleo (creato se manca). Tutto in una transazione.
    addMembers(patientId, { version, members: people }, actor) {
      return write(() => {
        const base = registry.get(patientId);
        if (!base || base.archivedAt) throw new PatientError(400, 'Seleziona un paziente attivo.');
        if (!Array.isArray(people) || !people.length || people.length > 10) {
          throw new PatientError(400, 'Indica da uno a dieci familiari da aggiungere.');
        }
        let household = membership.get(patientId);
        if (household && household.version !== version) throw new PatientError(409, 'Il nucleo familiare è cambiato. Ricarica e riprova.');
        if (!household) {
          const id = randomUUID();
          create.run(id, patientId);
          join.run(patientId, id);
          history(id, patientId, 'created', '', actor);
          registry.event(patientId, 'household-created', [], actor);
          household = membership.get(patientId);
        }
        const family = new Set(members.all(household.id).map(member => member.id));
        for (const person of people) {
          if (!person || typeof person !== 'object') throw new PatientError(400, 'Dati del familiare non validi.');
          const position = person.position ?? '';
          if (!validPosition(position)) throw new PatientError(400, 'Scegli una posizione nel nucleo valida.');
          const inherited = Object.fromEntries(inheritedFields.map(key => [key, base[key] ?? '']));
          const created = registry.register({
            ...inherited, firstName: person.firstName, lastName: person.lastName?.trim() || base.lastName,
            birthDate: person.birthDate ?? '', sex: person.sex ?? '',
            // I familiari condividono cognome, indirizzo e telefono di casa: non sono possibili duplicati tra loro.
            duplicateIds: [...family],
          }, actor);
          join.run(created.id, household.id);
          setPosition.run(position, created.id);
          family.add(created.id);
          history(household.id, created.id, 'joined', '', actor);
          registry.event(created.id, 'household-joined', [], actor);
        }
        touch.run(household.id);
        registry.event(patientId, 'household-updated', [], actor);
        return get(patientId);
      });
    },
    // «Uguale per tutta la famiglia»: copia i gruppi di campi scelti dalla scheda corrente agli altri membri attivi.
    share(patientId, { version, groups }, actor) {
      return write(() => {
        const household = get(patientId);
        if (!household) throw new PatientError(404, 'Nucleo familiare non trovato.');
        if (household.version !== version) throw new PatientError(409, 'Il nucleo familiare è cambiato. Ricarica e riprova.');
        if (!Array.isArray(groups) || !groups.length || groups.some(group => !Object.hasOwn(sharedFieldGroups, group))) {
          throw new PatientError(400, 'Scegli i dati da rendere uguali per tutta la famiglia.');
        }
        const source = registry.get(patientId);
        const keys = [...new Set(groups.flatMap(group => sharedFieldGroups[group]))];
        const patch = Object.fromEntries(keys.map(key => [key, source[key] ?? '']));
        const ids = household.members.map(member => member.id);
        const updated = [];
        for (const member of household.members) {
          if (member.id === patientId || member.status === 'archived') continue;
          const current = registry.get(member.id);
          if (keys.every(key => (current[key] ?? '') === patch[key])) continue;
          registry.update(member.id, current.version, { ...patch, duplicateIds: ids }, actor);
          updated.push(member.id);
        }
        touch.run(household.id);
        return { household: get(patientId), updated };
      });
    },
    // Tutori predefiniti (SetDefaultRelationships): ogni figlio riceve come tutori l'adulto maschio e la femmina più anziani.
    setDefaultGuardians(patientId, { version }, actor) {
      return write(() => {
        const household = get(patientId);
        if (!household) throw new PatientError(404, 'Nucleo familiare non trovato.');
        if (household.version !== version) throw new PatientError(409, 'Il nucleo familiare è cambiato. Ricarica e riprova.');
        const active = household.members.filter(member => member.status !== 'archived');
        const children = active.filter(member => member.position === 'child');
        const adults = active.filter(member => member.position !== 'child');
        if (!children.length) throw new PatientError(409, 'Nessun figlio nel nucleo: indica la posizione «Figlio» dei membri.');
        if (!adults.length) throw new PatientError(409, 'Nessun adulto nel nucleo: i tutori non cambiano.');
        // Il più anziano: data di nascita minore; senza data conta come il più giovane.
        const eldest = sex => adults.filter(member => member.sex === sex)
          .sort((a, b) => (a.birthDate || '9999') < (b.birthDate || '9999') ? -1 : 1)[0];
        const father = eldest('male');
        const mother = eldest('female');
        if (!father && !mother) throw new PatientError(409, 'Nessun adulto di sesso maschile o femminile: i tutori non cambiano.');
        const added = [];
        for (const child of children) {
          for (const [guardian, degree] of [[father, 'father'], [mother, 'mother']]) {
            if (!guardian) continue;
            const result = relationships.setGuardianWithin(child.id, guardian.id, degree, actor);
            if (result) added.push(result);
          }
        }
        touch.run(household.id);
        return { household: get(patientId), added: added.length };
      });
    },
  };
}
