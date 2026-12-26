// Valuta dello studio: simbolo, nome e scala degli importi. Tutte le valute hanno due decimali e gli importi restano in centesimi.
// `scale` porta alla valuta i limiti pensati per l'euro (un kwanza vale circa un millesimo di euro).
// Per aggiungere una valuta a due decimali basta una riga; `label` vale per tutte le lingue.
export const currencies = new Map([
  ['EUR', { symbol: '€', label: 'Euro (€)', singular: 'euro', plural: 'euros', scale: 1, rounding: [1, 10, 50, 100, 500] }],
  ['AOA', { symbol: 'Kz', label: 'Kwanza angolano (Kz)', singular: 'kwanza', plural: 'kwanzas', scale: 1000, rounding: [100, 1000, 5000, 10_000, 50_000] }],
]);
export const defaultCurrency = 'EUR';
export const isCurrency = value => typeof value === 'string' && currencies.has(value);

// La pagina dichiara la valuta solo quando non è l'euro.
export const studioCurrency = isCurrency(globalThis.document?.documentElement.dataset?.currency)
  ? document.documentElement.dataset.currency : defaultCurrency;
export const currencySymbol = (currency = studioCurrency) => currencies.get(currency).symbol;
/** Unità scritta nelle intestazioni: «EUR» come nei file già in uso, «Kz» per il kwanza. */
export const currencyUnit = (currency = studioCurrency) => currency === defaultCurrency ? currency : currencySymbol(currency);

/** Formato degli importi nella lingua indicata: con il simbolo locale («Kz», non «AOA»). */
export function moneyFormat(language, currency = studioCurrency) {
  return new Intl.NumberFormat(language, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' });
}

/** Importo senza separatore delle migliaia, per i messaggi di testo: «12,50 €». */
export const plainMoney = (cents, currency = studioCurrency) => (Number(cents) / 100).toFixed(2).replace('.', ',') + ' ' + currencySymbol(currency);

/** Limiti in centesimi: prezzo di una voce, importo generico e obiettivo orario. */
export function moneyLimits(currency = studioCurrency) {
  const { scale } = currencies.get(currency);
  return { price: 100_000_000 * scale, amount: Math.max(10_000_000_000, 100_000_000 * scale), hourly: 10_000_000 * scale };
}
/** Margine sinistro di un grafico: quello solito, più largo se le cifre dell'asse sono lunghe (caratteri da 11 px). */
export const axisMargin = (labels, minimum) => Math.max(minimum, Math.ceil(Math.max(0, ...labels.map(label => label.length)) * 6.2) + 10);

const thousands = value => String(value).replace(/\B(?=(\d{3})+$)/g, '.');
/** Limite intero scritto per esteso: «1.000.000 €». */
export const limitText = (cents, currency = studioCurrency) => thousands(cents / 100) + ' ' + currencySymbol(currency);
/** Passi di arrotondamento dei listini, in centesimi; il quarto è quello proposto. */
export const roundingSteps = (currency = studioCurrency) => currencies.get(currency).rounding;
export const roundingOptions = (currency = studioCurrency) => roundingSteps(currency).map((step, index) =>
  `<option value="${step}"${index === 3 ? ' selected' : ''}>${plainMoney(step, currency)}</option>`).join('');

/** Testo dell'applicazione scritto per l'euro («Importo in EUR») nella valuta indicata. Non va usato sui testi scritti dagli utenti. */
export function currencyText(text, currency = studioCurrency) {
  if (currency === defaultCurrency) return text;
  const { symbol, singular, plural } = currencies.get(currency);
  return text.replace(/\bEUR\b|€/g, symbol).replace(/\beuro\b/g, singular).replace(/\beuros\b/g, plural);
}
