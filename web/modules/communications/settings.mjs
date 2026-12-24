// Impostazioni delle comunicazioni dello studio (Gestione): promemoria automatici e prenotazione online.
// Una sola riga con controllo di versione, come i dati dello studio.
const reminderChannels = new Set(['sms', 'email', 'preferred']);

export class CommunicationError extends Error {
  constructor(status, message, details = {}) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export function attachCommunicationSettings(db, write, { appointmentType }) {
  write(() => db.exec(`
    CREATE TABLE IF NOT EXISTS communication_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      reminder_enabled INTEGER NOT NULL DEFAULT 0 CHECK (reminder_enabled IN (0, 1)),
      reminder_channel TEXT NOT NULL DEFAULT 'preferred' CHECK (reminder_channel IN ('sms', 'email', 'preferred')),
      reminder_lead_hours INTEGER NOT NULL DEFAULT 24 CHECK (reminder_lead_hours BETWEEN 1 AND 168),
      reminder_second_hours INTEGER CHECK (reminder_second_hours IS NULL OR reminder_second_hours BETWEEN 1 AND 167),
      booking_enabled INTEGER NOT NULL DEFAULT 0 CHECK (booking_enabled IN (0, 1)),
      booking_general INTEGER NOT NULL DEFAULT 0 CHECK (booking_general IN (0, 1)),
      booking_type_ids TEXT NOT NULL DEFAULT '[]',
      booking_days_ahead INTEGER NOT NULL DEFAULT 30 CHECK (booking_days_ahead BETWEEN 1 AND 90),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    INSERT INTO communication_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
  `));
  const read = db.prepare(`SELECT reminder_enabled AS reminderEnabled, reminder_channel AS reminderChannel,
    reminder_lead_hours AS reminderLeadHours, reminder_second_hours AS reminderSecondHours,
    booking_enabled AS bookingEnabled, booking_general AS bookingGeneral, booking_type_ids AS bookingTypeIds,
    booking_days_ahead AS bookingDaysAhead, version FROM communication_settings WHERE id = 1`);
  const update = db.prepare(`UPDATE communication_settings SET reminder_enabled = ?, reminder_channel = ?,
    reminder_lead_hours = ?, reminder_second_hours = ?, booking_enabled = ?, booking_general = ?, booking_type_ids = ?,
    booking_days_ahead = ?, version = version + 1 WHERE id = 1 AND version = ?`);

  function get() {
    const row = read.get();
    return {
      ...row, reminderEnabled: row.reminderEnabled === 1, bookingEnabled: row.bookingEnabled === 1,
      bookingGeneral: row.bookingGeneral === 1, bookingTypeIds: JSON.parse(row.bookingTypeIds),
    };
  }

  function save(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError('Inserisci le impostazioni delle comunicazioni.');
    const current = get();
    const value = (key, fallback) => Object.hasOwn(body, key) ? body[key] : fallback;
    const reminderEnabled = value('reminderEnabled', current.reminderEnabled);
    const reminderChannel = value('reminderChannel', current.reminderChannel);
    const reminderLeadHours = value('reminderLeadHours', current.reminderLeadHours);
    const reminderSecondHours = value('reminderSecondHours', current.reminderSecondHours);
    const bookingEnabled = value('bookingEnabled', current.bookingEnabled);
    const bookingGeneral = value('bookingGeneral', current.bookingGeneral);
    const bookingTypeIds = value('bookingTypeIds', current.bookingTypeIds.filter(id => appointmentType(id)?.active));
    const bookingDaysAhead = value('bookingDaysAhead', current.bookingDaysAhead);
    if (typeof reminderEnabled !== 'boolean' || !reminderChannels.has(reminderChannel)) {
      throw new TypeError('Scegli se attivare i promemoria automatici e un canale valido.');
    }
    if (!Number.isInteger(reminderLeadHours) || reminderLeadHours < 1 || reminderLeadHours > 168) {
      throw new TypeError('Indica l’anticipo del promemoria da 1 a 168 ore.');
    }
    if (reminderSecondHours !== null && (!Number.isInteger(reminderSecondHours) || reminderSecondHours < 1
      || reminderSecondHours >= reminderLeadHours)) {
      throw new TypeError('Il secondo promemoria deve partire più vicino alla visita del primo.');
    }
    if (typeof bookingEnabled !== 'boolean' || typeof bookingGeneral !== 'boolean') {
      throw new TypeError('Scegli se attivare la prenotazione online.');
    }
    if (!Number.isInteger(bookingDaysAhead) || bookingDaysAhead < 1 || bookingDaysAhead > 90) {
      throw new TypeError('Indica da 1 a 90 giorni prenotabili online.');
    }
    if (!Array.isArray(bookingTypeIds) || bookingTypeIds.length > 30 || new Set(bookingTypeIds).size !== bookingTypeIds.length
      || bookingTypeIds.some(id => typeof id !== 'string' || !appointmentType(id)?.active)) {
      throw new TypeError('Scegli tipi di appuntamento attivi per la prenotazione online.');
    }
    if (bookingEnabled && !bookingTypeIds.length && ['bookingEnabled', 'bookingTypeIds'].some(key => Object.hasOwn(body, key))) {
      throw new TypeError('Scegli almeno un tipo di appuntamento prenotabile online.');
    }
    if (!Number.isSafeInteger(body.version) || !update.run(Number(reminderEnabled), reminderChannel, reminderLeadHours,
      reminderSecondHours, Number(bookingEnabled), Number(bookingGeneral), JSON.stringify(bookingTypeIds), bookingDaysAhead,
      body.version).changes) {
      throw new CommunicationError(409, 'Le impostazioni sono cambiate. Aggiorna e riprova.');
    }
    return get();
  }

  return { get, save };
}
