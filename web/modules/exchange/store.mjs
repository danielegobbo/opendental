const minutesToMilliseconds = 60_000;

export function attachExchangeStore(db) {
  const appointmentsFor = db.prepare(`
    SELECT id, start_minute AS startMinute, length(pattern) * 5 AS durationMinutes,
      operatory_id AS operatoryId, status
    FROM appointments WHERE patient_id = ? ORDER BY start_minute, id
  `);
  const proceduresFor = db.prepare(`
    SELECT id, code, tooth, date
    FROM clinical_procedures WHERE patient_id = ? ORDER BY date, id
  `);

  return {
    get(patientId) {
      // Read both collections from the same SQLite snapshot.
      db.exec('SAVEPOINT export_patient_exchange');
      try {
        return {
          schema: 'opendental-web.patient-exchange',
          version: 1,
          exportedAt: new Date().toISOString(),
          subjectId: patientId,
          appointments: appointmentsFor.all(patientId).map(({ startMinute, ...appointment }) => ({
            ...appointment,
            beginsAt: new Date(startMinute * minutesToMilliseconds).toISOString(),
          })),
          procedures: proceduresFor.all(patientId).map(row => ({ ...row })),
        };
      } finally {
        db.exec('RELEASE export_patient_exchange');
      }
    },
  };
}
