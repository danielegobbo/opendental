// Produzione del giorno in Agenda, come nel modulo Appuntamenti del desktop: programmata (voci da eseguire dei piani
// collegati alle visite aperte del giorno), eseguita (prestazioni eseguite in Cartella con la data del giorno) e obiettivo
// (obiettivo orario dell'operatore per le ore di turno del giorno). Importi in centesimi di euro.
export function attachProduction(db) {
  // Un piano accettato ha al massimo una visita aperta: le voci programmate non si contano due volte.
  const scheduled = db.prepare(`
    SELECT visit.provider_id AS providerId, COUNT(DISTINCT visit.id) AS visits,
      SUM(line.quantity * line.unit_cents) AS cents
    FROM appointments AS visit
    JOIN appointment_treatment_plans AS link ON link.appointment_id = visit.id
    JOIN treatment_plan_lines AS line ON line.plan_id = link.plan_id
    WHERE visit.status = 'scheduled' AND visit.completed_at IS NULL
      AND visit.start_minute >= $start AND visit.start_minute < $end
      AND line.position NOT IN (SELECT position FROM completed_appointment_procedures WHERE plan_id = link.plan_id)
      AND line.position NOT IN (SELECT plan_position FROM clinical_procedures WHERE plan_id = link.plan_id
        AND plan_position IS NOT NULL AND status = 'done' AND voided_at IS NULL)
    GROUP BY visit.provider_id
  `);
  // Le prestazioni eseguite da una visita hanno il prezzo nella voce completata; quelle di Cartella nella riga stessa.
  const completed = db.prepare(`
    SELECT procedure.provider_id AS providerId, COUNT(*) AS procedures,
      SUM(procedure.quantity * COALESCE(procedure.unit_cents, done.unit_cents)) AS cents
    FROM clinical_procedures AS procedure
    LEFT JOIN completed_appointment_procedures AS done ON done.id = procedure.completed_line_id
    WHERE procedure.status = 'done' AND procedure.voided_at IS NULL AND procedure.date = $date
    GROUP BY procedure.provider_id
  `);
  const shifts = db.prepare(`
    SELECT provider_id AS providerId, MAX(start_minute, $start) AS startMinute, MIN(end_minute, $end) AS endMinute
    FROM agenda_windows WHERE kind = 'shift' AND provider_id IS NOT NULL AND start_minute < $end AND end_minute > $start
    ORDER BY provider_id, start_minute
  `);
  const providers = db.prepare(`SELECT id, name, hourly_goal_cents AS hourlyGoalCents, active FROM agenda_providers
    WHERE role <> 'assistant' ORDER BY name, id`);

  function shiftMinutes(start, end) {
    const minutes = new Map();
    let current;
    for (const shift of shifts.all({ start, end })) {
      if (current?.providerId !== shift.providerId || shift.startMinute > current.endMinute) {
        if (current) minutes.set(current.providerId, (minutes.get(current.providerId) ?? 0) + current.endMinute - current.startMinute);
        current = { ...shift };
      } else {
        current.endMinute = Math.max(current.endMinute, shift.endMinute);
      }
    }
    if (current) minutes.set(current.providerId, (minutes.get(current.providerId) ?? 0) + current.endMinute - current.startMinute);
    return minutes;
  }

  // date: giorno dello studio (AAAA-MM-GG); start ed end: limiti del giorno in minuti UTC.
  function day({ date, start, end }) {
    const rows = new Map();
    const row = providerId => {
      const key = providerId ?? '';
      if (!rows.has(key)) {
        rows.set(key, { providerId: providerId ?? null, scheduledCents: 0, visits: 0, completedCents: 0, procedures: 0,
          shiftMinutes: 0, goalCents: 0 });
      }
      return rows.get(key);
    };
    for (const item of scheduled.all({ start, end })) Object.assign(row(item.providerId), { scheduledCents: item.cents ?? 0, visits: item.visits });
    for (const item of completed.all({ date })) Object.assign(row(item.providerId), { completedCents: item.cents ?? 0, procedures: item.procedures });
    const minutes = shiftMinutes(start, end);
    const known = new Set();
    const ordered = [];
    for (const provider of providers.all()) {
      known.add(provider.id);
      const worked = minutes.get(provider.id) ?? 0;
      if (!rows.has(provider.id) && (!worked || !provider.active)) continue;
      const entry = row(provider.id);
      entry.name = provider.name;
      entry.shiftMinutes = worked;
      entry.goalCents = Math.round(provider.hourlyGoalCents * worked / 60);
      ordered.push(entry);
    }
    // Visite e prestazioni senza operatore (o di un operatore non più valido) in una riga a parte.
    const others = [...rows.entries()].filter(([key]) => !known.has(key)).map(([, entry]) => entry);
    if (others.length) {
      ordered.push(others.reduce((sum, entry) => ({
        ...sum, scheduledCents: sum.scheduledCents + entry.scheduledCents, visits: sum.visits + entry.visits,
        completedCents: sum.completedCents + entry.completedCents, procedures: sum.procedures + entry.procedures,
      }), { providerId: null, name: null, scheduledCents: 0, visits: 0, completedCents: 0, procedures: 0, shiftMinutes: 0, goalCents: 0 }));
    }
    const totals = ordered.reduce((sum, entry) => ({
      scheduledCents: sum.scheduledCents + entry.scheduledCents, completedCents: sum.completedCents + entry.completedCents,
      goalCents: sum.goalCents + entry.goalCents,
    }), { scheduledCents: 0, completedCents: 0, goalCents: 0 });
    totals.productionCents = totals.scheduledCents + totals.completedCents;
    return { date, providers: ordered.map(entry => ({ ...entry, productionCents: entry.scheduledCents + entry.completedCents })), totals };
  }

  // Programmato e obiettivo di un giorno per operatore, per i report di produzione e incassi.
  function plan({ start, end }) {
    const rows = scheduled.all({ start, end }).map(item => ({ providerId: item.providerId, scheduledCents: item.cents ?? 0 }));
    const minutes = shiftMinutes(start, end);
    if (minutes.size) for (const { id, hourlyGoalCents } of providers.all()) {
      const goalCents = Math.round(hourlyGoalCents * (minutes.get(id) ?? 0) / 60);
      if (goalCents) rows.push({ providerId: id, goalCents });
    }
    return rows;
  }

  return { day, plan };
}
