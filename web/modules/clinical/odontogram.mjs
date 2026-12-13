// Sovrapposizione grafica dell'odontogramma: superfici trattate, prestazioni pianificate e problemi aperti per dente.
// V (vestibolare) equivale a B e P (palatale) a L, così ogni dente usa le cinque facce M, O, D, B, L.
const surfaceAlias = { V: 'B', P: 'L' };
const surfaceOrder = 'MODBL';

export function normalizeSurfaces(value = '') {
  const set = new Set([...value.toUpperCase()].map(letter => surfaceAlias[letter] ?? letter).filter(letter => surfaceOrder.includes(letter)));
  return [...surfaceOrder].filter(letter => set.has(letter)).join('');
}

export function odontogramOverlay({ procedures = [], plans = [], problems = [] } = {}) {
  const teeth = new Map();
  const entry = tooth => {
    if (!teeth.has(tooth)) teeth.set(tooth, { tooth, surfaces: '', treated: 0, planned: [], problems: [] });
    return teeth.get(tooth);
  };
  for (const procedure of procedures) {
    if (!procedure.tooth) continue;
    const item = entry(procedure.tooth);
    // Da eseguire tra le prestazioni pianificate, condizioni tra i problemi; le prestazioni riferite non segnano il dente.
    if (procedure.status === 'planned') {
      item.planned.push(procedure.label ?? procedure.code);
      continue;
    }
    if (procedure.status === 'condition') {
      item.problems.push(procedure.label ?? procedure.code);
      continue;
    }
    if (procedure.status === 'referred') continue;
    item.treated += 1;
    item.surfaces = normalizeSurfaces(item.surfaces + (procedure.surfaces ?? ''));
  }
  for (const plan of plans) {
    if (plan.status === 'declined') continue;
    for (const line of plan.lines ?? []) {
      if (!line.tooth || line.completed) continue;
      entry(line.tooth).planned.push(line.label ?? line.code);
    }
  }
  for (const problem of problems) {
    if (!problem.tooth || problem.status !== 'active') continue;
    entry(problem.tooth).problems.push(problem.description);
  }
  return [...teeth.values()]
    .map(({ surfaces, treated, planned, problems: open, tooth }) => ({
      tooth, ...(surfaces && { surfaces }), ...(treated && { treated }),
      ...(planned.length && { planned: [...new Set(planned)] }), ...(open.length && { problems: [...new Set(open)] }),
    }))
    .sort((a, b) => a.tooth.localeCompare(b.tooth));
}
