// Calcolo dei benefici assicurativi: franchigia, percentuali per prestazione, massimali e coordinamento.
// Tutti gli importi sono centesimi interi; i prodotti per i punti base restano BigInt fino all'arrotondamento.

const bps = 10_000n;

function roundBps(value) {
  return Number((value + bps / 2n) / bps);
}

// Stima della quota di una copertura su un insieme di righe { code, amountCents }.
// used: { benefitCents, deductibleCents } già impegnati nell'anno di beneficio.
export function coverageShare(coverage, rules, lines, used = { benefitCents: 0, deductibleCents: 0 }) {
  let deductibleLeft = Math.max(0, coverage.deductibleCents - used.deductibleCents);
  let raw = 0n;
  const detail = lines.map(({ code, amountCents, coveredCents = amountCents, coverageBps, quantity = 1, coveredQuantity = quantity,
    restriction }) => {
    const rate = coverageBps ?? rules.get(code) ?? coverage.coverageBps;
    const deductibleCents = rate > 0 ? Math.min(coveredCents, deductibleLeft) : 0;
    deductibleLeft -= deductibleCents;
    const lineRaw = BigInt(coveredCents - deductibleCents) * BigInt(rate);
    raw += lineRaw;
    return { code, amountCents, coverageBps: rate, deductibleCents, insuranceCents: roundBps(lineRaw),
      ...(coveredCents !== amountCents && { coveredCents }),
      ...(coveredQuantity !== quantity && { coveredQuantity }),
      ...(restriction && { restriction }) };
  });
  let insuranceCents = roundBps(raw);
  let annualRemainingCents = null;
  if (coverage.annualMaxCents !== null) {
    annualRemainingCents = Math.max(0, coverage.annualMaxCents - used.benefitCents);
    insuranceCents = Math.min(insuranceCents, annualRemainingCents);
  }
  if (coverage.limitCents !== null) insuranceCents = Math.min(insuranceCents, coverage.limitCents);
  const deductibleCents = detail.reduce((total, line) => total + line.deductibleCents, 0);
  return { insuranceCents, deductibleCents, annualRemainingCents, lines: detail };
}

// Coordinamento: la secondaria copre al massimo la quota rimasta al paziente dopo la primaria.
export function coordinate(totalCents, shares) {
  let remaining = totalCents;
  const result = shares.map(share => {
    const insuranceCents = Math.min(share.insuranceCents, remaining);
    remaining -= insuranceCents;
    return { ...share, insuranceCents };
  });
  return { totalCents, insuranceCents: totalCents - remaining, patientCents: remaining, coverages: result };
}
