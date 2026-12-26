import { randomUUID } from 'node:crypto';
import { defaultCurrency as standardCurrency, isCurrency } from '../agenda/public/currency.mjs';
import { isTimeZone } from '../agenda/public/studio-zone.mjs';
import { studioClock } from './clock.mjs';
import { attachDefinitions } from './definitions.mjs';
import { attachStudioProfile } from './profile.mjs';
import { attachAgendaSettings } from './agenda-settings.mjs';

// Configurazione dello studio: poltrone, tipi di appuntamento, fuso orario e data di blocco contabile.
export class StudioError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const legacyOperatories = ['chair-a', 'chair-b', 'chair-c'];
const maxOperatories = 30;
const maxTypes = 60;
const colorPattern = /^#[0-9a-f]{6}$/;

function name(value, label, maximum) {
  const result = typeof value === 'string' ? value.trim() : '';
  if (result.length > maximum || /[\p{Cc}\p{Bidi_Control}]/u.test(result)) {
    throw new TypeError(`${label}: massimo ${maximum} caratteri senza caratteri di controllo.`);
  }
  return result;
}

function version(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new TypeError('Versione non valida. Aggiorna l’elenco e riprova.');
  return value;
}

function requireDate(value) {
  if (typeof value !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(value)
    || new Date(Date.parse(value + 'T00:00:00Z')).toISOString().slice(0, 10) !== value) {
    throw new TypeError('Inserisci una data valida tra il 2000 e il 2099.');
  }
  return value;
}

// Orari di apertura: sette giorni da lunedì a domenica, ciascuno chiuso (null) oppure { start, end } in minuti locali.
export const defaultOpeningHours = Array.from({ length: 7 }, () => ({ start: 480, end: 1080 }));

export function readOpeningHours(value) {
  if (!Array.isArray(value) || value.length !== 7) throw new TypeError('Indica gli orari di apertura per i sette giorni della settimana.');
  return value.map(day => {
    if (day === null) return null;
    const { start, end } = day ?? {};
    if (![start, end].every(minute => Number.isInteger(minute) && minute % 5 === 0) || start < 0 || end > 1440 || end <= start) {
      throw new TypeError('Orari di apertura non validi: apertura prima della chiusura, a passi di 5 minuti.');
    }
    return { start, end };
  });
}

function storedHours(text) {
  if (!text) return defaultOpeningHours.map(day => ({ ...day }));
  try {
    return readOpeningHours(JSON.parse(text));
  } catch {
    return defaultOpeningHours.map(day => ({ ...day }));
  }
}

