import { addDays, dayRange, localDate } from './public/studio-zone.mjs';
import { studioClock } from '../studio/clock.mjs';
import { AvailabilityError } from './availability.mjs';

export function attachPlannedTracker(db) {
  const rows = db.prepare(`
    SELECT plan.id, plan.patient_id AS patientId, plan.title, plan.accepted_at AS acceptedAt,
      patient.first_name || ' ' || patient.last_name AS patientName,
      (SELECT SUM(line.quantity * line.unit_cents) FROM pending_treatment_plan_lines pending
        JOIN treatment_plan_lines line ON line.plan_id = pending.plan_id AND line.position = pending.position
        WHERE pending.plan_id = plan.id) AS remainingCents,
      (SELECT provider_id FROM (
        SELECT procedure.provider_id, 0 AS priority, procedure.created_at AS recency
        FROM clinical_procedures procedure JOIN pending_treatment_plan_lines pending
          ON pending.plan_id = procedure.plan_id AND pending.position = procedure.plan_position
        WHERE procedure.plan_id = plan.id AND procedure.status = 'planned'
          AND procedure.voided_at IS NULL AND procedure.provider_id IS NOT NULL
        UNION ALL
        SELECT visit.provider_id, 1, visit.start_minute
        FROM appointment_treatment_plans link JOIN appointments visit ON visit.id = link.appointment_id
        WHERE link.plan_id = plan.id AND visit.provider_id IS NOT NULL
      ) ORDER BY priority, recency DESC, provider_id LIMIT 1) AS providerId,
      (SELECT created_at FROM patient_communications WHERE patient_id = plan.patient_id AND outcome <> 'simulated'
        ORDER BY created_at DESC, rowid DESC LIMIT 1) AS lastContactAt
    FROM treatment_plans plan JOIN patients patient ON patient.id = plan.patient_id
    LEFT JOIN patient_registration registration ON registration.patient_id = patient.id
    WHERE plan.status = 'accepted' AND registration.archived_at IS NULL AND COALESCE(registration.deceased_on, '') = ''
      AND NOT EXISTS (SELECT 1 FROM appointment_treatment_plans link JOIN appointments visit ON visit.id = link.appointment_id
        WHERE link.plan_id = plan.id AND visit.status = 'scheduled' AND visit.completed_at IS NULL)
    ORDER BY plan.accepted_at, plan.id
  `);
  const clock = studioClock(db);
  return ({ minDays = 0, providerId = null } = {}) => {
    const today = Date.parse(clock.today());
    const timeZone = clock.timeZone();
    return rows.all().filter(row => row.remainingCents !== null && (!providerId || row.providerId === providerId))
      .map(row => {
        const acceptedDate = localDate(Math.floor(Date.parse(row.acceptedAt) / 60_000), timeZone);
        return { ...row, acceptedDate, daysSinceAcceptance: (today - Date.parse(acceptedDate)) / 86_400_000 };
      }).filter(row => row.daysSinceAcceptance >= minDays);
  };
}

