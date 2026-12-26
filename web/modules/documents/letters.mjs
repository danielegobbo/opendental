import { editionText } from '../agenda/public/edition.mjs';
import { translate } from '../agenda/public/i18n.mjs';
import { fillDocumentFields } from './templates.mjs';

// Lettere da modello (invio a specialista, certificato di presenza, istruzioni post-intervento) e PDF di solo testo.
export const letterTemplates = {
  referral: { title: 'Lettera di invio a specialista', folder: 'referti' },
  attendance: { title: 'Certificato di presenza', folder: 'amministrativi' },
  postop: { title: 'Istruzioni post-intervento', folder: 'referti' },
};

function field(value, label, maximum, required = false) {
  const result = typeof value === 'string' ? value.trim() : '';
  if ((required && !result) || result.length > maximum || /[\u0000-\u0009\u000b-\u001f\u007f]/.test(result)) {
    throw new TypeError(`${label}: inserisci un testo di massimo ${maximum} caratteri.`);
  }
  return result;
}

// Restituisce titolo e paragrafi già compilati. I modelli dell'app seguono la lingua indicata; il testo dei modelli dello studio resta com'è.
export function renderLetter(template, { patient, date, recipient, note, author, clinic, custom, language = 'it-IT', production = false }) {
  const definition = custom ?? (Object.hasOwn(letterTemplates, template) ? letterTemplates[template] : undefined);
  if (!definition) throw new TypeError('Scegli un modello di lettera valido.');
  const say = (text, ...values) => translate(language, editionText(text, production), ...values);
  const footer = say('Documento dimostrativo con dati fittizi.');
  const to = field(recipient, 'Destinatario', 120, template === 'referral');
  const text = field(note, 'Testo aggiuntivo', 1500, template === 'referral');
  const name = patient.firstName + ' ' + patient.lastName;
  const born = patient.birthDate ? say(', nato/a il {0}', patient.birthDate.split('-').reverse().join('/')) : '';
  const day = date.split('-').reverse().join('/');
  const studio = clinic ?? say('Studio odontoiatrico dimostrativo');
  const body = custom ? fillDocumentFields(custom.text, {
    paziente: name, destinatario: to, nota: text, data: day, autore: author, studio,
  }).split('\n') : {
    referral: () => [say('Gentile {0},', to), say('le invio {0}{1} per una valutazione specialistica.', name, born), say('Motivo dell’invio: {0}', text),
      say('Resto a disposizione per ogni chiarimento e la ringrazio per la collaborazione.')],
    attendance: () => [say('Si certifica che {0}{1} è stato/a presente presso questo studio in data {2} per prestazioni odontoiatriche.', name, born, day),
      ...(text ? [text] : []), say('Il presente certificato è rilasciato su richiesta dell’interessato/a per gli usi consentiti.')],
    postop: () => [say('Istruzioni per {0} dopo l’intervento del {1}:', name, day),
      ...['Non sciacquare e non bere bevande calde nelle prime 24 ore.', 'In caso di sanguinamento, mordere una garza sterile per 30 minuti.',
        'Evitare fumo e alcol per almeno 48 ore.', 'Assumere i farmaci solo come prescritto.',
        'Contattare lo studio in caso di febbre, gonfiore crescente o dolore intenso.'].map(line => '- ' + say(line)),
      ...(text ? [say('Note: {0}', text)] : [])],
  }[template]();
  return {
    title: custom ? definition.title : say(definition.title), folder: definition.folder, ...(custom && { version: custom.version }),
    paragraphs: [studio, day, ...(to && template !== 'referral' ? [say('Alla c.a. di {0}', to)] : []), '', ...body, '', author,
      ...(footer ? [footer] : [])],
  };
}

const winAnsi = new Map([['€', 0x80], ['‘', 0x91], ['’', 0x92], ['“', 0x93], ['”', 0x94], ['–', 0x96], ['—', 0x97], ['…', 0x85]]);
function encode(text) {
  const bytes = [];
  for (const char of text) {
    const code = winAnsi.get(char) ?? char.codePointAt(0);
    const byte = code <= 0xff ? code : 0x3f;
    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) bytes.push(0x5c);
    bytes.push(byte);
  }
  return Buffer.from(bytes);
}

function wrap(paragraph, width) {
  if (!paragraph) return [''];
  const lines = [];
  let line = '';
  for (const word of paragraph.split(/\s+/)) {
    if (line && (line + ' ' + word).length > width) { lines.push(line); line = word; }
    else line = line ? line + ' ' + word : word;
  }
  return [...lines, line];
}

// PDF 1.4 A4, Helvetica con codifica WinAnsi, impaginazione automatica su più pagine.
export function textPdf(title, paragraphs) {
  const lines = paragraphs.flatMap(paragraph => wrap(paragraph, 88));
  const perPage = 48;
  const pages = [];
  for (let index = 0; index < Math.max(lines.length, 1); index += perPage) pages.push(lines.slice(index, index + perPage));
  const objects = [];
  const add = content => objects.push(Buffer.isBuffer(content) ? content : Buffer.from(content, 'latin1')) && objects.length;
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add('');
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const pageIds = pages.map((pageLines, pageIndex) => {
    const parts = [Buffer.from('BT /F2 15 Tf 56 790 Td ('), encode(pageIndex === 0 ? title : title + ' (segue)'), Buffer.from(') Tj ET\n')];
    pageLines.forEach((line, index) => parts.push(Buffer.from(`BT /F1 11 Tf 56 ${760 - index * 15} Td (`), encode(line), Buffer.from(') Tj ET\n')));
    const stream = Buffer.concat(parts);
    const contentId = add(Buffer.concat([Buffer.from(`<< /Length ${stream.length} >>\nstream\n`), stream, Buffer.from('\nendstream')]));
    return add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`);
  });
  objects[1] = Buffer.from(`<< /Type /Pages /Kids [${pageIds.map(id => id + ' 0 R').join(' ')}] /Count ${pageIds.length} >>`, 'latin1');
  const chunks = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offsets = [];
  let length = chunks[0].length;
  objects.forEach((object, index) => {
    offsets.push(length);
    const chunk = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), object, Buffer.from('\nendobj\n')]);
    chunks.push(chunk);
    length += chunk.length;
  });
  const xref = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`, ...offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n')].join('');
  chunks.push(Buffer.from(xref + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`, 'latin1'));
  return Buffer.concat(chunks);
}

/** Intestazione delle lettere dai dati dello studio, se compilati. */
export function letterClinic(profile) {
  const address = [profile.street, [profile.postalCode, profile.city].filter(Boolean).join(' '), profile.province && '(' + profile.province + ')']
    .filter(Boolean).join(' ');
  const contacts = [profile.phone, profile.email].filter(Boolean).join(' · ');
  return profile.name ? { clinic: [profile.name, address, contacts].filter(Boolean).join(' · ') } : {};
}
