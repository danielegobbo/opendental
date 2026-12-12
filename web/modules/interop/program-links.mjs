import { randomUUID } from 'node:crypto';

// Collegamenti a programmi terzi (Program Links di Open Dental): avviano imaging, telecamere intraorali e altri
// programmi passando i dati del paziente con un URL, un protocollo personalizzato o un file di avvio scaricato.
export class ProgramLinkError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const programLinkKinds = ['url', 'protocol', 'file'];
export const programLinkLocations = ['patient', 'clinical', 'documents'];
export const programLinkPlaceholders = ['id', 'reference', 'firstName', 'lastName', 'fullName', 'birthDate', 'birthDateCompact',
  'birthDateIt', 'sex', 'phone', 'email', 'address', 'city', 'postalCode', 'country'];
// Schemi mai ammessi come protocollo personalizzato: eseguono codice nel browser, leggono file o duplicano il tipo URL.
const forbiddenSchemes = new Set(['javascript', 'vbscript', 'data', 'file', 'blob', 'about', 'filesystem', 'http', 'https',
  'ws', 'wss', 'ftp', 'chrome', 'edge', 'view-source', 'ms-msdt', 'search-ms', 'ms-officecmd', 'jar', 'mhtml', 'res']);
const fileTypes = new Map([
  ['bat', { type: 'application/octet-stream', script: true }],
  ['cmd', { type: 'application/octet-stream', script: true }],
  ['txt', { type: 'text/plain; charset=utf-8' }],
  ['ini', { type: 'text/plain; charset=utf-8' }],
  ['xml', { type: 'application/xml; charset=utf-8', xml: true }],
]);
const sexCodes = { female: 'F', male: 'M', other: 'O', unknown: 'U' };
const maxLinks = 50;
const placeholderPattern = /\{([^{}]*)\}/g;

// Schemi personalizzati ammessi dall'amministratore del server (OPENDENTAL_PROGRAM_LINK_SCHEMES, separati da virgola).
export function parseAllowedSchemes(value = '') {
  const schemes = String(value).split(',').map(item => item.trim().toLowerCase()).filter(Boolean);
  for (const scheme of schemes) {
    if (!/^[a-z][a-z0-9+.-]{1,31}$/.test(scheme) || forbiddenSchemes.has(scheme)) {
      throw new TypeError('OPENDENTAL_PROGRAM_LINK_SCHEMES contiene uno schema non ammesso: ' + scheme + '.');
    }
  }
  return [...new Set(schemes)];
}

function text(value, label, maximum, { required = false } = {}) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string' || value.trim().length > maximum || (required && !value.trim())) {
    throw new TypeError(label + ': inserisci un testo di massimo ' + maximum + ' caratteri.');
  }
  return value.trim();
}

function checkPlaceholders(template) {
  const stripped = template.replace(placeholderPattern, (match, name) => {
    if (!programLinkPlaceholders.includes(name)) throw new TypeError('Segnaposto non riconosciuto: {' + name + '}.');
    return '';
  });
  if (/[{}]/.test(stripped)) throw new TypeError('Il modello contiene parentesi graffe non chiuse.');
}

// Dati del paziente per il modello: tutti testo, mai undefined.
export function placeholderValues(patient) {
  const birthDate = patient.birthDate ?? '';
  return {
    id: patient.id, reference: patient.reference ?? '', firstName: patient.firstName ?? '', lastName: patient.lastName ?? '',
    fullName: [patient.firstName, patient.lastName].filter(Boolean).join(' '),
    birthDate, birthDateCompact: birthDate.replace(/-/g, ''),
    birthDateIt: birthDate ? birthDate.slice(8, 10) + '/' + birthDate.slice(5, 7) + '/' + birthDate.slice(0, 4) : '',
    sex: sexCodes[patient.sex] ?? '', phone: patient.phone ?? '', email: patient.email ?? '', address: patient.address ?? '',
    city: patient.city ?? '', postalCode: patient.postalCode ?? '', country: patient.country ?? '',
  };
}

