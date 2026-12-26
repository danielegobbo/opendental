// Dati anagrafici dello studio: intestazione di documenti e dati del cedente nella FatturaPA.
// Campi vuoti finché non vengono compilati in Gestione; la FatturaPA usa allora le variabili d'ambiente.
import { studioClock } from './clock.mjs';

const fields = {
  name: ['Denominazione', 80], street: ['Indirizzo', 80], postalCode: ['CAP', 10], city: ['Città', 60], province: ['Provincia', 2],
  phone: ['Telefono', 40], email: ['E-mail', 120], vatNumber: ['Partita IVA', 11], taxCode: ['Codice fiscale', 16],
  taxRegime: ['Regime fiscale', 4],
};
const columns = {
  name: 'name', street: 'street', postalCode: 'postal_code', city: 'city', province: 'province', phone: 'phone', email: 'email',
  vatNumber: 'vat_number', taxCode: 'tax_code', taxRegime: 'tax_regime',
};

function value(body, key) {
  const [label, maximum] = fields[key];
  const text = body[key] ?? '';
  if (typeof text !== 'string' || text.trim().length > maximum || /[\p{Cc}\p{Bidi_Control}]/u.test(text)) {
    throw new TypeError(`${label}: massimo ${maximum} caratteri senza caratteri di controllo.`);
  }
  return text.trim();
}

export function attachStudioProfile(db, transaction, StudioError) {
  db.exec(`CREATE TABLE IF NOT EXISTS studio_profile (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    ${Object.values(columns).map(column => column + " TEXT NOT NULL DEFAULT ''").join(',\n    ')},
    version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
  ) STRICT;`);
  transaction(() => db.prepare('INSERT INTO studio_profile (id) VALUES (1) ON CONFLICT (id) DO NOTHING').run());
  const read = db.prepare(`SELECT ${Object.entries(columns).map(([key, column]) => column + ' AS ' + key).join(', ')}, version
    FROM studio_profile WHERE id = 1`);
  const update = db.prepare(`UPDATE studio_profile SET ${Object.values(columns).map(column => column + ' = ?').join(', ')},
    version = version + 1 WHERE id = 1 AND version = ?`);

  const profile = {
    get: () => ({ ...read.get() }),
    save(body) {
      if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati dello studio.');
      const next = Object.fromEntries(Object.keys(fields).map(key => [key, value(body, key)]));
      next.province = next.province.toUpperCase();
      next.vatNumber = next.vatNumber.replace(/\s/g, '');
      next.taxCode = next.taxCode.toUpperCase();
      if (next.vatNumber && !/^\d{11}$/.test(next.vatNumber)) throw new TypeError('La partita IVA deve avere 11 cifre.');
      if (next.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(next.email)) throw new TypeError('Inserisci un indirizzo e-mail valido.');
      if (next.province && !/^[A-Z]{2}$/.test(next.province)) throw new TypeError('La provincia ha due lettere, per esempio RM.');
      if (next.postalCode && !/^\d{5}$/.test(next.postalCode)) throw new TypeError('Il CAP ha cinque cifre.');
      if (next.taxRegime && !/^RF\d\d$/.test(next.taxRegime)) throw new TypeError('Il regime fiscale ha la forma RF01.');
      if (!Number.isSafeInteger(body.version) || !update.run(...Object.keys(columns).map(key => next[key]), body.version).changes) {
        throw new StudioError(409, 'I dati dello studio sono cambiati. Aggiorna e riprova.');
      }
      return profile.get();
    },
    // Cedente della FatturaPA: i dati salvati prevalgono sulle variabili d'ambiente quando la partita IVA è compilata.
    invoiceIssuer(fallback) {
      const saved = read.get();
      // La FatturaPA ammette importi in euro: con un'altra valuta l'emissione viene rifiutata.
      const currency = studioClock(db).currency();
      if (!saved.vatNumber) return { ...fallback, currency };
      return {
        ...fallback, currency, demo: false, vatNumber: saved.vatNumber,
        ...Object.fromEntries(['taxCode', 'name', 'taxRegime', 'street', 'postalCode', 'city', 'province']
          .filter(key => saved[key]).map(key => [key, saved[key]])),
      };
    },
  };
  return profile;
}
