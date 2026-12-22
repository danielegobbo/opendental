import { randomUUID } from 'node:crypto';
import { checkContent, mimeTypeOf } from '../documents/store.mjs';

// Pagamenti ricevuti dalle compagnie (Insurance Payments del desktop): un assegno o bonifico con importo, data, tipo e
// riferimento, a cui si collegano le pratiche che paga finché il totale non quadra. Il documento della liquidazione è allegato.
const maxFiles = 10;
const maxFileBytes = 10 * 1024 * 1024;
const maxClaims = 200;
const listLimit = 500;
const candidateLimit = 200;

export function attachCarrierPayments(db, write, { ClaimError, definitions, readText, requireDate, today, lockDate, hasTable, payClaim, reopenClaim }) {
  const fail = (status, message) => { throw new ClaimError(status, message); };
  write(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS carrier_payments (
        id TEXT PRIMARY KEY NOT NULL,
        carrier_name TEXT NOT NULL,
        amount_cents INTEGER NOT NULL CHECK (amount_cents BETWEEN 1 AND 9007199254740991),
        received_on TEXT NOT NULL,
        issued_on TEXT,
        method TEXT,
        reference TEXT NOT NULL DEFAULT '',
        bank_branch TEXT NOT NULL DEFAULT '',
        group_id TEXT,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        created_by TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS carrier_payments_received ON carrier_payments (received_on);
      CREATE TABLE IF NOT EXISTS carrier_payment_files (
        id TEXT PRIMARY KEY NOT NULL,
        payment_id TEXT NOT NULL REFERENCES carrier_payments(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        content BLOB NOT NULL,
        author TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS carrier_payment_files_payment ON carrier_payment_files (payment_id, created_at);
    `);
    if (!db.prepare('PRAGMA table_info(insurance_claims)').all().some(column => column.name === 'carrier_payment_id')) {
      db.exec('ALTER TABLE insurance_claims ADD COLUMN carrier_payment_id TEXT REFERENCES carrier_payments(id)');
    }
    db.exec('CREATE INDEX IF NOT EXISTS insurance_claims_carrier_payment ON insurance_claims (carrier_payment_id) WHERE carrier_payment_id IS NOT NULL');
  });

  const columns = `p.id, p.carrier_name AS carrierName, p.amount_cents AS amountCents, p.received_on AS receivedOn, p.issued_on AS issuedOn,
    p.method, p.reference, p.bank_branch AS bankBranch, p.group_id AS groupId, p.note, p.created_at AS createdAt, p.created_by AS createdBy, p.version,
    (SELECT COUNT(*) FROM insurance_claims c WHERE c.carrier_payment_id = p.id) AS claimCount,
    (SELECT COALESCE(SUM(c.paid_cents), 0) FROM insurance_claims c WHERE c.carrier_payment_id = p.id) AS attachedCents,
    (SELECT COUNT(*) FROM carrier_payment_files f WHERE f.payment_id = p.id) AS fileCount`;
  const byId = db.prepare(`SELECT ${columns} FROM carrier_payments p WHERE p.id = ?`);
  const listRows = db.prepare(`SELECT * FROM (SELECT ${columns} FROM carrier_payments p WHERE p.received_on BETWEEN $from AND $to
      AND ($carrier = '' OR instr(lower(p.carrier_name), lower($carrier)) > 0) AND ($groupId = '' OR p.group_id = $groupId))
    WHERE $state = 'all' OR ($state = 'open') = (attachedCents <> amountCents)
    ORDER BY receivedOn DESC, createdAt DESC LIMIT ${listLimit}`);
  // Preparata al primo uso: legge i movimenti di Contabilità.
  let claimQuery;
  const claimRows = id => (claimQuery ??= db.prepare(`SELECT c.id, c.patient_id AS patientId, p.first_name AS firstName, p.last_name AS lastName, i.insurer, c.status,
      c.service_date AS serviceDate, c.fee_cents AS feeCents, c.estimate_cents AS estimateCents, c.paid_cents AS paidCents, c.version,
      EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = c.payment_entry_id) AS reversed
    FROM insurance_claims c JOIN patients p ON p.id = c.patient_id JOIN patient_insurance i ON i.id = c.coverage_id
    WHERE c.carrier_payment_id = ? ORDER BY p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE, c.service_date, c.id`)).all(id);
  const candidateRows = db.prepare(`SELECT c.id, c.patient_id AS patientId, p.first_name AS firstName, p.last_name AS lastName, i.insurer, i.ordinal, c.status,
      c.service_date AS serviceDate, c.sent_at AS sentAt, c.fee_cents AS feeCents, c.estimate_cents AS estimateCents, c.paid_cents AS paidCents, c.version
    FROM insurance_claims c JOIN patients p ON p.id = c.patient_id JOIN patient_insurance i ON i.id = c.coverage_id
    WHERE c.carrier_payment_id IS NULL AND (c.status = 'sent' OR ($paid = 1 AND c.status = 'paid'))
      AND ($carrier = '' OR instr(lower(i.insurer), lower($carrier)) > 0)
      AND ($name = '' OR instr(lower(p.last_name || ' ' || p.first_name || ' ' || p.last_name), lower($name)) > 0)
      AND ($number = '' OR substr(c.id, 1, length($number)) = lower($number))
    ORDER BY c.status = 'paid', p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE, c.service_date, c.id LIMIT ${candidateLimit + 1}`);
  const claimOf = db.prepare(`SELECT status, version, paid_cents AS paidCents, payment_entry_id AS entryId, carrier_payment_id AS paymentId, patient_id AS patientId
    FROM insurance_claims WHERE id = ?`);
  const insert = db.prepare(`INSERT INTO carrier_payments (id, carrier_name, amount_cents, received_on, issued_on, method, reference, bank_branch, group_id, note,
    created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const change = db.prepare(`UPDATE carrier_payments SET carrier_name = ?, amount_cents = ?, received_on = ?, issued_on = ?, method = ?, reference = ?,
    bank_branch = ?, group_id = ?, note = ?, version = version + 1 WHERE id = ? AND version = ?`);
  const touch = db.prepare('UPDATE carrier_payments SET version = version + 1 WHERE id = ? AND version = ?');
  const remove = db.prepare('DELETE FROM carrier_payments WHERE id = ? AND version = ?');
  const link = db.prepare('UPDATE insurance_claims SET carrier_payment_id = ? WHERE id = ?');
  const unlink = db.prepare('UPDATE insurance_claims SET carrier_payment_id = NULL, version = version + 1 WHERE id = ? AND version = ?');
  const fileRows = db.prepare(`SELECT id, name, mime_type AS mimeType, length(content) AS size, author, created_at AS createdAt
    FROM carrier_payment_files WHERE payment_id = ? ORDER BY created_at, rowid`);
  const fileContent = db.prepare('SELECT name, mime_type AS mimeType, content FROM carrier_payment_files WHERE id = ? AND payment_id = ?');
  const insertFile = db.prepare('INSERT INTO carrier_payment_files VALUES (?, ?, ?, ?, ?, ?, ?)');
  const removeFile = db.prepare('DELETE FROM carrier_payment_files WHERE id = ? AND payment_id = ?');

  // Distinte di versamento: modulo collegato dopo le assicurazioni, letto solo se presente.
  let slipQuery;
  const slips = () => slipQuery ??= hasTable('deposit_slip_items') ? {
    ofPayment: db.prepare(`SELECT s.id, s.number, s.date FROM deposit_slip_items i JOIN deposit_slips s ON s.id = i.deposit_id WHERE i.carrier_payment_id = ?`),
    ofEntry: db.prepare(`SELECT s.id, s.number, s.date FROM deposit_slip_items i JOIN deposit_slips s ON s.id = i.deposit_id WHERE i.entry_id = ?`),
  } : null;
  const depositOf = id => { const row = slips()?.ofPayment.get(id); return row ? { ...row } : null; };
  const requireEntryFree = entryId => {
    if (entryId && slips()?.ofEntry.get(entryId)) fail(409, 'L’incasso di una pratica è già in una distinta di versamento: toglilo prima dalla distinta.');
  };

  const present = row => ({ ...row, differenceCents: row.amountCents - row.attachedCents, deposit: depositOf(row.id) });
  function get(id) {
    const row = byId.get(id);
    if (!row) fail(404, 'Pagamento della compagnia non trovato.');
    return { ...present(row), claims: claimRows(id).map(({ reversed, ...claim }) => ({ ...claim, reversed: reversed === 1 })), files: fileRows.all(id).map(file => ({ ...file })) };
  }
  // Data di blocco contabile: vale anche per i pagamenti delle compagnie, non solo per gli incassi che ne derivano.
  function requireOpen(date) {
    const locked = lockDate();
    if (locked && date <= locked) fail(409, `Il periodo contabile è chiuso fino al ${locked}: il pagamento non si può registrare o modificare.`);
  }
  function requireCurrent(id, version) {
    const current = byId.get(id);
    if (!current) fail(404, 'Pagamento della compagnia non trovato.');
    if (current.version !== version) fail(409, 'Il pagamento della compagnia è cambiato. Aggiorna e riprova.');
    return current;
  }

  function header(body, current) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'Inserisci i dati del pagamento della compagnia.');
    const value = key => Object.hasOwn(body, key) ? body[key] : current?.[key];
    const carrierName = readText(value('carrierName'), 'Compagnia', 120, true);
    const amountCents = value('amountCents');
    if (!Number.isSafeInteger(amountCents) || amountCents < 1) fail(400, 'Inserisci l’importo ricevuto dalla compagnia.');
    const receivedOn = value('receivedOn');
    const issuedOn = value('issuedOn') || null;
    requireDate(receivedOn);
    if (receivedOn > today()) fail(400, 'La data del pagamento non può essere futura.');
    if (issuedOn) {
      requireDate(issuedOn);
      if (issuedOn > receivedOn) fail(400, 'La data di emissione segue quella del pagamento.');
    }
    const choice = (key, category, message) => {
      const id = value(key) || null;
      if (id !== null && id !== current?.[key] && (typeof id !== 'string' || definitions && !definitions.isActive(category, id))) fail(400, message);
      return id;
    };
    return {
      carrierName, amountCents, receivedOn, issuedOn,
      method: choice('method', 'payment-method', 'Scegli un tipo di pagamento attivo.'),
      groupId: choice('groupId', 'claim-payment-group', 'Scegli un gruppo di pagamenti attivo.'),
      reference: readText(value('reference') ?? '', 'Riferimento del pagamento', 60),
      bankBranch: readText(value('bankBranch') ?? '', 'Banca di emissione', 60),
      note: readText(value('note') ?? '', 'Nota del pagamento', 500),
    };
  }

  // Le pratiche inviate si pagano con l'importo indicato; quelle già pagate dalla scheda del paziente si collegano soltanto.
  function link_(payment, claims, date, actor) {
    if (!Array.isArray(claims) || claims.length > maxClaims || claims.some(claim => typeof claim?.claimId !== 'string' || !Number.isSafeInteger(claim.version))
      || new Set(claims.map(claim => claim.claimId)).size !== claims.length) fail(400, `Scegli fino a ${maxClaims} pratiche diverse.`);
    for (const { claimId, version, paidCents } of claims) {
      const claim = claimOf.get(claimId);
      if (!claim) fail(404, 'Pratica non trovata.');
      if (claim.paymentId) fail(409, 'Una pratica scelta è già collegata a un pagamento.');
      if (claim.version !== version) fail(409, 'La pratica è cambiata. Aggiorna l’elenco e riprova.');
      if (claim.status === 'sent') {
        payClaim(claim.patientId, claimId, { version, paidCents, date }, { actor, method: payment.method });
      } else if (claim.status === 'paid') {
        requireEntryFree(claim.entryId);
      } else fail(409, 'Si collegano solo pratiche inviate o già pagate.');
      link.run(payment.id, claimId);
    }
    const { attachedCents, amountCents } = byId.get(payment.id);
    if (attachedCents > amountCents) fail(409, 'Le pratiche collegate superano l’importo del pagamento.');
  }

  return {
    get, depositOf,
    list({ from, to, carrier = '', groupId = '', state = 'all' } = {}) {
      requireDate(from);
      requireDate(to);
      if (to < from) fail(400, 'La data finale precede quella iniziale.');
      if (!['all', 'open', 'balanced'].includes(state)) fail(400, 'Filtro dei pagamenti non valido.');
      return listRows.all({ from, to, carrier: readText(carrier, 'Compagnia', 120), groupId, state }).map(present);
    },
    candidates({ carrier = '', name = '', number = '', includePaid = false } = {}) {
      const rows = candidateRows.all({ carrier: readText(carrier, 'Compagnia', 120), name: readText(name, 'Nome del paziente', 120).replace(/\s+/g, ' '),
        number: readText(number, 'Numero della pratica', 36), paid: Number(includePaid) });
      return { claims: rows.slice(0, candidateLimit).map(row => ({ ...row })), truncated: rows.length > candidateLimit };
    },
    create(body, actor) {
      const values = header(body);
      requireOpen(values.receivedOn);
      return write(() => {
        const id = randomUUID();
        insert.run(id, values.carrierName, values.amountCents, values.receivedOn, values.issuedOn, values.method, values.reference, values.bankBranch,
          values.groupId, values.note, new Date().toISOString(), actor);
        link_({ id, method: values.method }, body.claims ?? [], values.receivedOn, actor);
        return get(id);
      });
    },
    update(id, body) {
      return write(() => {
        const current = requireCurrent(id, body?.version);
        const values = header(body, current);
        requireOpen(current.receivedOn);
        requireOpen(values.receivedOn);
        if (values.amountCents < current.attachedCents) fail(409, 'Le pratiche collegate superano l’importo del pagamento.');
        if (depositOf(id) && (values.amountCents !== current.amountCents || values.receivedOn !== current.receivedOn || values.method !== current.method)) {
          fail(409, 'Il pagamento è in una distinta di versamento: importo, data e tipo non si modificano.');
        }
        change.run(values.carrierName, values.amountCents, values.receivedOn, values.issuedOn, values.method, values.reference, values.bankBranch,
          values.groupId, values.note, id, body.version);
        return get(id);
      });
    },
    attach(id, body, actor) {
      return write(() => {
        const current = requireCurrent(id, body?.version);
        if (!Array.isArray(body.claims) || !body.claims.length) fail(400, 'Scegli almeno una pratica.');
        requireDate(body.date);
        link_(current, body.claims, body.date, actor);
        touch.run(id, body.version);
        return get(id);
      });
    },
    // Scollegare lascia la pratica pagata; con `reopen` l'incasso si storna e la pratica torna inviata.
    detach(id, body, actor) {
      return write(() => {
        requireCurrent(id, body?.version);
        const { claims, reopen = false } = body;
        if (!Array.isArray(claims) || !claims.length || claims.length > maxClaims || typeof reopen !== 'boolean') fail(400, 'Scegli almeno una pratica.');
        for (const { claimId, version } of claims) {
          const claim = claimOf.get(String(claimId));
          if (!claim || claim.paymentId !== id) fail(404, 'La pratica non è collegata a questo pagamento.');
          if (claim.version !== version) fail(409, 'La pratica è cambiata. Aggiorna l’elenco e riprova.');
          if (reopen) reopenClaim(claim.patientId, claimId, version, { actor, date: today() });
          else unlink.run(claimId, version);
        }
        touch.run(id, body.version);
        return get(id);
      });
    },
    remove(id, version) {
      return write(() => {
        const current = requireCurrent(id, version);
        requireOpen(current.receivedOn);
        if (depositOf(id)) fail(409, 'Il pagamento è in una distinta di versamento: toglilo prima dalla distinta.');
        if (current.claimCount) fail(409, 'Scollega le pratiche prima di eliminare il pagamento.');
        remove.run(id, version);
        return present(current);
      });
    },
    addFile(id, body, actor) {
      const name = readText(body?.name, 'Nome del file', 160, true);
      const mimeType = /[<>:"/\\|?*\p{Bidi_Control}]/u.test(name) ? null : mimeTypeOf(name);
      if (!mimeType || typeof body.contentBase64 !== 'string') fail(400, 'Allega un PDF, un’immagine oppure un file Word o Excel.');
      const content = Buffer.from(body.contentBase64, 'base64');
      if (!content.length || content.length > maxFileBytes) fail(400, 'Il documento della liquidazione può pesare al massimo 10 MiB.');
      checkContent(mimeType, content);
      return write(() => {
        if (!byId.get(id)) fail(404, 'Pagamento della compagnia non trovato.');
        if (fileRows.all(id).length >= maxFiles) fail(409, 'Un pagamento può avere al massimo 10 documenti.');
        insertFile.run(randomUUID(), id, name, mimeType, content, actor, new Date().toISOString());
        return get(id);
      });
    },
    file(id, fileId) {
      return fileContent.get(fileId, id) ?? fail(404, 'Allegato non trovato.');
    },
    removeFile(id, fileId) {
      return write(() => {
        const file = fileContent.get(fileId, id) ?? fail(404, 'Allegato non trovato.');
        removeFile.run(fileId, id);
        return { name: file.name, payment: get(id) };
      });
    },
  };
}
