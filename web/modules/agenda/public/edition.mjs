// Modalità di produzione: ogni scritta che presenta l'applicazione come dimostrazione ha qui il testo da usare con i dati reali.
// Un testo vuoto toglie la scritta. Le chiavi sono i testi italiani di partenza, prima della traduzione.
// Restano le avvertenze su valore fiscale e ricette: toglierle richiede le verifiche del Paese in cui si usa il programma.
export const productionTexts = new Map([
  ['Demo · dati fittizi', ''],
  ['Usa soltanto dati fittizi.', ''],
  ['Registra soltanto importi fittizi.', ''],
  ['Registra soltanto coperture fittizie.', ''],
  ['Simulazione con dati fittizi. Scegli «Tutte le coperture» per applicare franchigia, percentuali per prestazione, massimale annuo residuo e coordinamento tra primaria e secondaria.',
    'Scegli «Tutte le coperture» per applicare franchigia, percentuali per prestazione, massimale annuo residuo e coordinamento tra primaria e secondaria.'],
  ['Pagamento simulato', 'Pagamento'],
  ['File dimostrativi', 'File'],
  ['Esporta gli appuntamenti e le prestazioni dimostrative del paziente in JSON.', 'Esporta gli appuntamenti e le prestazioni del paziente in JSON.'],
  ['Aggiungi firma dimostrativa', 'Aggiungi firma'],
  ['Studio odontoiatrico dimostrativo', 'Studio odontoiatrico'],
  ['Documento dimostrativo con dati fittizi.', ''],
  ['Documento dimostrativo con dati fittizi, senza valore fiscale.', 'Documento senza valore fiscale.'],
  ['Documento dimostrativo con dati fittizi, non valido come ricetta.', 'Documento non valido come ricetta.'],
  ['Prestazioni sanitarie: operazione esente IVA (testo dimostrativo).', 'Prestazioni sanitarie: operazione esente IVA.'],
]);

export const inProduction = globalThis.document?.documentElement.dataset?.edition === 'production';

export function editionText(message, production = inProduction) {
  const key = message.trim();
  return production && productionTexts.has(key) ? message.replace(key, () => productionTexts.get(key)) : message;
}
