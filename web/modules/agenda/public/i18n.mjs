import { currencyText, defaultCurrency, studioCurrency } from './currency.mjs';
import { editionText, inProduction } from './edition.mjs';
import { portuguese } from './messages-pt.mjs';

const languages = new Map([
  ['it-IT', 'Italiano'],
  ['pt-AO', 'Português (Angola)'],
  ['pt-PT', 'Português (Portugal)'],
]);

export const defaultLocale = 'it-IT';
export const locale = normalizeLocale(globalThis.document?.documentElement.lang) ?? defaultLocale;

export function normalizeLocale(value) {
  const tag = value?.trim().toLowerCase().replaceAll('_', '-');
  if (tag === 'pt-ao') return 'pt-AO';
  if (tag === 'pt-pt' || tag === 'pt') return 'pt-PT';
  if (tag === 'it-it' || tag === 'it') return 'it-IT';
  return null;
}

export function requestLocale(cookie, acceptLanguage) {
  const preference = cookie?.split(';').map(value => value.trim()).find(value => value.startsWith('odw-locale='));
  const saved = normalizeLocale(preference?.slice('odw-locale='.length));
  if (saved) return saved;
  const requested = (acceptLanguage ?? '').split(',').map(entry => {
    const [tag, ...parameters] = entry.split(';').map(value => value.trim());
    const quality = parameters.find(value => value.startsWith('q='));
    return { locale: normalizeLocale(tag), quality: quality ? Number(quality.slice(2)) : 1 };
  });
  return requested.filter(entry => entry.locale && entry.quality > 0 && entry.quality <= 1)
    .sort((left, right) => right.quality - left.quality)[0]?.locale ?? defaultLocale;
}

// In Angola vale la grafia precedente all'Accordo ortografico: le consonanti mute restano («Acto», «Factura», «Recepção»).
// Ogni regola guarda l'inizio della parola, così «negativo», «demonstração» e «direita» non cambiano.
const angolanSpelling = [
  [/(?<!\p{L})(p)alavra-passe(?!\p{L})/giu, (word, initial) => initial === 'P' ? 'Senha' : 'senha'],
  [/(?<!\p{L})((?:des|in|re)?a)(?=tiv|tual|ção|ções|cion)/giu, '$1c'],
  [/(?<!\p{L})(a)(?=tos?(?!\p{L}))/giu, '$1c'],
  [/(?<!\p{L})(extra)(?=tos?(?!\p{L})|ção|ções)/giu, '$1c'],
  [/(?<!\p{L})(fa|fra)(?=tur)/giu, '$1c'],
  [/(?<!\p{L})(dire)(?=ção|ções|t[ao])/giu, '$1c'],
  [/(?<!\p{L})(corre)(?=ção|ções|t(?!or))/giu, '$1c'],
  [/(?<!\p{L})(sele|obje|respe|efe|ele|elé)(?=cion|ção|ções|t)/giu, '$1c'],
  [/(?<!\p{L})(rece)(?=ção|ções|cion)/giu, '$1p'],
  [/(?<!\p{L})(re)(?=tific)/giu, '$1c'],
  [/(?<!\p{L})(cara)(?=teres(?!\p{L}))/giu, '$1c'],
];

function inAngolanPortuguese(text) {
  return angolanSpelling.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), text);
}

function localize(language, message, values, currency) {
  const key = message.trim();
  // Solo le lingue portoghesi hanno traduzioni; le altre lingue di contatto ricevono il testo in italiano.
  const translated = (language === 'pt-PT' || language === 'pt-AO') && Object.hasOwn(portuguese, key) ? portuguese[key] : key;
  const spelled = language === 'pt-AO' && translated !== key ? inAngolanPortuguese(translated) : translated;
  // Solo i testi dell'applicazione cambiano valuta: ciò che scrive l'utente non è tra le chiavi e resta com'è.
  const localized = Object.hasOwn(portuguese, key) ? currencyText(spelled, currency) : spelled;
  return message.replace(key, () => localized.replace(/\{(\d+)\}/g, (placeholder, index) => values[index] ?? placeholder));
}

export function translate(language, message, ...values) {
  return localize(language, message, values, defaultCurrency);
}