// Giorno della settimana di una data AAAA-MM-GG: 0 = lunedì, 6 = domenica.
export function weekdayIndex(date) {
  return (new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7;
}

// Prezzi e obiettivi configurati: si rivedono a mano e non impediscono di cambiare valuta.
const configuredAmounts = new Set(['account_procedure_prices', 'account_procedure_revisions', 'fee_schedule_prices',
  'insurance_carrier_tariffs', 'agenda_providers']);

/** Vero se l'archivio contiene già importi (movimenti, piani, pratiche, ordini…): cambiando valuta diventerebbero sbagliati. */
export function hasAmounts(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map(row => row.name);
  if (tables.includes('patient_field_values') && db.prepare(`SELECT 1 FROM patient_field_values v JOIN patient_field_defs d ON d.id = v.field_id
    WHERE d.type = 'currency' LIMIT 1`).get()) return true;
  return tables.filter(name => !configuredAmounts.has(name)).some(name => {
    const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all(name).map(column => column.name).filter(column => column.endsWith('_cents'));
    return columns.length > 0 && Boolean(db.prepare(`SELECT 1 FROM ${name} WHERE ${columns.map(column => `COALESCE(${column}, 0) <> 0`).join(' OR ')} LIMIT 1`).get());
  });
}

export function attachStudio(db, { write, defaultTimeZone = 'Europe/Rome', defaultCurrency = standardCurrency } = {}) {
  if (!isCurrency(defaultCurrency)) throw new TypeError('La valuta iniziale dello studio non è tra quelle disponibili.');
  const transaction = write ?? (operation => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  });
  const initialZone = isTimeZone(defaultTimeZone) ? defaultTimeZone : 'Europe/Rome';
  db.exec(`
    CREATE TABLE IF NOT EXISTS studio_operatories (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 999),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS studio_appointment_types (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      minutes INTEGER NOT NULL CHECK (minutes BETWEEN 5 AND 540 AND minutes % 5 = 0),
      color TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS studio_appointment_fields (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('text', 'list', 'boolean')),
      choices TEXT NOT NULL DEFAULT '[]',
      position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 999),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS studio_appointment_fields_name
      ON studio_appointment_fields (name COLLATE NOCASE);
    CREATE TABLE IF NOT EXISTS studio_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      time_zone TEXT NOT NULL,
      lock_date TEXT,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
  `);
  transaction(() => {
    // Le tre poltrone storiche restano con gli stessi identificativi, così appuntamenti e viste salvate non cambiano.
    if (!db.prepare('SELECT 1 FROM studio_operatories LIMIT 1').get()) {
      const seed = db.prepare('INSERT INTO studio_operatories (id, position) VALUES (?, ?)');
      legacyOperatories.forEach((id, index) => seed.run(id, index + 1));
    }
    // La valuta iniziale vale solo per un archivio nuovo: quelli esistenti contengono importi in euro.
    if (!db.prepare('PRAGMA table_info(studio_settings)').all().some(column => column.name === 'currency')) {
      db.exec("ALTER TABLE studio_settings ADD COLUMN currency TEXT NOT NULL DEFAULT 'EUR'");
    }
    db.prepare('INSERT INTO studio_settings (id, time_zone, currency) VALUES (1, ?, ?) ON CONFLICT (id) DO NOTHING').run(initialZone, hasAmounts(db) ? standardCurrency : defaultCurrency);
    // Orari di apertura per giorno della settimana (lunedì-domenica), JSON; vuoto = valori predefiniti.
    // Schema del tipo (G02): minuti dell'assistente all'inizio e alla fine e prestazioni proposte al completamento (JSON).
    if (!db.prepare('PRAGMA table_info(studio_appointment_types)').all().some(column => column.name === 'procedure_codes')) {
      db.exec('ALTER TABLE studio_appointment_types ADD COLUMN assistant_before INTEGER NOT NULL DEFAULT 0');
      db.exec('ALTER TABLE studio_appointment_types ADD COLUMN assistant_after INTEGER NOT NULL DEFAULT 0');
      db.exec("ALTER TABLE studio_appointment_types ADD COLUMN procedure_codes TEXT NOT NULL DEFAULT '[]'");
    }
    // Operatore e igienista predefiniti della poltrona (G01): proposti alla prenotazione su quella poltrona.
    if (!db.prepare('PRAGMA table_info(studio_operatories)').all().some(column => column.name === 'provider_id')) {
      db.exec('ALTER TABLE studio_operatories ADD COLUMN provider_id TEXT');
      db.exec('ALTER TABLE studio_operatories ADD COLUMN hygienist_id TEXT');
    }
    if (!db.prepare('PRAGMA table_info(studio_settings)').all().some(column => column.name === 'opening_hours')) {
      db.exec("ALTER TABLE studio_settings ADD COLUMN opening_hours TEXT NOT NULL DEFAULT ''");
    }
  });

  const operatoryFields = 'id, name, position, active, version, provider_id AS providerId, hygienist_id AS hygienistId';
  const readOperatories = db.prepare(`SELECT ${operatoryFields} FROM studio_operatories
    WHERE (? = 1 OR active = 1) ORDER BY position, rowid`);
  const operatoryById = db.prepare(`SELECT ${operatoryFields} FROM studio_operatories WHERE id = ?`);
  const operatoryCount = db.prepare('SELECT COUNT(*) AS total, COALESCE(SUM(active), 0) AS active FROM studio_operatories');
  const insertOperatory = db.prepare('INSERT INTO studio_operatories (id, name, position, provider_id, hygienist_id) VALUES (?, ?, ?, ?, ?)');
  const updateOperatory = db.prepare(`UPDATE studio_operatories SET name = ?, position = ?, active = ?, provider_id = ?, hygienist_id = ?,
    version = version + 1 WHERE id = ? AND version = ?`);
  // Gli operatori sono dell'Agenda (collegata dopo lo studio): si leggono quando servono.
  let providerRole;
  const roleOf = id => {
    providerRole ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agenda_providers'").get()
      ? db.prepare('SELECT role, active FROM agenda_providers WHERE id = ?') : null;
    return providerRole?.get(id);
  };
  // Persona predefinita: undefined mantiene quella salvata, null la toglie; dev'essere attiva e del ruolo giusto.
  const defaultPerson = (value, current, roles, message) => {
    if (value === undefined) return current ?? null;
    if (value === null || value === '') return null;
    const person = typeof value === 'string' ? roleOf(value) : undefined;
    if (!person || (value !== current && !person.active) || !roles.includes(person.role)) throw new TypeError(message);
    return value;
  };
  const sameOperatoryName = db.prepare(`SELECT 1 FROM studio_operatories WHERE name <> '' AND name = ? COLLATE NOCASE AND id <> ? AND active = 1`);
  // Le prenotazioni future impediscono di disattivare una poltrona: vanno prima spostate.
  let futureOnChair;
  const hasFutureBookings = id => {
    futureOnChair ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'appointments'").get()
      ? db.prepare(`SELECT 1 FROM appointments WHERE operatory_id = ? AND status = 'scheduled' AND completed_at IS NULL
        AND start_minute + length(pattern) * 5 > ? LIMIT 1`)
      : null;
    return Boolean(futureOnChair?.get(id, Math.floor(Date.now() / 60_000)));
  };

  const operatories = {
    list({ includeInactive = false } = {}) {
      return readOperatories.all(Number(includeInactive)).map(({ active, ...row }) => ({ ...row, active: active === 1 }));
    },
    ids: () => readOperatories.all(0).map(row => row.id),
    has: id => typeof id === 'string' && Boolean(operatoryById.get(id)),
    save(body) {
      if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati della poltrona.');
      const label = name(body.name, 'Nome della poltrona', 40);
      const position = body.position;
      if (!Number.isInteger(position) || position < 1 || position > 999) throw new TypeError('Indica un ordine da 1 a 999.');
      return transaction(() => {
        if (label && sameOperatoryName.get(label, body.id ?? '')) throw new StudioError(409, 'Esiste già una poltrona attiva con questo nome.');
        if (body.id === undefined) {
          // Il limite conta le poltrone attive; le disattivate restano per lo storico, fino a un massimo complessivo.
          const count = operatoryCount.get();
          if (count.active >= maxOperatories || count.total >= maxOperatories * 4) {
            throw new StudioError(409, `Puoi configurare al massimo ${maxOperatories} poltrone.`);
          }
          const id = 'chair-' + randomUUID().slice(0, 8);
          insertOperatory.run(id, label, position,
            defaultPerson(body.providerId, null, ['dentist', 'hygienist'], 'Scegli un operatore attivo (dentista o igienista) come predefinito della poltrona.'),
            defaultPerson(body.hygienistId, null, ['hygienist'], 'Scegli un igienista attivo come predefinito della poltrona.'));
          return id;
        }
        const existing = operatoryById.get(body.id);
        if (!existing) throw new StudioError(404, 'Poltrona non trovata.');
        const active = body.active ?? existing.active === 1;
        if (typeof active !== 'boolean') throw new TypeError('Stato della poltrona non valido.');
        if (active && existing.active === 0 && operatoryCount.get().active >= maxOperatories) {
          throw new StudioError(409, `Puoi configurare al massimo ${maxOperatories} poltrone.`);
        }
        if (!active && existing.active === 1) {
          if (readOperatories.all(0).length <= 1) throw new StudioError(409, 'Serve almeno una poltrona attiva.');
          if (hasFutureBookings(body.id)) throw new StudioError(409, 'La poltrona ha appuntamenti futuri: spostali prima di disattivarla.');
        }
        const providerId = defaultPerson(body.providerId, existing.providerId, ['dentist', 'hygienist'],
          'Scegli un operatore attivo (dentista o igienista) come predefinito della poltrona.');
        const hygienistId = defaultPerson(body.hygienistId, existing.hygienistId, ['hygienist'],
          'Scegli un igienista attivo come predefinito della poltrona.');
        if (!updateOperatory.run(label, position, Number(active), providerId, hygienistId, body.id, version(body.version)).changes) {
          throw new StudioError(409, 'La poltrona è cambiata. Aggiorna l’elenco e riprova.');
        }
        return body.id;
      });
    },
  };

  const typeFields = `id, name, minutes, color, active, version, assistant_before AS assistantBefore, assistant_after AS assistantAfter,
    procedure_codes AS procedureCodes`;
  const readTypes = db.prepare(`SELECT ${typeFields} FROM studio_appointment_types
    WHERE (? = 1 OR active = 1) ORDER BY active DESC, name COLLATE NOCASE`);
  const typeById = db.prepare(`SELECT ${typeFields} FROM studio_appointment_types WHERE id = ?`);
  const publicType = ({ active, procedureCodes, ...row }) => ({ ...row, active: active === 1, procedureCodes: JSON.parse(procedureCodes) });
  // Schema e prestazioni del tipo: undefined mantiene i valori salvati.
  function typeSchema(body, minutes, existing) {
    const before = body.assistantBefore ?? existing?.assistantBefore ?? 0;
    const after = body.assistantAfter ?? existing?.assistantAfter ?? 0;
    if (![before, after].every(value => Number.isInteger(value) && value >= 0 && value % 5 === 0) || before + after >= minutes) {
      throw new TypeError('I minuti dell’assistente sono multipli di 5 e lasciano almeno 5 minuti all’operatore.');
    }
    const codes = body.procedureCodes ?? (existing ? JSON.parse(existing.procedureCodes) : []);
    if (!Array.isArray(codes) || codes.length > 10
      || codes.some(code => typeof code !== 'string' || !/^[\p{L}\p{N}._-]{1,20}$/u.test(code))) {
      throw new TypeError('Indica al massimo 10 codici di prestazione validi.');
    }
    return [before, after, JSON.stringify([...new Set(codes)])];
  }
  const typeCount = db.prepare('SELECT COUNT(*) AS total FROM studio_appointment_types');
  const sameTypeName = db.prepare('SELECT 1 FROM studio_appointment_types WHERE name = ? COLLATE NOCASE AND id <> ? AND active = 1');
  const insertType = db.prepare(`INSERT INTO studio_appointment_types (id, name, minutes, color, assistant_before, assistant_after, procedure_codes)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const updateType = db.prepare(`UPDATE studio_appointment_types SET name = ?, minutes = ?, color = ?, active = ?,
    assistant_before = ?, assistant_after = ?, procedure_codes = ?, version = version + 1 WHERE id = ? AND version = ?`);

  const appointmentTypes = {
    list({ includeInactive = false } = {}) {
      return readTypes.all(Number(includeInactive)).map(publicType);
    },
    get(id) {
      const row = typeof id === 'string' ? typeById.get(id) : undefined;
      return row ? publicType(row) : null;
    },
    save(body) {
      if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati del tipo di appuntamento.');
      const label = name(body.name, 'Nome del tipo', 60);
      if (!label) throw new TypeError('Inserisci il nome del tipo di appuntamento.');
      const { minutes } = body;
      if (!Number.isInteger(minutes) || minutes < 5 || minutes > 540 || minutes % 5 !== 0) {
        throw new TypeError('Indica una durata da 5 a 540 minuti, a passi di 5.');
      }
      const color = typeof body.color === 'string' ? body.color.toLowerCase() : '';
      if (!colorPattern.test(color)) throw new TypeError('Scegli un colore valido.');
      return transaction(() => {
        if (sameTypeName.get(label, body.id ?? '')) throw new StudioError(409, 'Esiste già un tipo attivo con questo nome.');
        if (body.id === undefined) {
          if (typeCount.get().total >= maxTypes) throw new StudioError(409, `Puoi configurare al massimo ${maxTypes} tipi di appuntamento.`);
          const id = randomUUID();
          insertType.run(id, label, minutes, color, ...typeSchema(body, minutes));
          return id;
        }
        const existing = typeById.get(body.id);
        if (!existing) throw new StudioError(404, 'Tipo di appuntamento non trovato.');
        const active = body.active ?? existing.active === 1;
        if (typeof active !== 'boolean') throw new TypeError('Stato del tipo non valido.');
        if (!updateType.run(label, minutes, color, Number(active), ...typeSchema(body, minutes, existing), body.id, version(body.version)).changes) {
          throw new StudioError(409, 'Il tipo di appuntamento è cambiato. Aggiorna l’elenco e riprova.');
        }
        return body.id;
      });
    },
  };

  const fieldFields = 'id, name, type, choices, position, active, version';
  const readFields = db.prepare(`SELECT ${fieldFields} FROM studio_appointment_fields
    WHERE (? = 1 OR active = 1) ORDER BY position, name COLLATE NOCASE, rowid`);
  const fieldById = db.prepare(`SELECT ${fieldFields} FROM studio_appointment_fields WHERE id = ?`);
  const publicField = ({ active, choices, ...row }) => ({ ...row, active: active === 1, choices: JSON.parse(choices) });
  const sameFieldName = db.prepare('SELECT 1 FROM studio_appointment_fields WHERE name = ? COLLATE NOCASE AND id <> ?');
  const insertField = db.prepare(`INSERT INTO studio_appointment_fields (id, name, type, choices, position)
    VALUES (?, ?, ?, ?, ?)`);
  const updateField = db.prepare(`UPDATE studio_appointment_fields SET name = ?, type = ?, choices = ?, position = ?, active = ?,
    version = version + 1 WHERE id = ? AND version = ?`);
  // Scelte di un campo elenco: da 1 a 50 voci distinte, senza caratteri di controllo. Per testo e sì/no restano vuote.
  function fieldChoices(type, value, existing) {
    if (type !== 'list') return '[]';
    const rawChoices = value ?? (existing ? JSON.parse(existing.choices) : []);
    if (!Array.isArray(rawChoices) || rawChoices.length === 0) throw new TypeError('Indica almeno una scelta per il campo elenco.');
    if (rawChoices.length > 50) throw new TypeError('Indica al massimo 50 scelte per il campo elenco.');
    const choices = [];
    for (const item of rawChoices) {
      const choice = typeof item === 'string' ? item.trim() : '';
      if (!choice || choice.length > 100 || /[\p{Cc}\p{Bidi_Control}]/u.test(choice)) {
        throw new TypeError('Le scelte del campo elenco devono essere testi da 1 a 100 caratteri senza caratteri di controllo.');
      }
      if (!choices.includes(choice)) choices.push(choice);
    }
    return JSON.stringify(choices);
  }
  const appointmentFields = {
    list({ includeInactive = false } = {}) {
      return readFields.all(Number(includeInactive)).map(publicField);
    },
    get(id) {
      const row = typeof id === 'string' ? fieldById.get(id) : undefined;
      return row ? publicField(row) : null;
    },
    save(body) {
      if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati del campo aggiuntivo.');
      const label = name(body.name, 'Nome del campo', 100);
      if (!label) throw new TypeError('Inserisci il nome del campo aggiuntivo.');
      const { position } = body;
      if (!Number.isInteger(position) || position < 1 || position > 999) throw new TypeError('Indica un ordine da 1 a 999.');
      return transaction(() => {
        if (sameFieldName.get(label, body.id ?? '')) throw new StudioError(409, 'Esiste già un campo aggiuntivo con questo nome.');
        if (body.id === undefined) {
          const type = body.type;
          if (!['text', 'list', 'boolean'].includes(type)) throw new TypeError('Tipo di campo aggiuntivo non valido.');
          const id = randomUUID();
          insertField.run(id, label, type, fieldChoices(type, body.choices), position);
          return id;
        }
        const existing = fieldById.get(body.id);
        if (!existing) throw new StudioError(404, 'Campo aggiuntivo non trovato.');
        const type = body.type ?? existing.type;
        if (!['text', 'list', 'boolean'].includes(type)) throw new TypeError('Tipo di campo aggiuntivo non valido.');
        const active = body.active ?? existing.active === 1;
        if (typeof active !== 'boolean') throw new TypeError('Stato del campo aggiuntivo non valido.');
        if (!updateField.run(label, type, fieldChoices(type, body.choices, existing), position, Number(active), body.id, version(body.version)).changes) {
          throw new StudioError(409, 'Il campo aggiuntivo è cambiato. Aggiorna l’elenco e riprova.');
        }
        return body.id;
      });
    },
  };

  const readSettings = db.prepare(`SELECT time_zone AS timeZone, lock_date AS lockDate, opening_hours AS openingHours, currency, version
    FROM studio_settings WHERE id = 1`);
  const updateSettings = db.prepare(`UPDATE studio_settings SET time_zone = ?, lock_date = ?, opening_hours = ?, currency = ?, version = version + 1
    WHERE id = 1 AND version = ?`);
  const settings = {
    get() {
      const { lockDate, openingHours, ...row } = readSettings.get();
      return { ...row, ...(lockDate !== null && { lockDate }), openingHours: storedHours(openingHours) };
    },
    lockDate: () => readSettings.get().lockDate,
    // Con importi già registrati la valuta non si cambia: gli importi non si convertono.
    currencyLocked: () => hasAmounts(db),
    save(body, { today = studioClock(db).today() } = {}) {
      if (!body || typeof body !== 'object') throw new TypeError('Inserisci le impostazioni dello studio.');
      if (!isTimeZone(body.timeZone)) throw new TypeError('Indica un fuso orario IANA valido, per esempio Europe/Rome.');
      const lockDate = body.lockDate ?? null;
      if (lockDate !== null) {
        requireDate(lockDate);
        if (lockDate >= today) throw new TypeError('La data di blocco deve precedere la data odierna.');
      }
      const hours = body.openingHours === undefined ? readSettings.get().openingHours : JSON.stringify(readOpeningHours(body.openingHours));
      const save = () => {
        const { currency: current } = readSettings.get();
        const currency = body.currency ?? current;
        if (!isCurrency(currency)) throw new TypeError('Scegli una valuta tra quelle disponibili.');
        const expected = version(body.version);
        if (currency !== current && hasAmounts(db)) {
          throw new StudioError(409, 'La valuta non si può cambiare: l’archivio contiene già importi, che non vengono convertiti.');
        }
        if (!updateSettings.run(body.timeZone, lockDate, hours, currency, expected).changes) {
          throw new StudioError(409, 'Le impostazioni sono cambiate. Aggiorna e riprova.');
        }
      };
      transaction(save);
      return settings.get();
    },
  };

  return {
    operatories, appointmentTypes, appointmentFields, settings,
    definitions: attachDefinitions(db, transaction), profile: attachStudioProfile(db, transaction, StudioError),
    ...attachAgendaSettings(db, transaction, StudioError, version, operatories),
  };
}
