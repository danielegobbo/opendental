// Sovrapposizione grafica dell'odontogramma: superfici trattate, prestazioni pianificate e problemi aperti per dente.
// V (vestibolare) equivale a B e P (palatale) a L, così ogni dente usa le cinque facce M, O, D, B, L.
const surfaceAlias = { V: 'B', P: 'L' };
const surfaceOrder = 'MODBL';

export function normalizeSurfaces(value = '') {
  const set = new Set([...value.toUpperCase()].map(letter => surfaceAlias[letter] ?? letter).filter(letter => surfaceOrder.includes(letter)));
  return [...surfaceOrder].filter(letter => set.has(letter)).join('');
}

// Con più prestazioni sulla stessa faccia prevale quella da eseguire, poi la condizione, poi la più recente.
const statusRank = { planned: 3, condition: 2 };

function paint(item, status, surfaces) {
  const stronger = current => !current || (statusRank[status] ?? 1) >= (statusRank[current] ?? 1);
  const faces = normalizeSurfaces(surfaces);
  if (!faces) {
    if (stronger(item.whole)) item.whole = status;
    return;
  }
  item.faces ??= {};
  for (const face of faces) if (stronger(item.faces[face])) item.faces[face] = status;
}

/**
 * Prestazioni com'erano a una data: una prestazione completata dopo quel giorno torna da eseguire, se era già registrata.
 * Gli altri cambi di stato sono correzioni e valgono da sempre.
 */
export function proceduresAt(procedures, date, dayOf) {
  return procedures.flatMap(procedure => {
    if (procedure.voidedAt && dayOf(procedure.voidedAt) <= date) return [];
    if (procedure.date <= date) return [procedure];
    const completed = procedure.statusHistory?.some(event => event.fromStatus === 'planned' && event.toStatus === 'done');
    return completed && dayOf(procedure.createdAt) <= date ? [{ ...procedure, status: 'planned' }] : [];
  });
}

/** Piani e problemi com'erano a una data: una voce eseguita più tardi risulta ancora pianificata. */
export function plansAt(plans, procedures, date, dayOf) {
  return plans.filter(plan => dayOf(plan.createdAt) <= date).map(plan => ({ ...plan, lines: plan.lines.map(line => ({ ...line,
    completed: Boolean(line.completed) && !procedures.some(item => !item.voidedAt && item.code === line.code && item.tooth === line.tooth && item.date > date),
  })) }));
}
export const problemsAt = (problems, date) => problems.filter(problem => problem.onset <= date)
  .map(problem => ({ ...problem, status: problem.resolvedOn && problem.resolvedOn <= date ? 'resolved' : 'active' }));

/** `procedures` arriva dalla più recente. */
export function odontogramOverlay({ procedures = [], plans = [], problems = [] } = {}) {
  const teeth = new Map();
  const entry = tooth => {
    if (!teeth.has(tooth)) teeth.set(tooth, { tooth, surfaces: '', treated: 0, planned: [], problems: [], referred: [] });
    return teeth.get(tooth);
  };
  for (const procedure of [...procedures].reverse()) {
    if (!procedure.tooth) continue;
    const item = entry(procedure.tooth);
    paint(item, procedure.status ?? 'done', procedure.surfaces ?? '');
    // Da eseguire tra le prestazioni pianificate, condizioni tra i problemi; le riferite danno solo il colore.
    if (procedure.status === 'planned') {
      item.planned.push(procedure.label ?? procedure.code);
      continue;
    }
    if (procedure.status === 'condition') {
      item.problems.push(procedure.label ?? procedure.code);
      continue;
    }
    if (procedure.status === 'referred') {
      item.referred.push(procedure.label ?? procedure.code);
      continue;
    }
    item.treated += 1;
    item.surfaces = normalizeSurfaces(item.surfaces + (procedure.surfaces ?? ''));
  }
  for (const plan of plans) {
    if (plan.status === 'declined') continue;
    for (const line of plan.lines ?? []) {
      if (!line.tooth || line.completed) continue;
      entry(line.tooth).planned.push(line.label ?? line.code);
      paint(entry(line.tooth), 'planned', line.surfaces ?? '');
    }
  }
  for (const problem of problems) {
    if (!problem.tooth || problem.status !== 'active') continue;
    entry(problem.tooth).problems.push(problem.description);
  }
  return [...teeth.values()]
    .map(({ surfaces, treated, planned, problems: open, referred, faces, whole, tooth }) => ({
      tooth, ...(surfaces && { surfaces }), ...(treated && { treated }),
      ...(planned.length && { planned: [...new Set(planned)] }), ...(open.length && { problems: [...new Set(open)] }),
      ...(referred.length && { referred: [...new Set(referred)] }), ...(faces && { faces }), ...(whole && { whole }),
    }))
    .sort((a, b) => a.tooth.localeCompare(b.tooth));
}