function urlAuthority(template) {
  return /^https?:\/\/([^/?#]*)/i.exec(template)?.[1] ?? '';
}

// Valida un collegamento: tipo, modello, codifica, nome del file e posizioni dei pulsanti.
export function validateProgramLink(input, { allowedSchemes = [] } = {}) {
  if (!input || typeof input !== 'object') throw new TypeError('Dati del collegamento non validi.');
  const name = text(input.name, 'Nome', 60, { required: true });
  if (/\p{Cc}/u.test(name)) throw new TypeError('Nome: inserisci un testo di massimo 60 caratteri.');
  const kind = input.kind;
  if (!programLinkKinds.includes(kind)) throw new TypeError('Scegli il tipo: URL, protocollo personalizzato o file di avvio.');
  const enabled = input.enabled === undefined ? true : input.enabled;
  if (typeof enabled !== 'boolean') throw new TypeError('Indica se il collegamento è attivo.');
  const encoding = input.encoding ?? (kind === 'file' ? 'none' : 'url');
  if (!['url', 'none'].includes(encoding) || (kind === 'file' && encoding !== 'none')) {
    throw new TypeError('Codifica non valida: per URL e protocolli scegli codifica URL o nessuna; i file non usano la codifica URL.');
  }
  const locations = input.locations ?? ['patient'];
  if (!Array.isArray(locations) || !locations.length || locations.some(item => !programLinkLocations.includes(item))
    || new Set(locations).size !== locations.length) {
    throw new TypeError('Scegli dove mostrare il pulsante: scheda paziente, Cartella clinica o Documenti.');
  }
  const note = text(input.note, 'Nota', 200);
  const template = typeof input.template === 'string' ? (kind === 'file' ? input.template.replace(/\r\n?/g, '\n') : input.template.trim()) : '';
  let fileName = '';
  if (kind === 'file') {
    if (!template.trim() || template.length > 8000 || /[\0-\x08\x0b-\x1f\x7f]/.test(template)) {
      throw new TypeError('Modello del file: inserisci da 1 a 8000 caratteri senza caratteri di controllo.');
    }
    fileName = text(input.fileName, 'Nome del file', 60, { required: true });
    const extension = /^[A-Za-z0-9][A-Za-z0-9._-]{0,55}\.([A-Za-z]{3})$/.exec(fileName)?.[1]?.toLowerCase();
    if (!extension || !fileTypes.has(extension)) {
      throw new TypeError('Nome del file non valido: usa lettere, cifre, punto, trattino e l’estensione .bat, .cmd, .txt, .ini o .xml.');
    }
  } else {
    if (!template || template.length > 2000 || /[\s\p{Cc}]/u.test(template)) {
      throw new TypeError('Modello: inserisci un indirizzo di massimo 2000 caratteri, senza spazi.');
    }
    if (kind === 'url') {
      const authority = urlAuthority(template);
      if (!authority || /[{}@\\]/.test(authority)) {
        throw new TypeError('L’URL deve iniziare con http:// o https:// e un host fisso, senza segnaposto né credenziali.');
      }
      try {
        const parsed = new URL(template.replace(placeholderPattern, 'x'));
        if (!['http:', 'https:'].includes(parsed.protocol) || parsed.host !== new URL(template.slice(0, template.indexOf(authority) + authority.length)).host) {
          throw new TypeError();
        }
      } catch {
        throw new TypeError('L’URL deve iniziare con http:// o https:// e un host fisso, senza segnaposto né credenziali.');
      }
    } else {
      const scheme = /^([A-Za-z][A-Za-z0-9+.-]{1,31}):/.exec(template)?.[1]?.toLowerCase();
      if (!scheme || forbiddenSchemes.has(scheme)) {
        throw new TypeError('Il protocollo personalizzato non è ammesso: javascript:, data:, file: e simili non sono consentiti.');
      }
      if (!allowedSchemes.includes(scheme)) {
        throw new TypeError('Lo schema ' + scheme + ': non è tra quelli ammessi dal server (OPENDENTAL_PROGRAM_LINK_SCHEMES).');
      }
    }
  }
  checkPlaceholders(template);
  return { name, kind, enabled, template, encoding, fileName, locations, note };
}

// Valori nei file di comandi: solo lettere, cifre e pochi segni innocui, così nessun dato può aggiungere comandi.
const scriptSafe = value => value.replace(/[^\p{L}\p{N} .,'@+/_:-]/gu, '');
const xmlEscape = value => value.replace(/[<>&"']/g, char => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[char]);
const plain = value => value.replace(/[\p{Cc}]/gu, ' ');

// Applica il modello ai dati del paziente. Restituisce l'indirizzo da aprire oppure il file da scaricare.
export function renderProgramLink(link, patient, { allowedSchemes = [] } = {}) {
  if (!link.enabled) throw new ProgramLinkError(409, 'Il collegamento non è attivo.');
  const values = placeholderValues(patient);
  if (link.kind === 'file') {
    const extension = link.fileName.split('.').pop().toLowerCase();
    const { type, script, xml } = fileTypes.get(extension);
    const clean = script ? scriptSafe : xml ? value => xmlEscape(plain(value)) : plain;
    let content = link.template.replace(placeholderPattern, (match, name) => clean(values[name]));
    if (script) content = content.replace(/\n/g, '\r\n');
    return { kind: 'file', fileName: link.fileName, contentType: type, content };
  }
  const encode = link.encoding === 'url' ? encodeURIComponent : value => plain(value).replace(/\s+/g, '%20');
  const url = link.template.replace(placeholderPattern, (match, name) => encode(values[name]));
  // Controllo finale sul risultato: stesso schema e, per gli URL, stesso host del modello.
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new ProgramLinkError(422, 'Il collegamento non produce un indirizzo valido per questo paziente.');
  }
  if (link.kind === 'url') {
    const expected = new URL(link.template.replace(placeholderPattern, 'x'));
    if (parsed.protocol !== expected.protocol || parsed.host !== expected.host || parsed.username || parsed.password) {
      throw new ProgramLinkError(422, 'Il collegamento non produce un indirizzo valido per questo paziente.');
    }
  } else {
    const scheme = parsed.protocol.slice(0, -1).toLowerCase();
    if (forbiddenSchemes.has(scheme) || !allowedSchemes.includes(scheme)) {
      throw new ProgramLinkError(409, 'Lo schema del collegamento non è più ammesso dal server.');
    }
  }
  return { kind: link.kind, url };
}

export function attachProgramLinks(db, { write, allowedSchemes = () => [] }) {
  write(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS program_links (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
      kind TEXT NOT NULL CHECK (kind IN ('url', 'protocol', 'file')),
      template TEXT NOT NULL,
      encoding TEXT NOT NULL CHECK (encoding IN ('url', 'none')),
      file_name TEXT NOT NULL DEFAULT '',
      locations TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
      updated_at TEXT NOT NULL,
      updated_by TEXT NOT NULL
    ) STRICT`);
  });
  const columns = `id, name, enabled, kind, template, encoding, file_name AS fileName, locations, note, version,
    updated_at AS updatedAt, updated_by AS updatedBy`;
  const all = db.prepare(`SELECT ${columns} FROM program_links ORDER BY name COLLATE NOCASE, id`);
  const byId = db.prepare(`SELECT ${columns} FROM program_links WHERE id = ?`);
  const count = db.prepare('SELECT COUNT(*) AS total FROM program_links');
  const sameName = db.prepare('SELECT id FROM program_links WHERE name = ? COLLATE NOCASE AND id <> ?');
  const insert = db.prepare(`INSERT INTO program_links (id, name, enabled, kind, template, encoding, file_name, locations, note, updated_at, updated_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const update = db.prepare(`UPDATE program_links SET name = ?, enabled = ?, kind = ?, template = ?, encoding = ?, file_name = ?,
    locations = ?, note = ?, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ? AND version = ?`);
  const remove = db.prepare('DELETE FROM program_links WHERE id = ? AND version = ?');
  const publicRow = row => row && { ...row, enabled: Boolean(row.enabled), locations: JSON.parse(row.locations) };
  const schemes = () => (typeof allowedSchemes === 'function' ? allowedSchemes() : allowedSchemes);

  function current(id, version) {
    const existing = publicRow(byId.get(id));
    if (!existing) throw new ProgramLinkError(404, 'Collegamento non trovato.');
    if (version !== undefined && existing.version !== version) {
      throw new ProgramLinkError(409, 'Il collegamento è cambiato. Ricarica e riprova.');
    }
    return existing;
  }

  return {
    allowedSchemes: schemes,
    list: () => all.all().map(publicRow),
    // Collegamenti attivi, senza modello: bastano per i pulsanti dell'interfaccia.
    listEnabled: () => all.all().map(publicRow).filter(link => link.enabled)
      .map(({ id, name, kind, locations, fileName }) => ({ id, name, kind, locations, ...(fileName && { fileName }) })),
    get: id => publicRow(byId.get(id)),
    save(input, actor) {
      return write(() => {
        const id = input?.id;
        if (id !== undefined && (typeof id !== 'string' || !Number.isSafeInteger(input.version))) {
          throw new TypeError('Indica la versione del collegamento da modificare.');
        }
        const link = validateProgramLink(input, { allowedSchemes: schemes() });
        if (sameName.get(link.name, id ?? '')) throw new ProgramLinkError(409, 'Esiste già un collegamento con questo nome.');
        const now = new Date().toISOString();
        const by = actor?.name ?? 'Demo locale';
        const values = [link.name, Number(link.enabled), link.kind, link.template, link.encoding, link.fileName,
          JSON.stringify(link.locations), link.note, now, by];
        if (id === undefined) {
          if (count.get().total >= maxLinks) throw new ProgramLinkError(409, 'Sono già configurati 50 collegamenti.');
          const created = randomUUID();
          insert.run(created, ...values);
          return publicRow(byId.get(created));
        }
        current(id, input.version);
        update.run(...values, id, input.version);
        return publicRow(byId.get(id));
      });
    },
    remove(id, version) {
      if (!Number.isSafeInteger(version)) throw new TypeError('Indica la versione del collegamento da modificare.');
      return write(() => {
        const existing = current(id, version);
        remove.run(id, version);
        return existing;
      });
    },
    // Il collegamento deve essere attivo e previsto nella posizione da cui parte il pulsante.
    launch(id, patient, location) {
      const link = publicRow(byId.get(id));
      if (!link) throw new ProgramLinkError(404, 'Collegamento non trovato.');
      if (location !== undefined && !link.locations.includes(location)) {
        throw new ProgramLinkError(409, 'Il collegamento non è previsto in questa schermata.');
      }
      return { link, result: renderProgramLink(link, patient, { allowedSchemes: schemes() }) };
    },
  };
}
