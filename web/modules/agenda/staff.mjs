import { randomUUID } from 'node:crypto';
import { addDays, zonedMinute } from './public/studio-zone.mjs';
import { AvailabilityError } from './availability.mjs';

// Personale non operatore (A11) e modelli di turno (G03). Il personale (segreteria, amministrazione…) non prende
// visite: ha solo turni, mostrati nel giorno dell'agenda. Un modello di turno è una settimana tipo con più fasce per
// giorno; applicato a un operatore o a una persona del personale crea i turni in un intervallo di date, saltando
// i giorni in cui la persona ha già un turno sovrapposto. Orari in minuti UTC, giorni nel fuso dello studio.
const nameOk = (value, max) => typeof value === 'string' && value.trim().length >= 1 && value.trim().length <= max && !/\p{Cc}/u.test(value);

export function attachStaff(db, write) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS studio_staff (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      job TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      version INTEGER NOT NULL CHECK (version > 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS staff_shifts (
      id TEXT PRIMARY KEY NOT NULL,
      staff_id TEXT NOT NULL REFERENCES studio_staff(id),
      start_minute INTEGER NOT NULL,
      end_minute INTEGER NOT NULL CHECK (end_minute > start_minute),
      note TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS staff_shifts_time ON staff_shifts(start_minute, end_minute);
    CREATE TABLE IF NOT EXISTS shift_templates (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL UNIQUE,
      entries TEXT NOT NULL CHECK (json_valid(entries)),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      version INTEGER NOT NULL CHECK (version > 0)
    ) STRICT;
  `);
  const staffColumns = 'id, name, job, active, version';
  const staffById = db.prepare(`SELECT ${staffColumns} FROM studio_staff WHERE id = ?`);
  const staffAll = db.prepare(`SELECT ${staffColumns} FROM studio_staff ORDER BY active DESC, name COLLATE NOCASE, id`);
  const insertStaff = db.prepare('INSERT INTO studio_staff (id, name, job, active, version) VALUES (?, ?, ?, 1, 1)');
  const updateStaff = db.prepare('UPDATE studio_staff SET name = ?, job = ?, active = ?, version = version + 1 WHERE id = ? AND version = ?');
  const shiftColumns = `shift.id, shift.staff_id AS staffId, staff.name, staff.job, shift.start_minute AS startMinute,
    shift.end_minute AS endMinute, shift.note, shift.version`;
  const shiftById = db.prepare(`SELECT ${shiftColumns} FROM staff_shifts shift JOIN studio_staff staff ON staff.id = shift.staff_id WHERE shift.id = ?`);
  const shiftsBetween = db.prepare(`SELECT ${shiftColumns} FROM staff_shifts shift JOIN studio_staff staff ON staff.id = shift.staff_id
    WHERE shift.start_minute < ? AND shift.end_minute > ? ORDER BY shift.start_minute, staff.name COLLATE NOCASE, shift.id`);
  const overlapping = db.prepare('SELECT 1 FROM staff_shifts WHERE staff_id = ? AND start_minute < ? AND end_minute > ? LIMIT 1');
  const insertShift = db.prepare('INSERT INTO staff_shifts (id, staff_id, start_minute, end_minute, note, version) VALUES (?, ?, ?, ?, ?, 1)');
  const deleteShift = db.prepare('DELETE FROM staff_shifts WHERE id = ? AND version = ?');
  const templateById = db.prepare('SELECT id, name, entries, active, version FROM shift_templates WHERE id = ?');
  const templateAll = db.prepare('SELECT id, name, entries, active, version FROM shift_templates ORDER BY active DESC, name COLLATE NOCASE, id');
  const insertTemplate = db.prepare('INSERT INTO shift_templates (id, name, entries, active, version) VALUES (?, ?, ?, 1, 1)');
  const updateTemplate = db.prepare('UPDATE shift_templates SET name = ?, entries = ?, active = ?, version = version + 1 WHERE id = ? AND version = ?');

  const publicStaff = row => row && { ...row, active: row.active === 1 };
  const publicTemplate = row => row && { ...row, entries: JSON.parse(row.entries), active: row.active === 1 };

  function saveStaff(body) {
    const { id, version, name, job = '', active = true } = body;
    if (!nameOk(name, 80)) throw new AvailabilityError(400, 'Inserisci un nome valido, fino a 80 caratteri.');
    if (typeof job !== 'string' || job.trim().length > 60 || /\p{Cc}/u.test(job)) throw new AvailabilityError(400, 'La mansione può avere fino a 60 caratteri.');
    if (typeof active !== 'boolean') throw new AvailabilityError(400, 'Dati del personale non validi.');
    return write(() => {
      if (id === undefined) {
        const created = randomUUID();
        insertStaff.run(created, name.trim(), job.trim());
        return publicStaff(staffById.get(created));
      }
      if (!staffById.get(id)) throw new AvailabilityError(404, 'Persona del personale non trovata.');
      if (updateStaff.run(name.trim(), job.trim(), active ? 1 : 0, id, version).changes !== 1) {
        throw new AvailabilityError(409, 'La scheda della persona è cambiata. Ricarica e riprova.');
      }
      return publicStaff(staffById.get(id));
    });
  }

  function requireActiveStaff(staffId) {
    const person = staffById.get(staffId);
    if (!person) throw new AvailabilityError(404, 'Persona del personale non trovata.');
    if (person.active !== 1) throw new AvailabilityError(409, 'La persona non è più attiva.');
    return person;
  }

  // Turni del personale: una persona non ha due turni sovrapposti.
  function addShift({ staffId, startMinute, endMinute, note = '' }) {
    if (typeof note !== 'string' || note.trim().length > 120 || /\p{Cc}/u.test(note)) throw new AvailabilityError(400, 'La nota del turno può avere fino a 120 caratteri.');
    return write(() => {
      requireActiveStaff(staffId);
      if (overlapping.get(staffId, endMinute, startMinute)) throw new AvailabilityError(409, 'La persona ha già un turno in questa fascia.');
      const id = randomUUID();
      insertShift.run(id, staffId, startMinute, endMinute, note.trim());
      return shiftById.get(id);
    });
  }

  function removeShift(id, version) {
    return write(() => {
      if (!shiftById.get(id)) throw new AvailabilityError(404, 'Turno non trovato.');
      if (deleteShift.run(id, version).changes !== 1) throw new AvailabilityError(409, 'Il turno è cambiato. Ricarica e riprova.');
      return { removed: true };
    });
  }

  // Fasce del modello: giorno della settimana (0 = lunedì) e minuti dalla mezzanotte locale, senza sovrapposizioni.
  function templateEntries(entries) {
    if (!Array.isArray(entries) || entries.length < 1 || entries.length > 21) throw new AvailabilityError(400, 'Il modello ha da 1 a 21 fasce.');
    const clean = entries.map(entry => {
      const { weekday, start, end } = entry ?? {};
      if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6 || !Number.isInteger(start) || !Number.isInteger(end)
        || start < 0 || end > 1440 || end <= start || start % 5 || end % 5) {
        throw new AvailabilityError(400, 'Ogni fascia del modello indica il giorno e un orario valido a passi di 5 minuti.');
      }
      return { weekday, start, end };
    }).sort((left, right) => left.weekday - right.weekday || left.start - right.start);
    if (clean.some((entry, index) => index > 0 && clean[index - 1].weekday === entry.weekday && clean[index - 1].end > entry.start)) {
      throw new AvailabilityError(400, 'Le fasce dello stesso giorno non possono sovrapporsi.');
    }
    return clean;
  }

  function saveTemplate(body) {
    const { id, version, name, entries, active = true } = body;
    if (!nameOk(name, 60)) throw new AvailabilityError(400, 'Inserisci un nome del modello, fino a 60 caratteri.');
    if (typeof active !== 'boolean') throw new AvailabilityError(400, 'Dati del modello non validi.');
    const clean = JSON.stringify(templateEntries(entries));
    return write(() => {
      try {
        if (id === undefined) {
          const created = randomUUID();
          insertTemplate.run(created, name.trim(), clean);
          return publicTemplate(templateById.get(created));
        }
        if (!templateById.get(id)) throw new AvailabilityError(404, 'Modello di turno non trovato.');
        if (updateTemplate.run(name.trim(), clean, active ? 1 : 0, id, version).changes !== 1) {
          throw new AvailabilityError(409, 'Il modello è cambiato. Ricarica e riprova.');
        }
        return publicTemplate(templateById.get(id));
      } catch (error) {
        if (/UNIQUE/.test(error.message)) throw new AvailabilityError(409, 'Esiste già un modello con questo nome.');
        throw error;
      }
    });
  }

  // Fasce [inizio, fine) in minuti UTC del modello per i giorni da `from` a `to` compresi (al massimo 183 giorni).
  function templateRanges(templateId, from, to, timeZone) {
    const template = publicTemplate(templateById.get(templateId));
    if (!template) throw new AvailabilityError(404, 'Modello di turno non trovato.');
    if (!template.active) throw new AvailabilityError(409, 'Il modello non è più attivo.');
    const ranges = [];
    for (let date = from; date <= to; date = addDays(date, 1)) {
      const weekday = (new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7;
      for (const entry of template.entries.filter(item => item.weekday === weekday)) {
        const end = entry.end === 1440 ? zonedMinute(addDays(date, 1), 0, timeZone) : zonedMinute(date, entry.end, timeZone);
        ranges.push([zonedMinute(date, entry.start, timeZone), end]);
      }
    }
    return ranges;
  }

  // Turni del personale da un modello, nella stessa transazione; i giorni con turni sovrapposti si saltano.
  function addShiftsFromRanges(staffId, ranges) {
    return write(() => {
      requireActiveStaff(staffId);
      let created = 0;
      let skipped = 0;
      for (const [start, end] of ranges) {
        if (overlapping.get(staffId, end, start)) {
          skipped++;
          continue;
        }
        insertShift.run(randomUUID(), staffId, start, end, '');
        created++;
      }
      return { created, skipped };
    });
  }

  return {
    list: ({ includeInactive = true } = {}) => staffAll.all().map(publicStaff).filter(person => includeInactive || person.active),
    get: id => publicStaff(staffById.get(id)),
    save: saveStaff,
    shifts: (start, end) => shiftsBetween.all(end, start),
    addShift, removeShift, addShiftsFromRanges,
    templates: () => templateAll.all().map(publicTemplate),
    saveTemplate, templateRanges,
  };
}
