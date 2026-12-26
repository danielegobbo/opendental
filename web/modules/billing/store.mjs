import { randomUUID } from 'node:crypto';
import { statementRecipientReader } from '../patients/households.mjs';
import { moneyLimits } from '../agenda/public/currency.mjs';
import { studioClock } from '../studio/clock.mjs';

// Estratti conto in serie (Billing e Collections del desktop): un estratto per nucleo, intestato al garante, scelto con
// filtri salvabili, con il sollecito adatto all'anzianità. Finché è da inviare si ricalcola; all'invio il contenuto si
// conserva identico per la ristampa.
export class BillingError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'BillingError';
    this.status = status;
  }
}

const fail = (status, message) => { throw new BillingError(status, message); };
const dayMs = 86_400_000;
const utcDay = date => Date.parse(date + 'T00:00:00Z');
const isDate = value => typeof value === 'string' && /^20\d\d-\d\d-\d\d$/.test(value) && Number.isFinite(utcDay(value))
  && new Date(utcDay(value)).toISOString().slice(0, 10) === value;
const addDays = (date, days) => new Date(utcDay(date) + days * dayMs).toISOString().slice(0, 10);
export const deliveryModes = ['print', 'email', 'sms'];
const ages = [0, 30, 60, 90];
const maxStatements = 1000;

function text(value, label, maximum) {
  const result = typeof value === 'string' ? value.trim() : value === undefined || value === null ? '' : null;
  if (result === null || result.length > maximum || /[\p{Cc}--[\n\t\r]]/v.test(result)) fail(400, `${label}: inserisci al massimo ${maximum} caratteri.`);
  return result;
}
const whole = (value, minimum, maximum, message) => Number.isInteger(value) && value >= minimum && value <= maximum ? value : fail(400, message);
const flag = (value, message = 'Filtri degli estratti conto non validi.') => typeof value === 'boolean' ? value : fail(400, message);

export const defaultSettings = {
  billingTypeIds: [], minAge: 0, minCents: 100, lastDays: 30, periodDays: 45, includeChanged: false, excludeInsurancePending: false,
  excludeBadAddress: true, excludeInactive: true, includeCredit: false, superFamilies: false, mode: 'patient', note: '',
  emailSubject: 'Estratto conto', emailBody: 'Gentile {nome},\necco l’estratto conto aggiornato al {data}.',
  smsBody: 'Gentile {nome}, il suo estratto conto è pronto. Contatti lo studio per riceverlo.',
};

export function fillTemplate(template, values) {
  return template.replace(/\{(nome|saldo|dovuto|data)\}/g, (_, key) => values[key]);
}

