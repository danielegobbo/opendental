import { studioClock } from '../studio/clock.mjs';
import { ClaimError } from '../insurance/store.mjs';

export function attachAppointmentInsurance(db, { insurance, list, write }) {
  const clock = studioClock(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS appointment_insurance (
      appointment_id TEXT PRIMARY KEY NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
      primary_id TEXT REFERENCES patient_insurance(id),
      secondary_id TEXT REFERENCES patient_insurance(id),
      CHECK (primary_id IS NULL OR secondary_id IS NULL OR primary_id <> secondary_id)
    ) STRICT
  `);
  const read = db.prepare(`SELECT primary_id AS primaryId, secondary_id AS secondaryId
    FROM appointment_insurance WHERE appointment_id = ?`);
  const save = db.prepare(`
    INSERT INTO appointment_insurance VALUES (?, ?, ?)
    ON CONFLICT(appointment_id) DO UPDATE SET primary_id = excluded.primary_id, secondary_id = excluded.secondary_id
  `);
  const fields = ['primaryId', 'secondaryId'];
  const available = visit => insurance.activeCoverages(visit.patientId, clock.dateOfMinute(visit.startMinute));
  const defaults = coverages => ({ primaryId: coverages[0]?.id ?? null, secondaryId: coverages[1]?.id ?? null });
  const chosenFor = (id, coverages) => read.get(id) ?? defaults(coverages);

  function assign(visit, selection) {
    if (!visit.patientId && selection === undefined) return;
    const coverages = available(visit);
    if (selection !== undefined && (!selection || Array.isArray(selection) || typeof selection !== 'object'
      || Object.keys(selection).length !== fields.length
      || fields.some(field => selection[field] !== null && !coverages.some(coverage => coverage.id === selection[field]))
      || (selection.primaryId !== null && selection.primaryId === selection.secondaryId))) {
      throw new ClaimError(400, 'Scegli coperture distinte e valide alla data della visita.');
    }
    const chosen = selection ?? chosenFor(visit.id, coverages);
    save.run(visit.id, ...fields.map(field => coverages.some(coverage => coverage.id === chosen[field]) ? chosen[field] : null));
  }

  write(() => {
    const unassigned = db.prepare(`SELECT a.id, a.patient_id AS patientId, a.start_minute AS startMinute
      FROM appointments a LEFT JOIN appointment_insurance i ON i.appointment_id = a.id
      WHERE a.patient_id IS NOT NULL AND i.appointment_id IS NULL`);
    for (const visit of unassigned.all()) assign(visit);
  });

  function decorate(appointments, today = clock.today()) {
    const cutoff = clock.addDays(today, -90);
    return appointments.map(visit => {
      if (!visit.patientId) return visit;
      const coverages = available(visit);
      const chosen = chosenFor(visit.id, coverages);
      const selected = fields.map(field => {
        const coverage = coverages.find(item => item.id === chosen[field]);
        return coverage ? { ...coverage, needsVerification: coverage.verificationStatus !== 'verified'
          || !coverage.verifiedOn || coverage.verifiedOn < cutoff } : null;
      });
      return { ...visit, insurance: { primary: selected[0], secondary: selected[1],
        needsVerification: visit.status === 'scheduled' && selected.some(item => item?.needsVerification) } };
    });
  }

  function worklist(days = 7, today = clock.today()) {
    const start = clock.dayRange(today).start;
    const end = clock.dayRange(clock.addDays(today, days)).start;
    return decorate(list(start, end).filter(visit => visit.status === 'scheduled' && visit.startMinute >= start), today)
      .filter(visit => visit.insurance?.needsVerification)
      .sort((a, b) => a.startMinute - b.startMinute);
  }

  return { assign, decorate, worklist, coverageIds: (id, coverages) => Object.values(chosenFor(id, coverages)) };
}
