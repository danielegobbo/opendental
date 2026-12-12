import { createHash, randomBytes, randomUUID } from 'node:crypto';

// Prenotazione online: link firmato inviato dallo studio (token casuale, conservato solo come impronta SHA-256)
// oppure link generale con l'origine pubblica. Il paziente sceglie un posto libero e crea una richiesta,
// che lo staff approva in Agenda › Richieste online: solo allora nasce l'appuntamento.
const hashOf = token => createHash('sha256').update(token).digest('hex');
export const bookingTokenPattern = /^[A-Za-z0-9_-]{43}$/;
const linkDays = 14;

export function attachOnlineBooking(db, write, { book }) {
  write(() => db.exec(`
    CREATE TABLE IF NOT EXISTS online_booking_links (
      token_hash TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      created_at TEXT NOT NULL,
      expires_minute INTEGER NOT NULL,
      actor TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS online_booking_requests (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT REFERENCES patients(id),
      link_hash TEXT,
      first_name TEXT NOT NULL DEFAULT '',
      last_name TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      birth_date TEXT NOT NULL DEFAULT '',
      type_id TEXT NOT NULL,
      start_minute INTEGER NOT NULL,
      duration INTEGER NOT NULL CHECK (duration BETWEEN 5 AND 540),
      operatory_id TEXT NOT NULL,
      provider_id TEXT,
      note TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'rejected')),
      appointment_id TEXT,
      reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      decided_at TEXT,
      decided_by TEXT,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS online_booking_requests_state ON online_booking_requests (state, start_minute);
  `));
  const insertLink = db.prepare(`INSERT INTO online_booking_links (token_hash, patient_id, created_at, expires_minute, actor)
    VALUES (?, ?, ?, ?, ?)`);
  let linkQuery;
  const linkOf = hash => (linkQuery ??= db.prepare(`SELECT l.patient_id AS patientId, l.expires_minute AS expiresMinute,
      p.first_name AS firstName
    FROM online_booking_links l JOIN patients p ON p.id = l.patient_id LEFT JOIN patient_registration r ON r.patient_id = p.id
    WHERE l.token_hash = ? AND r.archived_at IS NULL AND COALESCE(r.deceased_on, '') = ''`)).get(hash);
  const pendingForLink = db.prepare(`SELECT count(*) AS total FROM online_booking_requests WHERE link_hash = ? AND state = 'pending'`);
  const pendingForContact = db.prepare(`SELECT count(*) AS total FROM online_booking_requests
    WHERE link_hash IS NULL AND state = 'pending' AND ((phone <> '' AND phone = ?) OR (email <> '' AND email = ?))`);
  const pendingGeneral = db.prepare(`SELECT count(*) AS total FROM online_booking_requests WHERE link_hash IS NULL AND state = 'pending'`);
  const heldRows = db.prepare(`SELECT operatory_id AS operatoryId, provider_id AS providerId, start_minute AS startMinute, duration
    FROM online_booking_requests WHERE state = 'pending' AND start_minute < ? AND start_minute + duration > ?`);
  const insertRequest = db.prepare(`INSERT INTO online_booking_requests (id, patient_id, link_hash, first_name, last_name, phone,
    email, birth_date, type_id, start_minute, duration, operatory_id, provider_id, note, state, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`);
  const columns = `q.id, q.patient_id AS patientId, q.first_name AS firstName, q.last_name AS lastName, q.phone, q.email,
    q.birth_date AS birthDate, q.type_id AS typeId, q.start_minute AS startMinute, q.duration, q.operatory_id AS operatoryId,
    q.provider_id AS providerId, q.note, q.state, q.appointment_id AS appointmentId, q.reason, q.created_at AS createdAt,
    q.decided_at AS decidedAt, q.decided_by AS decidedBy, q.version, q.link_hash IS NOT NULL AS fromLink`;
  const byId = db.prepare(`SELECT ${columns} FROM online_booking_requests q WHERE q.id = ?`);
  let listQuery;
  const listRows = state => (listQuery ??= db.prepare(`SELECT ${columns}, p.first_name AS patientFirstName,
      p.last_name AS patientLastName, t.name AS typeName
    FROM online_booking_requests q LEFT JOIN patients p ON p.id = q.patient_id
    LEFT JOIN studio_appointment_types t ON t.id = q.type_id
    WHERE q.state = $state ORDER BY CASE WHEN $state = 'pending' THEN q.start_minute ELSE 0 END, q.created_at DESC LIMIT 100`)).all({ state });
  const pendingCount = db.prepare(`SELECT count(*) AS total FROM online_booking_requests WHERE state = 'pending'`);
  const decide = db.prepare(`UPDATE online_booking_requests SET state = ?, patient_id = COALESCE(?, patient_id), appointment_id = ?,
    reason = ?, decided_at = ?, decided_by = ?, version = version + 1 WHERE id = ? AND version = ? AND state = 'pending'`);

  const publicRequest = ({ fromLink, ...row }) => ({ ...row, fromLink: fromLink === 1 });

  function createLink(patientId, actor, now = Math.floor(Date.now() / 60_000)) {
    const token = randomBytes(32).toString('base64url');
    const expiresMinute = now + linkDays * 1440;
    insertLink.run(hashOf(token), patientId, new Date().toISOString(), expiresMinute, actor);
    return { token, expiresAt: new Date(expiresMinute * 60_000).toISOString() };
  }

  // Link valido e non scaduto di un paziente attivo; null altrimenti.
  function resolveLink(token, now = Math.floor(Date.now() / 60_000)) {
    if (typeof token !== 'string' || !bookingTokenPattern.test(token)) return null;
    const hash = hashOf(token);
    const row = linkOf(hash);
    if (!row || row.expiresMinute <= now) return null;
    return { hash, patientId: row.patientId, firstName: row.firstName };
  }

  // Richiesta del paziente già validata dal server. Al massimo 3 richieste in attesa per link o per recapito.
  function request({ link, contact, typeId, slot, note }) {
    return write(() => {
      const waiting = link ? pendingForLink.get(link.hash).total : pendingForContact.get(contact.phone, contact.email).total;
      if (waiting >= 3 || (!link && pendingGeneral.get().total >= 50)) return 'too-many';
      const id = randomUUID();
      insertRequest.run(id, link?.patientId ?? null, link?.hash ?? null, contact?.firstName ?? '', contact?.lastName ?? '',
        contact?.phone ?? '', contact?.email ?? '', contact?.birthDate ?? '', typeId, slot.startMinute, slot.duration,
        slot.operatoryId, slot.providerId ?? null, note, new Date().toISOString());
      return id;
    });
  }

  // Approvazione: crea l'appuntamento nella stessa transazione; un posto non più libero annulla tutto.
  function approve(id, version, { patientId, patientName, typeId }, actor) {
    return write(() => {
      const row = byId.get(id);
      if (!row) return { missing: true };
      if (row.version !== version || row.state !== 'pending') return { stale: true };
      const result = book({
        patientId, patientName, operatoryId: row.operatoryId, startMinute: row.startMinute, providerId: row.providerId,
        pattern: 'X'.repeat(row.duration / 5), status: 'scheduled', typeId, note: row.note,
      });
      if (!result.appointment) return result;
      decide.run('approved', patientId, result.appointment.id, '', new Date().toISOString(), actor, id, version);
      return { request: publicRequest(byId.get(id)), appointment: result.appointment };
    });
  }

  function reject(id, version, reason, actor) {
    if (decide.run('rejected', null, null, reason, new Date().toISOString(), actor, id, version).changes) {
      return { request: publicRequest(byId.get(id)) };
    }
    return byId.get(id) ? { stale: true } : { missing: true };
  }

  return {
    createLink, resolveLink, request, approve, reject,
    get: id => {
      const row = byId.get(id);
      return row ? publicRequest(row) : null;
    },
    list: (state = 'pending') => listRows(state).map(publicRequest),
    // Posti già richiesti e in attesa di approvazione: non si propongono ad altri.
    held: (from, to) => heldRows.all(to, from).map(row => ({ ...row })),
    pending: () => pendingCount.get().total,
  };
}

// Limite di richieste in una finestra fissa, per indirizzo del client. Le chiavi scadute si eliminano quando la mappa cresce.
export function createRateLimiter({ limit, windowMs, clock = Date.now }) {
  const hits = new Map();
  return key => {
    const time = clock();
    const entry = hits.get(key);
    if (!entry || time - entry.start >= windowMs) {
      if (hits.size >= 10_000) {
        for (const [name, value] of hits) if (time - value.start >= windowMs) hits.delete(name);
      }
      if (hits.size >= 10_000) return false;
      hits.set(key, { start: time, count: 1 });
      return true;
    }
    if (entry.count >= limit) return false;
    entry.count++;
    return true;
  };
}