export function attachBilling(db, write, { statement, definitions }) {
  write(() => db.exec(`
    CREATE TABLE IF NOT EXISTS billing_statements (
      id TEXT PRIMARY KEY NOT NULL,
      payer_id TEXT NOT NULL REFERENCES patients(id),
      family_key TEXT NOT NULL,
      date_from TEXT NOT NULL,
      date_to TEXT NOT NULL CHECK (date_to >= date_from),
      mode TEXT NOT NULL CHECK (mode IN ('print', 'email', 'sms')),
      note TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL DEFAULT '',
      message_bold TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL DEFAULT '',
      intro TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      created_by TEXT NOT NULL,
      sent_at TEXT,
      sent_on TEXT,
      sent_by TEXT,
      outbound_id TEXT,
      content TEXT CHECK (content IS NULL OR json_valid(content)),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
      CHECK ((sent_at IS NULL) = (content IS NULL))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS billing_statements_sent ON billing_statements (sent_on);
    -- Senza vincolo unico: due membri uniti in una sola scheda restano due righe, lette una volta sola.
    CREATE TABLE IF NOT EXISTS billing_statement_members (
      statement_id TEXT NOT NULL REFERENCES billing_statements(id) ON DELETE CASCADE,
      patient_id TEXT NOT NULL REFERENCES patients(id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS billing_members_statement ON billing_statement_members (statement_id);
    CREATE INDEX IF NOT EXISTS billing_members_patient ON billing_statement_members (patient_id);
    CREATE TABLE IF NOT EXISTS billing_dunning (
      id TEXT PRIMARY KEY NOT NULL,
      billing_type_id TEXT NOT NULL DEFAULT '',
      min_age INTEGER NOT NULL CHECK (min_age IN (0, 30, 60, 90)),
      days_in_advance INTEGER NOT NULL DEFAULT 0 CHECK (days_in_advance BETWEEN 0 AND 30),
      insurance TEXT NOT NULL DEFAULT 'any' CHECK (insurance IN ('any', 'yes', 'no')),
      super_family INTEGER NOT NULL DEFAULT 0 CHECK (super_family IN (0, 1)),
      message TEXT NOT NULL DEFAULT '',
      message_bold TEXT NOT NULL DEFAULT '',
      email_subject TEXT NOT NULL DEFAULT '',
      email_body TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS billing_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      data TEXT NOT NULL CHECK (json_valid(data)),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
  `));
  const clock = studioClock(db);
  const recipientOf = statementRecipientReader(db);

  // Saldo di ogni paziente con il suo nucleo e, se inclusa nella fatturazione, la super famiglia.
  const balances = db.prepare(`SELECT p.id, m.household_id AS householdId, s.super_family_id AS superId, f.head_household_id AS headId,
      COALESCE((SELECT SUM(CASE e.kind WHEN 'payment' THEN -e.amount_cents ELSE e.amount_cents END) FROM account_entries e
        WHERE e.patient_id = p.id AND e.date <= ?), 0) AS cents
    FROM patients p LEFT JOIN patient_household_members m ON m.patient_id = p.id
    LEFT JOIN patient_super_family_households s ON s.household_id = m.household_id AND s.billing = 1
    LEFT JOIN patient_super_families f ON f.id = s.super_family_id
    WHERE EXISTS (SELECT 1 FROM account_entries e WHERE e.patient_id = p.id AND e.date <= ?)
    ORDER BY p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE, p.id`);
  const householdContact = db.prepare('SELECT contact_id AS id FROM patient_households WHERE id = ?');
  const inList = '(SELECT value FROM json_each($ids))';
  const reversedBy = "EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id AND r.date <= $date)";
  const openDebits = db.prepare(`SELECT e.date, e.amount_cents - COALESCE((SELECT SUM(a.amount_cents) FROM account_allocations a
      JOIN account_entries c ON c.id = a.payment_id WHERE a.debit_id = e.id AND c.date <= $date), 0) AS open
    FROM account_entries e WHERE e.patient_id IN ${inList} AND e.kind = 'debit' AND e.date <= $date AND e.reverses_id IS NULL AND NOT ${reversedBy}
    ORDER BY e.date, e.created_at, e.rowid`);
  const freeCredit = db.prepare(`SELECT COALESCE(SUM(e.amount_cents - COALESCE((SELECT SUM(a.amount_cents) FROM account_allocations a
      JOIN account_entries d ON d.id = a.debit_id WHERE a.payment_id = e.id AND d.date <= $date), 0)), 0) AS cents
    FROM account_entries e WHERE e.patient_id IN ${inList} AND e.kind = 'payment' AND e.date <= $date AND e.reverses_id IS NULL AND NOT ${reversedBy}`);
  const claims = db.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(estimate_cents), 0) AS cents FROM insurance_claims
    WHERE patient_id IN ${inList} AND status IN ('draft', 'sent')`);
  const lastActivity = db.prepare(`SELECT MAX(created_at) AS at FROM account_entries WHERE patient_id IN ${inList}`);
  const lastPayment = db.prepare(`SELECT MAX(e.date) AS date FROM account_entries e WHERE e.patient_id IN ${inList} AND e.kind = 'payment'
    AND e.subtype IS NULL AND e.reverses_id IS NULL AND NOT EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id)`);
  const lastSent = db.prepare(`SELECT m.patient_id AS id, MAX(s.sent_at) AS at FROM billing_statement_members m
    JOIN billing_statements s ON s.id = m.statement_id WHERE s.sent_at IS NOT NULL GROUP BY m.patient_id`);
  const lastBatch = db.prepare(`SELECT json_extract(j.value, '$.patient.id') AS id, MAX(b.created_at) AS at
    FROM account_statement_batches b, json_each(b.statements) j GROUP BY 1`);
  const waiting = db.prepare(`SELECT DISTINCT m.patient_id AS id FROM billing_statement_members m
    JOIN billing_statements s ON s.id = m.statement_id WHERE s.sent_at IS NULL`);
  const person = db.prepare(`SELECT p.id, p.first_name AS firstName, p.last_name AS lastName, COALESCE(p.phone, '') AS phone,
      COALESCE(r.email, '') AS email, COALESCE(r.address, '') AS address, COALESCE(r.postal_code, '') AS postalCode, COALESCE(r.city, '') AS city,
      COALESCE(r.country, '') AS country, COALESCE(r.billing_type_id, '') AS billingTypeId, COALESCE(r.preferred_contact_channel, '') AS channel,
      COALESCE(r.consent_email, '') AS consentEmail, COALESCE(r.consent_sms, '') AS consentSms, COALESCE(r.deceased_on, '') AS deceasedOn,
      COALESCE(r.inactive, 0) = 1 OR r.archived_at IS NOT NULL AS inactive
    FROM patients p LEFT JOIN patient_registration r ON r.patient_id = p.id WHERE p.id = ?`);

  const settingsRow = db.prepare('SELECT data, version FROM billing_settings WHERE id = 1');
  const saveSettingsRow = db.prepare(`INSERT INTO billing_settings (id, data) VALUES (1, ?)
    ON CONFLICT (id) DO UPDATE SET data = excluded.data, version = version + 1`);
  const dunningColumns = `id, billing_type_id AS billingTypeId, min_age AS minAge, days_in_advance AS daysInAdvance, insurance, super_family AS superFamily,
    message, message_bold AS messageBold, email_subject AS emailSubject, email_body AS emailBody, version`;
  // La prima regola adatta è la più specifica: tipo di fatturazione, poi anzianità, poi assicurazione.
  const dunningRows = db.prepare(`SELECT ${dunningColumns} FROM billing_dunning
    ORDER BY super_family DESC, billing_type_id = '', min_age - days_in_advance DESC, insurance = 'any', rowid DESC`);
  const insertDunning = db.prepare(`INSERT INTO billing_dunning (billing_type_id, min_age, days_in_advance, insurance, super_family, message, message_bold,
    email_subject, email_body, id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const updateDunning = db.prepare(`UPDATE billing_dunning SET billing_type_id = ?, min_age = ?, days_in_advance = ?, insurance = ?, super_family = ?, message = ?,
    message_bold = ?, email_subject = ?, email_body = ?, version = version + 1 WHERE id = ? AND version = ?`);
  const deleteDunning = db.prepare('DELETE FROM billing_dunning WHERE id = ? AND version = ?');

  const columns = `s.id, s.payer_id AS payerId, s.family_key AS "key", s.date_from AS "from", s.date_to AS "to", s.mode, s.note, s.message, s.message_bold AS messageBold,
    s.subject, s.intro, s.created_at AS createdAt, s.created_by AS createdBy, s.sent_at AS sentAt, s.sent_on AS sentOn, s.sent_by AS sentBy, s.version`;
  const byId = db.prepare(`SELECT ${columns}, s.content FROM billing_statements s WHERE s.id = ?`);
  const membersOf = db.prepare(`SELECT p.id, p.first_name AS firstName, p.last_name AS lastName FROM patients p
    WHERE p.id IN (SELECT patient_id FROM billing_statement_members WHERE statement_id = ?) ORDER BY p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE, p.id`);
  const unsentRows = db.prepare(`SELECT ${columns} FROM billing_statements s JOIN patients p ON p.id = s.payer_id WHERE s.sent_at IS NULL
    ORDER BY p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE, s.rowid`);
  const sentRows = db.prepare(`SELECT ${columns}, json_extract(s.content, '$.payer') AS payer, json_extract(s.content, '$.closingCents') AS closingCents,
      json_extract(s.content, '$.dueCents') AS dueCents, json_array_length(s.content, '$.members') AS memberCount, o.state AS delivery
    FROM billing_statements s LEFT JOIN outbound_messages o ON o.id = s.outbound_id
    WHERE s.sent_on BETWEEN ? AND ? ORDER BY s.sent_at DESC, s.rowid DESC LIMIT ${maxStatements}`);
  const insert = db.prepare(`INSERT INTO billing_statements (id, payer_id, family_key, date_from, date_to, mode, note, message, message_bold, subject, intro, created_at, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insertMember = db.prepare('INSERT INTO billing_statement_members (statement_id, patient_id) VALUES (?, ?)');
  const update = db.prepare(`UPDATE billing_statements SET date_from = ?, date_to = ?, mode = ?, note = ?, message = ?, message_bold = ?, subject = ?, intro = ?,
    version = version + 1 WHERE id = ? AND version = ? AND sent_at IS NULL`);
  const removeMembers = db.prepare('DELETE FROM billing_statement_members WHERE statement_id = ?');
  const remove = db.prepare('DELETE FROM billing_statements WHERE id = ? AND version = ? AND sent_at IS NULL');
  const markSent = db.prepare(`UPDATE billing_statements SET sent_at = ?, sent_on = ?, sent_by = ?, outbound_id = ?, content = ?, version = version + 1
    WHERE id = ? AND version = ? AND sent_at IS NULL`);

  function settings() {
    const row = settingsRow.get();
    return { ...defaultSettings, ...(row && JSON.parse(row.data)), version: row?.version ?? 0 };
  }

  function readFilters(body, current = settings()) {
    const value = { ...current, ...body };
    const message = 'Filtri degli estratti conto non validi.';
    if (!Array.isArray(value.billingTypeIds) || value.billingTypeIds.length > 100 || value.billingTypeIds.some(id => typeof id !== 'string' || id.length > 80)) fail(400, message);
    if (!ages.includes(value.minAge)) fail(400, message);
    if (!['patient', ...deliveryModes].includes(value.mode)) fail(400, 'Scegli come inviare gli estratti conto.');
    return {
      billingTypeIds: [...new Set(value.billingTypeIds)], minAge: value.minAge, mode: value.mode, note: text(value.note, 'Messaggio generale', 1000),
      minCents: whole(value.minCents, 0, moneyLimits(clock.currency()).price, 'Indica un saldo minimo valido.'),
      ...Object.fromEntries(['includeChanged', 'excludeInsurancePending', 'excludeBadAddress', 'excludeInactive', 'includeCredit', 'superFamilies']
        .map(key => [key, flag(value[key], message)])),
    };
  }
  function readPeriod(body) {
    const { from, to } = body;
    if (!isDate(from) || !isDate(to)) fail(400, 'Inserisci date valide per il periodo.');
    if (to < from) fail(400, 'La data finale precede quella iniziale.');
    if (to > clock.today()) fail(400, 'La data finale non può essere nel futuro.');
    return { from, to };
  }

  // Posizione di un gruppo di pazienti a una data: il credito libero copre prima gli addebiti più vecchi di tutto il nucleo.
  function position(memberIds, date) {
    const parameters = { $ids: JSON.stringify(memberIds), $date: date };
    const free = freeCredit.get(parameters).cents;
    let credit = free;
    let debits = 0;
    const aging = { days0to30: 0, days31to60: 0, days61to90: 0, days90plus: 0 };
    let oldestDays = null;
    for (const row of openDebits.all(parameters)) {
      debits += row.open;
      const applied = Math.min(Math.max(credit, 0), row.open);
      credit -= applied;
      const open = row.open - applied;
      if (open <= 0) continue;
      const age = Math.floor((utcDay(date) - utcDay(row.date)) / dayMs);
      oldestDays ??= age;
      aging[age <= 30 ? 'days0to30' : age <= 60 ? 'days31to60' : age <= 90 ? 'days61to90' : 'days90plus'] += open;
    }
    const insurance = claims.get({ $ids: parameters.$ids });
    const balanceCents = debits - free;
    return { balanceCents, aging, oldestDays, insuranceClaims: insurance.total, insuranceCents: insurance.cents, dueCents: balanceCents - insurance.cents };
  }

  function families(date, { superFamilies = false } = {}) {
    const groups = new Map();
    for (const row of balances.all(date, date)) {
      const isSuper = superFamilies && row.superId !== null;
      const key = isSuper ? 'super:' + row.superId : row.householdId ? 'household:' + row.householdId : 'patient:' + row.id;
      if (!groups.has(key)) groups.set(key, { key, isSuper, headId: isSuper ? row.headId : null, members: [], cents: 0 });
      const group = groups.get(key);
      group.members.push(row.id);
      group.cents += row.cents;
    }
    return [...groups.values()];
  }
  function lastStatements() {
    const last = new Map();
    for (const row of [...lastBatch.all(), ...lastSent.all()]) if (!last.has(row.id) || last.get(row.id) < row.at) last.set(row.id, row.at);
    return last;
  }
  const localDay = iso => clock.dateOfMinute(Math.floor(Date.parse(iso) / 60_000));
  function describe(group, date, last) {
    const contact = group.headId ? householdContact.get(group.headId)?.id : null;
    const recipient = recipientOf(contact ?? group.members[0], clock.today());
    const payer = { ...person.get(recipient?.id ?? group.members[0]) };
    payer.inactive = payer.inactive === 1;
    const lastAt = group.members.map(id => last.get(id)).filter(Boolean).sort().at(-1) ?? null;
    return { key: group.key, superFamily: group.isSuper, memberIds: group.members, memberCount: group.members.length, payer, ...position(group.members, date),
      lastAt, lastStatement: lastAt && localDay(lastAt) };
  }

  // Motivo di esclusione di un nucleo, oppure null: un solo motivo per nucleo, nell'ordine del desktop.
  function exclusion(family, filters, lastBefore, ready) {
    if (family.memberIds.some(id => ready.has(id))) return 'ready';
    if (family.balanceCents < 0) {
      if (!filters.includeCredit) return 'credit';
    } else {
      if (filters.excludeInsurancePending && family.insuranceClaims) return 'insurance';
      if (family.dueCents < Math.max(1, filters.minCents)) return 'minimum';
      if (filters.minAge && (family.oldestDays ?? 0) <= filters.minAge) return 'age';
    }
    if (filters.billingTypeIds.length && !filters.billingTypeIds.includes(family.payer.billingTypeId)) return 'type';
    if (filters.excludeInactive && family.payer.inactive) return 'inactive';
    if (filters.excludeBadAddress && !(family.payer.address && family.payer.postalCode && family.payer.city)) return 'address';
    if (family.lastStatement && family.lastStatement >= lastBefore) {
      const changed = filters.includeChanged && lastActivity.get({ $ids: JSON.stringify(family.memberIds) }).at > family.lastAt;
      if (!changed) return 'recent';
    }
    return null;
  }

  function select(body) {
    const filters = readFilters(body);
    const period = readPeriod(body);
    if (!isDate(body.lastBefore)) fail(400, 'Indica la data dell’ultimo estratto.');
    const last = lastStatements();
    const ready = new Set(waiting.all().map(row => row.id));
    const excluded = {};
    const found = [];
    for (const group of families(period.to, filters)) {
      if (!group.cents) continue;
      const family = describe(group, period.to, last);
      const reason = exclusion(family, filters, body.lastBefore, ready);
      if (reason) excluded[reason] = (excluded[reason] ?? 0) + 1;
      else found.push(family);
    }
    return { filters, period, families: found, excluded };
  }
  const publicPayer = ({ id, firstName, lastName, phone, billingTypeId }) => ({ id, firstName, lastName, phone, billingTypeId });
  const publicFamily = ({ payer, memberIds, lastAt, insuranceClaims, ...family }) => ({ ...family, payer: publicPayer(payer) });

  // «Secondo il paziente»: il canale preferito, se utilizzabile e senza un consenso negato; altrimenti la stampa.
  function modeFor(payer, mode) {
    if (mode !== 'patient') return mode;
    if (payer.deceasedOn || payer.inactive) return 'print';
    if (payer.channel === 'email' && payer.email && payer.consentEmail !== 'no') return 'email';
    if (payer.channel === 'sms' && payer.phone && payer.consentSms !== 'no') return 'sms';
    return 'print';
  }
  const listDunning = () => dunningRows.all().map(row => ({ ...row, superFamily: row.superFamily === 1 }));
  function dunningFor(family, rules) {
    if (family.balanceCents <= 0) return null;
    return rules.find(rule => rule.superFamily === family.superFamily && (!rule.billingTypeId || rule.billingTypeId === family.payer.billingTypeId)
      && (rule.minAge === 0 || (family.oldestDays ?? 0) > rule.minAge - rule.daysInAdvance)
      && (rule.insurance === 'any' || (rule.insurance === 'yes') === family.insuranceClaims > 0)) ?? null;
  }

  function insertStatement(family, { from, to }, filters, rules, saved, actor) {
    const mode = modeFor(family.payer, filters.mode);
    const rule = dunningFor(family, rules);
    const id = randomUUID();
    const subject = mode === 'email' ? rule?.emailSubject || saved.emailSubject : '';
    const intro = mode === 'email' ? rule?.emailBody || saved.emailBody : mode === 'sms' ? saved.smsBody : '';
    insert.run(id, family.payer.id, family.key, from, to, mode, filters.note, rule?.message ?? '', rule?.messageBold ?? '', subject, intro, new Date().toISOString(), actor);
    for (const member of family.memberIds) insertMember.run(id, member);
    return id;
  }

  function generate(body, actor) {
    if (!Array.isArray(body.keys) || !body.keys.length || body.keys.length > maxStatements || body.keys.some(key => typeof key !== 'string')) fail(400, 'Scegli almeno un conto.');
    return write(() => {
      const { filters, period, families: found } = select(body);
      const keys = new Set(body.keys);
      const chosen = found.filter(family => keys.has(family.key));
      if (chosen.length !== keys.size) fail(409, 'L’elenco dei conti è cambiato. Ripeti la ricerca.');
      const saved = settings();
      const rules = listDunning();
      return chosen.map(family => insertStatement(family, period, filters, rules, saved, actor));
    });
  }

  function content(row) {
    const { payer: _payer, ...item } = row;
    const current = person.get(item.payerId);
    const members = membersOf.all(item.id).map(member => ({ patient: { ...member }, statement: statement(member.id, { from: item.from, to: item.to, exact: true }) }));
    const shown = members.filter(member => member.statement.entries.length || member.statement.openingCents !== '0');
    const total = key => members.reduce((sum, member) => sum + Number(member.statement[key]), 0);
    const { aging, insuranceCents, balanceCents, dueCents } = position(members.map(member => member.patient.id), item.to);
    return { id: item.id, from: item.from, to: item.to, mode: item.mode, note: item.note, message: item.message, messageBold: item.messageBold, subject: item.subject, intro: item.intro,
      payer: { id: current.id, firstName: current.firstName, lastName: current.lastName, address: current.address, postalCode: current.postalCode, city: current.city, country: current.country },
      superFamily: item.key.startsWith('super:'), members: shown.length ? shown : members,
      openingCents: total('openingCents'), chargesCents: total('chargesCents'), creditsCents: total('creditsCents'), closingCents: balanceCents, aging, insuranceCents, dueCents };
  }
  function find(id) {
    return byId.get(id) ?? fail(404, 'Estratto conto non trovato.');
  }
  function get(id) {
    const row = find(id);
    const { content: saved, key: _key, ...item } = row;
    return { ...item, content: saved ? JSON.parse(saved) : content(row) };
  }

  return {
    settings,
    saveSettings(body) {
      const filters = readFilters(body);
      const texts = {
        emailSubject: text(body.emailSubject, 'Oggetto dell’e-mail', 150) || defaultSettings.emailSubject,
        emailBody: text(body.emailBody, 'Testo dell’e-mail', 2000) || defaultSettings.emailBody,
        smsBody: text(body.smsBody, 'Testo dell’SMS', 300) || defaultSettings.smsBody,
      };
      const days = { lastDays: whole(body.lastDays, 0, 366, 'Indica i giorni dall’ultimo estratto, da 0 a 366.'),
        periodDays: whole(body.periodDays, 1, 366, 'Indica i giorni del periodo, da 1 a 366.') };
      return write(() => {
        if (settings().version !== body.version) fail(409, 'Le impostazioni sono cambiate. Aggiorna la pagina e riprova.');
        saveSettingsRow.run(JSON.stringify({ ...filters, ...texts, ...days }));
        return settings();
      });
    },
    dunning: {
      list: listDunning,
      save(id, body) {
        const { billingTypeId = '', minAge, daysInAdvance = 0, insurance = 'any', superFamily = false } = body;
        if (!ages.includes(minAge) || !['any', 'yes', 'no'].includes(insurance)) fail(400, 'Regola di sollecito non valida.');
        whole(daysInAdvance, 0, 30, 'I giorni di anticipo vanno da 0 a 30.');
        flag(superFamily, 'Regola di sollecito non valida.');
        const values = [text(body.message, 'Messaggio', 1000), text(body.messageBold, 'Messaggio in evidenza', 500), text(body.emailSubject, 'Oggetto dell’e-mail', 150), text(body.emailBody, 'Testo dell’e-mail', 2000)];
        if (values.every(value => !value)) fail(400, 'Scrivi almeno un messaggio.');
        return write(() => {
          const before = id && listDunning().find(rule => rule.id === id);
          if (billingTypeId !== '' && billingTypeId !== before?.billingTypeId && !definitions.isActive('billing-type', billingTypeId)) fail(400, 'Scegli un tipo di fatturazione disponibile.');
          const fields = [billingTypeId, minAge, minAge ? daysInAdvance : 0, insurance, Number(superFamily), ...values];
          if (!id) insertDunning.run(...fields, randomUUID());
          else if (!updateDunning.run(...fields, id, body.version ?? null).changes) fail(409, 'Il sollecito è cambiato. Aggiorna la pagina e riprova.');
          return listDunning();
        });
      },
      remove: (id, version) => write(() => {
        if (!deleteDunning.run(id, version ?? null).changes) fail(409, 'Il sollecito è cambiato. Aggiorna la pagina e riprova.');
        return listDunning();
      }),
    },
    preview(body) {
      const { families: found, excluded } = select(body);
      return { families: found.slice(0, maxStatements).map(publicFamily), total: found.length, excluded };
    },
    generate,
    // Da inviare: importi ricalcolati ora, con il saldo di oggi quando la data finale è passata.
    unsent() {
      const today = clock.today();
      const last = lastStatements();
      return unsentRows.all().map(row => {
        const members = membersOf.all(row.id).map(member => ({ ...member }));
        const ids = members.map(member => member.id);
        const { balanceCents, insuranceCents, dueCents, aging } = position(ids, row.to);
        const lastAt = ids.map(id => last.get(id)).filter(Boolean).sort().at(-1);
        const { intro: _intro, key: _key, ...item } = row;
        return { ...item, payer: publicPayer(person.get(row.payerId)), members, balanceCents, insuranceCents, dueCents, aging,
          currentCents: row.to === today ? balanceCents : position(ids, today).balanceCents, lastStatement: lastAt ? localDay(lastAt) : null };
      });
    },
    sent({ from, to }) {
      if (!isDate(from) || !isDate(to) || to < from) fail(400, 'Inserisci date valide per il periodo.');
      return sentRows.all(from, to).map(({ payer, intro: _intro, key: _key, ...row }) => {
        const { id, firstName, lastName } = JSON.parse(payer);
        return { ...row, payer: { id, firstName, lastName } };
      });
    },
    get,
    update(id, body) {
      const period = readPeriod(body);
      if (!deliveryModes.includes(body.mode)) fail(400, 'Scegli come inviare gli estratti conto.');
      const values = [text(body.note, 'Messaggio generale', 1000), text(body.message, 'Messaggio', 1000), text(body.messageBold, 'Messaggio in evidenza', 500)];
      const subject = text(body.subject, 'Oggetto dell’e-mail', 150);
      const intro = text(body.intro, body.mode === 'sms' ? 'Testo dell’SMS' : 'Testo dell’e-mail', body.mode === 'sms' ? 300 : 2000);
      return write(() => {
        const row = find(id);
        if (row.sentAt) fail(409, 'L’estratto conto è già stato inviato.');
        const saved = settings();
        // Cambiando canale il testo di quello precedente non va bene: vale il testo predefinito del nuovo.
        const changed = row.mode !== body.mode && intro === row.intro;
        const fill = body.mode === 'print' ? ['', ''] : body.mode === 'sms' ? ['', (!changed && intro) || saved.smsBody]
          : [subject || saved.emailSubject, (!changed && intro) || saved.emailBody];
        if (!update.run(period.from, period.to, body.mode, ...values, ...fill, id, body.version ?? null).changes) fail(409, 'L’estratto conto è cambiato. Aggiorna l’elenco e riprova.');
        return get(id);
      });
    },
    remove: (id, version) => write(() => {
      const row = find(id);
      if (row.sentAt) fail(409, 'L’estratto conto è già stato inviato.');
      if (row.version !== version) fail(409, 'L’estratto conto è cambiato. Aggiorna l’elenco e riprova.');
      removeMembers.run(id);
      remove.run(id, version);
    }),
    // Invio di un estratto: `deliver(contenuto)` accoda il messaggio e ne restituisce l'id (null per la stampa), nella stessa transazione.
    send(id, version, deliver, actor, now = new Date()) {
      return write(() => {
        const row = find(id);
        if (row.sentAt) fail(409, 'L’estratto conto è già stato inviato.');
        if (row.version !== version) fail(409, 'L’estratto conto è cambiato. Aggiorna l’elenco e riprova.');
        const value = content(row);
        const today = position(membersOf.all(id).map(member => member.id), clock.today()).balanceCents;
        // Il conto si è chiuso dopo la preparazione: un sollecito a chi ha già pagato non parte.
        if (today === 0 || today < 0 && (value.closingCents >= 0 || value.message || value.messageBold)) fail(409, 'Il conto è stato saldato: elimina l’estratto.');
        const outboundId = deliver(value);
        const frozen = { ...value, sentAt: now.toISOString() };
        markSent.run(frozen.sentAt, clock.today(), actor, outboundId, JSON.stringify(frozen), id, version);
        return frozen;
      });
    },
    // Crediti per nominativo: nuclei con un saldo a debito oggi, dal più vecchio.
    collections({ minAge = 0, billingTypeId = '', query = '' } = {}) {
      if (!ages.includes(minAge) || typeof query !== 'string' || query.length > 120) fail(400, 'Filtri dei crediti non validi.');
      const today = clock.today();
      const last = lastStatements();
      const ready = new Set(waiting.all().map(row => row.id));
      const fold = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
      const term = fold(query.trim());
      const rows = [];
      for (const group of families(today)) {
        if (group.cents <= 0) continue;
        const family = describe(group, today, last);
        if (minAge && (family.oldestDays ?? 0) <= minAge) continue;
        if (billingTypeId && family.payer.billingTypeId !== billingTypeId) continue;
        if (term && !fold(family.payer.lastName + ' ' + family.payer.firstName + ' ' + family.payer.lastName).includes(term)) continue;
        rows.push({ ...publicFamily(family), lastPayment: lastPayment.get({ $ids: JSON.stringify(group.members) }).date, ready: group.members.some(id => ready.has(id)) });
      }
      rows.sort((left, right) => right.oldestDays - left.oldestDays || right.balanceCents - left.balanceCents);
      const sum = read => rows.reduce((total, row) => total + read(row), 0);
      return { rows: rows.slice(0, 500), total: rows.length, totals: { balanceCents: sum(row => row.balanceCents), insuranceCents: sum(row => row.insuranceCents),
        aging: Object.fromEntries(['days0to30', 'days31to60', 'days61to90', 'days90plus'].map(key => [key, sum(row => row.aging[key])])) } };
    },
    // Dai crediti: un estratto per i nuclei scelti, senza applicare gli altri filtri.
    prepare(keys, actor) {
      if (!Array.isArray(keys) || !keys.length || keys.length > maxStatements || keys.some(key => typeof key !== 'string')) fail(400, 'Scegli almeno un conto.');
      return write(() => {
        const today = clock.today();
        const saved = settings();
        const rules = listDunning();
        const last = lastStatements();
        const ready = new Set(waiting.all().map(row => row.id));
        const wanted = new Set(keys);
        const groups = families(today).filter(group => wanted.has(group.key) && group.cents > 0);
        if (groups.length !== wanted.size) fail(409, 'L’elenco dei conti è cambiato. Ripeti la ricerca.');
        if (groups.some(group => group.members.some(id => ready.has(id)))) fail(409, 'Un conto scelto ha già un estratto da inviare.');
        return groups.map(group => insertStatement(describe(group, today, last), { from: addDays(today, -saved.periodDays), to: today }, { mode: saved.mode, note: saved.note }, rules, saved, actor));
      });
    },
  };
}