/** Come translate, con «EUR», «€» ed «euro» dei testi dell'applicazione nella valuta dello studio. */
export const translatorFor = (language, currency) => (message, ...values) => localize(language, message, values, currency);

export function t(message, ...values) {
  return localize(locale, editionText(message), values, studioCurrency);
}

// Valore registrato in italiano e mostrato nella lingua scelta. La descrizione di uno storno è salvata come «Storno: …»:
// si traducono il prefisso e, se è una voce nota, la descrizione del movimento originale.
export function translateValue(value, translator = t) {
  const text = String(value);
  const reversed = /^Storno: (.+)$/s.exec(text);
  return reversed ? translator('Storno: {0}').replace('{0}', () => translator(reversed[1])) : translator(text);
}

export const escapeHtml = text => text.replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);

// Only static application markup is passed here. User content is rendered separately with textContent.
export function translateMarkup(markup, language = locale, production = inProduction, currency = studioCurrency) {
  const render = value => {
    const translated = localize(language, editionText(value, production), [], currency);
    return translated === value ? value : escapeHtml(translated);
  };
  return markup.replace(/<!--[\s\S]*?-->|<(?:[^>"']|"[^"]*"|'[^']*')*>|[^<]+/g, token => {
    if (token.startsWith('<!--')) return token;
    if (!token.startsWith('<')) return render(token);
    return token.replace(/(\s(?:aria-label|title|placeholder|alt)=")([^"]*)"/g,
      (_, opening, value) => opening + render(value) + '"');
  });
}

export function renderLocalizedPage(markup, language, path, { production = false, currency = defaultCurrency } = {}) {
  const options = [...languages].map(([value, name]) =>
    `<option value="${value}" lang="${value}"${value === language ? ' selected' : ''}>${name}</option>`).join('');
  const label = escapeHtml(translate(language, 'Lingua'));
  const submit = escapeHtml(translate(language, 'Cambia lingua'));
  const picker = `<form class="locale-picker" method="get" action="${path}">
    <label for="app-locale">${label}</label>
    <select id="app-locale" name="lang">${options}</select>
    <button type="submit">${submit}</button>
  </form>`;
  return translateMarkup(markup, language, production, currency)
    .replace('<html lang="it">', `<html lang="${language}"${production ? ' data-edition="production"' : ''}${currency === defaultCurrency ? '' : ` data-currency="${currency}"`}>`)
    .replace('<div data-language-picker></div>', picker);
}

