import { randomUUID } from 'node:crypto';

// Preautorizzazioni (PreAuth del desktop): richiesta alla compagnia, prima delle cure, per le voci scelte di un piano.
// Stati: draft → sent → received (importi autorizzati per voce) o denied; draft e sent si possono annullare.
const transitions = new Map([
  ['send', ['draft', 'sent']],
  ['receive', ['sent', 'received']],
  ['deny', ['sent', 'denied']],
  ['cancel', [null, 'cancelled']],
]);
const cancellable = new Set(['draft', 'sent']);

function validDate(value) {
  return typeof value === 'string' && /^20\d\d-\d\d-\d\d$/.test(value)
    && new Date(value + 'T00:00:00Z').toJSON()?.startsWith(value) === true;
}

function readNote(value, required) {
  if (value === undefined && !required) return '';
  const note = typeof value === 'string' ? value.trim() : null;
  if (note === null || (required && !note) || note.length > 300 || /[\u0000-\u001f\u007f]/.test(note)) {
    throw new TypeError(required ? 'Indica il motivo del rifiuto, massimo 300 caratteri.' : 'La nota può avere al massimo 300 caratteri.');
  }
  return note;
}

// estimateLines(patientId, { date, lines }) è planLineEstimates dello store assicurativo.
export function attachPreauthorizations(db, write, { estimateLines, ClaimError }) {
  write(() => db.exec(`
    CREATE TABLE IF NOT EXISTS insurance_preauths (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      coverage_id TEXT NOT NULL REFERENCES patient_insurance(id),
      insurer TEXT NOT NULL,
      plan_id TEXT NOT NULL,
      plan_revision INTEGER NOT NULL,
      estimate_date TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('draft', 'sent', 'received', 'denied', 'cancelled')),
      sent_on TEXT,
      answered_on TEXT,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      created_by TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS insurance_preauths_patient ON insurance_preauths (patient_id, created_at);
    CREATE INDEX IF NOT EXISTS insurance_preauths_plan ON insurance_preauths (plan_id);
    CREATE TABLE IF NOT EXISTS insurance_preauth_lines (
      preauth_id TEXT NOT NULL REFERENCES insurance_preauths(id),
      position INTEGER NOT NULL CHECK (position >= 0),
      code TEXT NOT NULL,
      label TEXT,
      tooth TEXT NOT NULL,
      fee_cents INTEGER NOT NULL CHECK (fee_cents >= 0),
      estimate_cents INTEGER NOT NULL CHECK (estimate_cents >= 0),
      authorized_cents INTEGER CHECK (authorized_cents >= 0),
      PRIMARY KEY (preauth_id, position)
    ) STRICT;
  `));
  const readRows = db.prepare(`
    SELECT a.id, a.coverage_id AS coverageId, a.insurer, a.plan_id AS planId, a.plan_revision AS planRevision,
      a.estimate_date AS estimateDate, a.status, a.sent_on AS sentOn, a.answered_on AS answeredOn, a.note,
      a.created_at AS createdAt, a.created_by AS createdBy, a.version,
      l.position, l.code, l.label, l.tooth, l.fee_cents AS feeCents, l.estimate_cents AS estimateCents, l.authorized_cents AS authorizedCents
    FROM insurance_preauths a JOIN insurance_preauth_lines l ON l.preauth_id = a.id
    WHERE a.patient_id = ? ORDER BY a.created_at DESC, a.rowid DESC, l.position
  `);
  const openPositions = db.prepare(`
    SELECT l.position FROM insurance_preauths a JOIN insurance_preauth_lines l ON l.preauth_id = a.id
    WHERE a.patient_id = ? AND a.plan_id = ? AND a.coverage_id = ? AND a.status IN ('draft', 'sent', 'received')
  `);
  const insert = db.prepare(`INSERT INTO insurance_preauths (id, patient_id, coverage_id, insurer, plan_id, plan_revision, estimate_date,
    status, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`);
  const insertLine = db.prepare('INSERT INTO insurance_preauth_lines VALUES (?, ?, ?, ?, ?, ?, ?, NULL)');
  const update = db.prepare(`UPDATE insurance_preauths SET status = ?, sent_on = COALESCE(?, sent_on), answered_on = COALESCE(?, answered_on),
    note = ?, version = version + 1 WHERE patient_id = ? AND id = ? AND version = ? AND status = ?`);
  const authorize = db.prepare('UPDATE insurance_preauth_lines SET authorized_cents = ? WHERE preauth_id = ? AND position = ?');

  function list(patientId) {
    const items = new Map();
    for (const { position, code, label, tooth, feeCents, estimateCents, authorizedCents, sentOn, answeredOn, ...row } of readRows.all(patientId)) {
      if (!items.has(row.id)) {
        items.set(row.id, { ...row, ...(sentOn !== null && { sentOn }), ...(answeredOn !== null && { answeredOn }),
          lines: [], feeCents: 0, estimateCents: 0 });
      }
      const item = items.get(row.id);
      item.lines.push({ position, code, ...(label !== null && { label }), tooth, feeCents, estimateCents,
        ...(authorizedCents !== null && { authorizedCents }) });
      item.feeCents += feeCents;
      item.estimateCents += estimateCents;
      if (authorizedCents !== null) item.authorizedCents = (item.authorizedCents ?? 0) + authorizedCents;
    }
    return [...items.values()];
  }

  // plan è il piano di cura letto dal chiamante; positions le voci da autorizzare.
  function create(patientId, { plan, positions, coverageId, date }, actor = 'Demo locale') {
    if (!plan || plan.status === 'declined') throw new ClaimError(404, 'Piano di cura non trovato.');
    if (!validDate(date)) throw new TypeError('Inserisci una data valida tra il 2000 e il 2099.');
    if (!Array.isArray(positions) || !positions.length || positions.length > 30 || new Set(positions).size !== positions.length
      || positions.some(position => !Number.isInteger(position) || position < 0 || position >= plan.lines.length)) {
      throw new TypeError('Scegli le voci del piano da preautorizzare.');
    }
    if (positions.some(position => plan.lines[position].completed)) throw new TypeError('Le voci eseguite non si preautorizzano.');
    const chosen = [...positions].sort((a, b) => a - b);
    return write(() => {
      const estimate = estimateLines(patientId, { date, lines: chosen.map(position => {
        const line = plan.lines[position];
        return { code: line.code, quantity: line.quantity, amountCents: line.totalCents };
      }) });
      const coverage = coverageId === undefined ? estimate.coverages.find(item => item.ordinal === 1)
        : estimate.coverages.find(item => item.coverageId === coverageId);
      if (!coverage) throw new ClaimError(409, 'Nessuna copertura valida del paziente alla data indicata.');
      const taken = new Set(openPositions.all(patientId, plan.id, coverage.coverageId).map(row => row.position));
      if (chosen.some(position => taken.has(position))) {
        throw new ClaimError(409, 'Una delle voci è già in una preautorizzazione aperta per questa copertura.');
      }
      const id = randomUUID();
      insert.run(id, patientId, coverage.coverageId, coverage.insurer, plan.id, plan.version, date, new Date().toISOString(), actor);
      const field = coverage.ordinal === 1 ? 'primaryCents' : 'secondaryCents';
      chosen.forEach((position, index) => {
        const line = plan.lines[position];
        insertLine.run(id, position, line.code, line.label ?? null, line.tooth, line.totalCents, estimate.lines[index][field]);
      });
      return id;
    });
  }

  // body: { version, action: send|receive|deny|cancel, date, note, authorized: [{ position, cents }] }
  function change(patientId, id, body) {
    const { version, action } = body ?? {};
    if (!Number.isSafeInteger(version) || version < 1 || !transitions.has(action)) throw new TypeError('Scegli un’azione valida per la preautorizzazione.');
    const date = body.date ?? null;
    if (action !== 'cancel' && !validDate(date)) throw new TypeError('Inserisci una data valida tra il 2000 e il 2099.');
    const note = readNote(body.note, action === 'deny');
    return write(() => {
      const current = list(patientId).find(item => item.id === id);
      if (!current) return 'missing';
      if (current.version !== version) return 'stale';
      const from = current.status;
      const [expected, to] = transitions.get(action);
      if (action === 'cancel' ? !cancellable.has(from) : expected !== from) return 'stale';
      if (action === 'receive') {
        const amounts = body.authorized;
        if (!Array.isArray(amounts) || amounts.length !== current.lines.length) throw new TypeError('Indica l’importo autorizzato per ogni voce.');
        const byPosition = new Map(current.lines.map(line => [line.position, line]));
        const seen = new Set();
        for (const entry of amounts) {
          const line = byPosition.get(entry?.position);
          if (!line || seen.has(entry.position) || !Number.isSafeInteger(entry.cents) || entry.cents < 0 || entry.cents > line.feeCents) {
            throw new TypeError('L’importo autorizzato va da 0 all’onorario della voce.');
          }
          seen.add(entry.position);
        }
        for (const entry of amounts) authorize.run(entry.cents, id, entry.position);
      }
      update.run(to, action === 'send' ? date : null, action === 'receive' || action === 'deny' ? date : null,
        action === 'cancel' && body.note === undefined ? current.note : note, patientId, id, version, from);
      return 'updated';
    });
  }

  return { list, create, change };
}
