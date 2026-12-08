export const demoProcedures = [
  { code: 'DEMO-VISITA', label: 'Visita', priceCents: 4000 },
  { code: 'DEMO-IGIENE', label: 'Igiene', priceCents: 6000 },
  { code: 'DEMO-RESTAURO', label: 'Restauro', priceCents: 6000 },
  { code: 'DEMO-URGENZA', label: 'Visita di urgenza', priceCents: 5000 },
  { code: 'DEMO-RX-PERIAPICALE', label: 'Radiografia periapicale', priceCents: 1500 },
  { code: 'DEMO-ESTRAZIONE-SEMPLICE', label: 'Estrazione semplice', priceCents: 7500 },
];

export const demoProcedure = code => demoProcedures.find(procedure => procedure.code === code);