const dynamicErrors = [
  [/^Inserisci un prezzo da 0,01 a (.+), oppure lascialo vuoto per usare il listino dello studio\.$/,
    (language, [limit]) => translate(language, 'Inserisci un prezzo da 0,01 a {0}, oppure lascialo vuoto per usare il listino dello studio.', limit)],
  [/^L’obiettivo orario è un importo tra 0 e (.+)\.$/,
    (language, [limit]) => translate(language, 'L’obiettivo orario è un importo tra 0 e {0}.', limit)],
  [/^([^:]{1,40}): indirizzo non valido: (.+)$/s,
    (language, [label, address]) => translate(language, '{0}: indirizzo non valido: {1}', translate(language, label), address)],
  [/^([^:]{1,40}): al massimo (\d+) allegati\.$/,
    (language, [label, total]) => translate(language, '{0}: al massimo {1} allegati.', translate(language, label), total)],
  [/^Allegato non ammesso: (.+)$/,
    (language, [name]) => translate(language, 'Allegato non ammesso: {0}', name)],
  [/^(\S+): il paziente ha negato il consenso alle e-mail o risulta deceduto\.$/,
    (language, [address]) => translate(language, '{0}: il paziente ha negato il consenso alle e-mail o risulta deceduto.', address)],
  [/^Inserisci al massimo (\d+) destinatari\.$/,
    (language, [total]) => translate(language, 'Inserisci al massimo {0} destinatari.', total)],
  [/^Il periodo contabile è chiuso fino al (\d{4}-\d{2}-\d{2}): la distinta non si può registrare o modificare\.$/,
    (language, [date]) => translate(language, 'Il periodo contabile è chiuso fino al {0}: la distinta non si può registrare o modificare.', date)],
  [/^Il periodo contabile è chiuso fino al (\d{4}-\d{2}-\d{2}): il pagamento non si può registrare o modificare\.$/,
    (language, [date]) => translate(language, 'Il periodo contabile è chiuso fino al {0}: il pagamento non si può registrare o modificare.', date)],
  [/^«(.+)»: testo fino a 500 caratteri\.$/,
    (language, [name]) => translate(language, '«{0}»: testo fino a 500 caratteri.', name)],
  [/^«(.+)»: scegli una delle voci dell’elenco\.$/,
    (language, [name]) => translate(language, '«{0}»: scegli una delle voci dell’elenco.', name)],
  [/^«(.+)»: data non valida\.$/,
    (language, [name]) => translate(language, '«{0}»: data non valida.', name)],
  [/^«(.+)»: indica sì o no\.$/,
    (language, [name]) => translate(language, '«{0}»: indica sì o no.', name)],
  [/^«(.+)»: importo in centesimi non valido\.$/,
    (language, [name]) => translate(language, '«{0}»: importo in centesimi non valido.', name)],
  [/^La colonna «(.+)» non è più attiva\.$/,
    (language, [name]) => translate(language, 'La colonna «{0}» non è più attiva.', name)],
  [/^La colonna «(.+)» accetta un testo fino a 500 caratteri\.$/,
    (language, [name]) => translate(language, 'La colonna «{0}» accetta un testo fino a 500 caratteri.', name)],
  [/^La colonna «(.+)» accetta un numero\.$/,
    (language, [name]) => translate(language, 'La colonna «{0}» accetta un numero.', name)],
  [/^La colonna «(.+)» accetta sì o no\.$/,
    (language, [name]) => translate(language, 'La colonna «{0}» accetta sì o no.', name)],
  [/^Doppia prenotazione bloccata dalla regola «(.+)»\.$/,
    (language, [name]) => translate(language, 'Doppia prenotazione bloccata dalla regola «{0}».', name)],
  [/^Il campo aggiuntivo «(.+)» è disattivato e non si può modificare\.$/,
    (language, [name]) => translate(language, 'Il campo aggiuntivo «{0}» è disattivato e non si può modificare.', name)],
  [/^Il campo aggiuntivo «(.+)» accetta un testo di massimo 255 caratteri\.$/,
    (language, [name]) => translate(language, 'Il campo aggiuntivo «{0}» accetta un testo di massimo 255 caratteri.', name)],
  [/^Scegli una delle scelte del campo aggiuntivo «(.+)»\.$/,
    (language, [name]) => translate(language, 'Scegli una delle scelte del campo aggiuntivo «{0}».', name)],
  [/^Il campo aggiuntivo «(.+)» accetta solo sì o no\.$/,
    (language, [name]) => translate(language, 'Il campo aggiuntivo «{0}» accetta solo sì o no.', name)],
  ...['Segnaposto non riconosciuto: {0}.', 'Parametro di ricerca non supportato: {0}.', 'Modificatore non supportato: {0}.',
    'Valore del parametro {0} non valido.', 'Compila i campi obbligatori prima di firmare: {0}.', '{0}: risposta non valida.',
    'Prestazioni in corso su più visite: {0}. La pratica si invia quando sono concluse.', 'Connessione HL7 non riuscita: {0}.',
    'Lo schema {0}: non è tra quelli ammessi dal server (OPENDENTAL_PROGRAM_LINK_SCHEMES).'].map(message => [
    new RegExp('^' + message.replace(/[.()]/g, '\\$&').replace('{0}', '(.+)') + '$'),
    (language, [value]) => translate(language, message, value),
  ]),
  [/^Per l’invio elettronico completa: (.+)\.$/,
    (language, [fields]) => translate(language, 'Per l’invio elettronico completa: {0}.', translate(language, fields))],
  [/^Per la fattura elettronica mancano: (.+)\.$/,
    (language, [fields]) => translate(language, 'Per la fattura elettronica mancano: {0}.',
      fields.split(', ').map(field => translate(language, field)).join(', '))],
  [/^Colonne non riconosciute: (.+)\.$/s,
    (language, [names]) => translate(language, 'Colonne non riconosciute: {0}.', names)],
  [/^Ripetizione: indica un intervallo da 1 a (\d+)\.$/, (language, [maximum]) => translate(language, 'Ripetizione: indica un intervallo da 1 a {0}.', maximum)],
  [/^Nome: da 1 a (\d+) caratteri senza caratteri di controllo\.$/,
    (language, [maximum]) => translate(language, 'Nome: da 1 a {0} caratteri senza caratteri di controllo.', maximum)],
  [/^Puoi configurare al massimo (\d+) (voci|listini)\.$/,
    (language, [maximum, kind]) => translate(language, 'Puoi configurare al massimo {0} ' + kind + '.', maximum)],
  [/^([^:]+): valore non valido \(massimo (\d+) caratteri\)\.$/,
    (language, [field, maximum]) => translate(language, '{0}: valore non valido (massimo {1} caratteri).', translate(language, field), maximum)],
  [/^Il pagamento è nel periodo contabile chiuso fino al (\d{4}-\d{2}-\d{2}): l’imputazione non si può modificare\.$/,
    (language, [date]) => translate(language, 'Il pagamento è nel periodo contabile chiuso fino al {0}: l’imputazione non si può modificare.', date)],
  [/^Il periodo contabile è chiuso fino al (\d{4}-\d{2}-\d{2}): il movimento non si può modificare\.$/,
    (language, [date]) => translate(language, 'Il periodo contabile è chiuso fino al {0}: il movimento non si può modificare.', date)],
  [/^Il periodo contabile è chiuso fino al (\d{4}-\d{2}-\d{2}): registra il movimento con una data successiva\.$/,
    (language, [date]) => translate(language, 'Il periodo contabile è chiuso fino al {0}: registra il movimento con una data successiva.', date)],
  [/^Il tuo gruppo può registrare e correggere movimenti fino a (\d+) giorni fa\.$/,
    (language, [days]) => translate(language, 'Il tuo gruppo può registrare e correggere movimenti fino a {0} giorni fa.', days)],
  [/^Voce (\d+): (dati non validi\.|scegli prestazione e priorità valide\.|scegli un dente con numerazione FDI valida\.|superfici non valide, usa le lettere M, O, D, B, L, V, P senza ripetizioni e indica il dente\.|inserisci una quantità e un prezzo unitario validi\.)$/,
    (language, [number, detail]) => translate(language, 'Voce {0}: ' + detail, number)],
  [/^([^:]+): indica un valore valido\.$/, (language, [field]) => translate(language, '{0}: indica un valore valido.', translate(language, field))],
  [/^([^:]+): (inserisci un testo valido\.|campo obbligatorio\.)$/,
    (language, [field, detail]) => translate(language, '{0}: ' + detail, translate(language, field))],
  [/^([^:]+): (obbligatorio, )?massimo (\d+) caratteri\.$/,
    (language, [field, required = '', maximum]) =>
      translate(language, '{0}: ' + required + 'massimo {1} caratteri.', translate(language, field), maximum)],
  [/^([^:]+): (inserisci un importo valido)\.$/, (language, [label, rest]) => translate(language, `{0}: ${rest}.`, translate(language, label))],
  [/^([^:]+): inserisci un numero (intero )?da 0 a (\d+)\.$/, (language, [label, integer = '', maximum]) => translate(language, `{0}: inserisci un numero ${integer}da 0 a {1}.`, translate(language, label), maximum)],
  [/^([^:]+): (inserisci al massimo|inserisci un testo di massimo) (\d+) (caratteri(?: senza caratteri di controllo)?\.)$/,
    (language, [field, detail, maximum, unit]) =>
      translate(language, '{0}: ' + detail + ' {1} ' + unit, translate(language, field), maximum)],
];

export function translateError(language, message, currency = defaultCurrency) {
  if (language === defaultLocale) return localize(language, message, [], currency);
  for (const [pattern, render] of dynamicErrors) {
    const match = pattern.exec(message);
    if (match) return render(language, match.slice(1));
  }
  return localize(language, message, [], currency);
}
