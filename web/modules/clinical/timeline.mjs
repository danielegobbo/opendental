// Voci del registro della Cartella che vengono da altri moduli: visite, comunicazioni, messaggi, attività, laboratorio, ricette e schede di visita.
// Prestazioni e note sono già nella scheda della Cartella. Le tabelle appartengono ad altri archivi creati dopo la Cartella:
// le istruzioni si preparano alla prima lettura.
export function attachTimeline(db, { communications }) {
  const statements = new Map();
  const rows = (sql, patientId) => {
    if (!statements.has(sql)) statements.set(sql, db.prepare(sql));
    return statements.get(sql).all(patientId);
  };
  const compact = row => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null && value !== ''));
  const typed = (type, sql) => patientId => rows(sql, patientId).map(row => ({ type, ...compact(row) }));
  const iso = minute => new Date(minute * 60_000).toISOString();

  const readers = {
    appointment: patientId => rows(`SELECT a.id, a.start_minute AS startMinute, a.broken_kind AS brokenKind, a.note, t.name AS title, p.name AS person,
      CASE WHEN a.completed_at IS NOT NULL THEN 'completed' ELSE a.status END AS status
      FROM appointments a LEFT JOIN studio_appointment_types t ON t.id = a.type_id LEFT JOIN agenda_providers p ON p.id = a.provider_id
      WHERE a.patient_id = ?`, patientId).map(({ startMinute, ...row }) => ({ type: 'appointment', ...compact(row), at: iso(startMinute) })),
    task: typed('task', `SELECT id, title, description AS note, due_date AS dueDate, status, created_by AS person, created_at AS at
      FROM tasks WHERE patient_id = ?`),
    laboratory: typed('laboratory', `SELECT id, work AS title, lab AS person, due_date AS dueDate, status, created_at AS at
      FROM clinical_lab_cases WHERE patient_id = ?`),
    prescription: patientId => rows(`SELECT id, drug AS title, sig, note, prescriber AS person, date, created_at AS createdAt, voided_at AS voidedAt,
      void_reason AS voidReason FROM clinical_prescriptions WHERE patient_id = ?`, patientId)
      .map(row => ({ type: 'prescription', ...compact(row) })),
    sheet: typed('sheet', `SELECT s.id, s.name AS title, r.date, r.author AS person, s.created_at AS createdAt, s.signed_at AS signedAt,
      s.voided_at AS voidedAt, s.void_reason AS voidReason FROM clinical_exam_sheets s
      JOIN clinical_exam_sheet_revisions r ON r.sequence = (SELECT MAX(sequence) FROM clinical_exam_sheet_revisions WHERE sheet_id = s.id)
      WHERE s.patient_id = ?`),
  };

  /** `types` elenca i tipi che il ruolo può leggere; con `household` si aggiungono le comunicazioni dei membri del nucleo. */
  return function timeline(patientId, types, { household = false } = {}) {
    const entries = Object.entries(readers).filter(([type]) => types.includes(type)).flatMap(([, read]) => read(patientId));
    if (types.includes('contact') || types.includes('message')) {
      for (const { source, text, patientId: owner, patientName, automated, ...row } of
        communications(patientId, { household, automated: true, limit: Infinity }).items) {
        if (!types.includes(source)) continue;
        entries.push({ type: source, ...row, ...(text && { note: text }), ...(automated && { automated }),
          ...(owner !== patientId && { otherPatient: patientName }) });
      }
    }
    return entries;
  };
}