export function attachRecallBooking(db, { write, saveWithin, findOpenings, listByPatient, studio }) {
  const clock = studioClock(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS appointment_recalls (
      appointment_id TEXT PRIMARY KEY REFERENCES appointments(id) ON DELETE CASCADE,
      recall_id TEXT NOT NULL REFERENCES patient_recalls(id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS appointment_recalls_recall ON appointment_recalls(recall_id);
  `);
  const activeRecalls = db.prepare(`
    SELECT recall.id, recall.patient_id AS patientId, recall.title, recall.due_date AS dueDate,
      recall.duration, recall.version, patient.first_name || ' ' || patient.last_name AS patientName
    FROM patient_recalls recall JOIN patients patient ON patient.id = recall.patient_id
    LEFT JOIN patient_registration registration ON registration.patient_id = patient.id
    WHERE recall.patient_id = ? AND recall.status = 'pending'
      AND registration.archived_at IS NULL AND COALESCE(registration.deceased_on, '') = ''
      AND NOT EXISTS (SELECT 1 FROM appointment_recalls link JOIN appointments visit ON visit.id = link.appointment_id
        WHERE link.recall_id = recall.id AND visit.status = 'scheduled' AND visit.completed_at IS NULL)
    ORDER BY recall.due_date, recall.created_at, recall.id
  `);
  const family = db.prepare(`
    SELECT member.patient_id AS id FROM patient_household_members anchor JOIN patient_household_members member
      ON member.household_id = anchor.household_id WHERE anchor.patient_id = ? AND member.patient_id <> ?
    ORDER BY member.patient_id
  `);
  const link = db.prepare('INSERT INTO appointment_recalls (appointment_id, recall_id) VALUES (?, ?)');
  const moveLink = db.prepare(`
    UPDATE appointment_recalls AS original SET appointment_id = ? WHERE appointment_id = ?
      AND NOT EXISTS (SELECT 1 FROM appointment_recalls other JOIN appointments visit ON visit.id = other.appointment_id
        WHERE other.recall_id = original.recall_id AND visit.status = 'scheduled' AND visit.completed_at IS NULL)
  `);
  const unavailable = () => new AvailabilityError(409, 'I richiami selezionati non sono più disponibili per il nucleo.');
  const noSlots = () => new AvailabilityError(409, 'Non ci sono fasce consecutive libere per il nucleo.');

  function candidates(patientId, recallId) {
    const anchor = activeRecalls.all(patientId).find(row => recallId ? row.id === recallId : row.dueDate <= addDays(clock.today(), 30));
    if (!anchor) return [];
    const through = addDays(clock.today(), 30);
    return [anchor, ...family.all(patientId, patientId).map(({ id }) =>
      activeRecalls.all(id).find(row => row.dueDate <= through)).filter(Boolean)];
  }

  function single(candidate, recallId, recallVersion, options) {
    return write(() => {
      const recall = activeRecalls.all(candidate.patientId).find(row => row.id === recallId && row.version === recallVersion);
      if (!recall) throw new AvailabilityError(409, 'Il richiamo è cambiato o è già prenotato.');
      const result = saveWithin(candidate, options);
      if (result.appointment) {
        link.run(result.appointment.id, recall.id);
        result.appointment.recallId = recall.id;
      }
      return result;
    });
  }

  function proposal({ patientIds, recallId, date, operatoryIds, notBefore, expectedSlots }) {
    const available = candidates(patientIds[0], recallId);
    const recalls = patientIds.map(id => available.find(row => row.patientId === id));
    if (recalls.some(row => !row)) throw unavailable();
    const { timeZone, openingHours } = studio.settings.get();
    const { start: from, end: to } = dayRange(date, timeZone);
    const activeChairs = new Set(studio.operatories.list().map(row => row.id));
    if (operatoryIds.some(id => !activeChairs.has(id))) {
      if (expectedSlots) throw noSlots();
      throw new TypeError('Scegli poltrone attive.');
    }
    const earliest = Math.max(from, notBefore ?? from, Math.ceil(Date.now() / 60_000));
    const byDuration = new Map();
    const busy = recalls.map(recall => listByPatient(recall.patientId).filter(visit =>
      visit.status === 'scheduled' && visit.startMinute < to && visit.startMinute + visit.pattern.length * 5 > from));
    for (const { duration } of recalls) {
      if (byDuration.has(duration)) continue;
      const slots = findOpenings({ from, to, firstDate: date, timeZone, openingHours, operatoryIds,
        duration, dailyStart: 0, dailyEnd: 1440, notBefore: earliest, limit: Infinity });
      const byStart = new Map();
      for (const slot of slots) {
        if (!byStart.has(slot.startMinute)) byStart.set(slot.startMinute, []);
        byStart.get(slot.startMinute).push(slot);
      }
      byDuration.set(duration, byStart);
    }
    const starts = expectedSlots ? [expectedSlots[0].startMinute] : byDuration.get(recalls[0].duration).keys();
    for (const start of starts) {
      let minute = start;
      const sequence = [];
      for (const [index, recall] of recalls.entries()) {
        const end = minute + recall.duration;
        if (busy[index].some(visit => visit.startMinute < end && visit.startMinute + visit.pattern.length * 5 > minute)) break;
        const expected = expectedSlots?.[index];
        const slot = byDuration.get(recall.duration).get(minute)?.find(item => !expected ||
          expected.startMinute === minute && expected.operatoryId === item.operatoryId &&
          expected.recallId === recall.id && expected.recallVersion === recall.version && expected.duration === recall.duration);
        if (!slot) break;
        sequence.push({ ...slot, patientId: recall.patientId, patientName: recall.patientName, recallId: recall.id, recallVersion: recall.version });
        minute = end;
      }
      if (sequence.length === recalls.length) return sequence;
    }
    throw noSlots();
  }

  function book(input, actor) {
    return write(() => proposal(input).map(({ recallId, recallVersion, duration, ...slot }) => {
      const { appointment } = saveWithin({ ...slot, pattern: 'X'.repeat(duration / 5), status: 'scheduled' }, { actor });
      if (!appointment) throw noSlots();
      link.run(appointment.id, recallId);
      return { ...appointment, recallId };
    }));
  }

  return { candidates, proposal, book, single, move: (from, to) => moveLink.run(to, from) };
}
