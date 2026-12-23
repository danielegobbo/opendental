import { randomUUID } from 'node:crypto';

// Definizioni configurabili dello studio (come le Definitions di Open Dental): una tabella per tutte le categorie.
// Le voci storiche restano con gli stessi codici, così movimenti, documenti e report già registrati non cambiano.
// locked: voci usate dal programma che non si disattivano né si eliminano; color: la categoria ha un colore;
// byName: le schede collegate conservano il nome della voce (categorie del listino), rinominato in cascata.
export const definitionCategories = {
  'payment-method': {
    label: 'Metodi di pagamento',
    seed: [['cash', 'Contanti'], ['card', 'Carta'], ['transfer', 'Bonifico'], ['check', 'Assegno'], ['other', 'Altro']],
  },
  // Gruppi dei pagamenti delle compagnie (Claim Payment Pay Groups del desktop).
  'claim-payment-group': {
    label: 'Gruppi dei pagamenti delle compagnie',
    seed: [['default', 'Pagamenti ordinari']],
  },
  'claim-work-status': {
    label: 'Stati di lavorazione delle pratiche',
    seed: [['review', 'Da verificare'], ['waiting', 'In attesa di risposta']],
  },
  // Categorie degli articoli di magazzino (Supply Categories del desktop).
  'supply-category': {
    label: 'Categorie del magazzino',
    seed: [['clinical', 'Materiali clinici'], ['hygiene', 'Igiene e sterilizzazione'], ['prosthetics', 'Impronte e protesi'], ['office', 'Cancelleria']],
  },
  // Tipi di rettifica: direzione a credito (riduce il saldo) o in aumento (lo accresce), come il segno in Open Dental.
  'adjustment-type': {
    label: 'Tipi di rettifica', adjustmentOptions: true,
    seed: [['courtesy', 'Sconto di cortesia'], ['write-off', 'Stralcio del credito'], ['correction', 'Correzione'],
      ['surcharge', 'Maggiorazione', '', { direction: 'charge' }]],
  },
  // Prestazioni rapide (Quick Procs): un pulsante con uno o più codici del listino, che nel conto
  // li addebita insieme e in Cartella li registra sui denti scelti.
  'quick-charge': {
    label: 'Prestazioni rapide', quickOptions: true,
    seed: [['visit', 'Visita', '', { codes: ['DEMO-VISITA'] }], ['hygiene', 'Igiene', '', { codes: ['DEMO-IGIENE'] }]],
  },
  'procedure-category': {
    label: 'Categorie delle prestazioni', byName: true, maxName: 60, color: true,
    seed: [['diagnostic', 'Diagnostica', '#2f6f9f'], ['prevention', 'Prevenzione', '#267758'], ['restorative', 'Conservativa', '#7a5a1f'],
      ['endodontics', 'Endodonzia', '#8a3f6b'], ['periodontics', 'Parodontologia', '#3f6b8a'], ['prosthodontics', 'Protesi', '#5b4a8a'],
      ['surgery', 'Chirurgia', '#a44938'], ['orthodontics', 'Ortodonzia', '#1f6f6f'], ['implants', 'Implantologia', '#55606b']],
  },
  'document-folder': {
    label: 'Cartelle dei documenti', locked: ['altro', 'consensi'],
    seed: [['radiografie', 'Radiografie'], ['foto', 'Foto cliniche'], ['consensi', 'Consensi'], ['referti', 'Referti'],
      ['amministrativi', 'Amministrativi'], ['altro', 'Altro']],
  },
  'confirmation-status': {
    label: 'Stati di conferma degli appuntamenti', locked: ['pending', 'confirmed'], color: true,
    seed: [['pending', 'Da confermare', '#8a661e'], ['confirmed', 'Confermato', '#176345'], ['no-answer', 'Nessuna risposta', '#a44938']],
  },
  'alert-category': {
    label: 'Categorie degli avvisi del paziente', locked: ['info'], color: true,
    seed: [['medical', 'Medico', '#8a2424'], ['warning', 'Attenzione', '#7a4b06'], ['info', 'Informazione', '#3f4d45']],
  },
  // Tipi di blocco dell'agenda: colore, «non prenotabile» e tipi di appuntamento ammessi (blockOptions).
  // Bloccante e Informativo sostituiscono il vecchio flag dei blocchi e non si eliminano.
  'block-type': {
    label: 'Tipi di blocco', locked: ['blocking', 'informative'], color: true, blockOptions: true,
    seed: [['blocking', 'Bloccante', '#926329', { noSchedule: true, allowedTypes: [] }],
      ['informative', 'Informativo', '#5370a4', { noSchedule: false, allowedTypes: [] }]],
  },
  'clinical-note-type': {
    label: 'Tipi di nota clinica', color: true,
    seed: [['progress', 'Diario clinico', '#2f6f9f'], ['anamnesis', 'Anamnesi', '#8a3f6b'], ['consultation', 'Consulenza', '#267758'],
      ['post-op', 'Indicazioni post-operatorie', '#7a5a1f']],
  },
  // Prognosi e diagnosi delle prestazioni in Cartella e delle voci dei piani di cura (Prognosis e Diagnosis del desktop).
  prognosis: {
    label: 'Prognosi delle prestazioni',
    seed: [['good', 'Buona'], ['fair', 'Discreta'], ['guarded', 'Riservata'], ['poor', 'Sfavorevole'], ['hopeless', 'Infausta']],
  },
  diagnosis: {
    label: 'Diagnosi delle prestazioni',
    seed: [['caries', 'Carie'], ['pulpitis', 'Pulpite'], ['periodontitis', 'Parodontite'], ['fracture', 'Frattura'],
      ['missing', 'Elemento mancante'], ['wear', 'Usura']],
  },
  'billing-type': {
    label: 'Tipi di fatturazione',
    seed: [['private', 'Privato'], ['insurance', 'Assicurazione']],
  },
  // Liste del paziente: la scheda conserva il nome della fonte di invio, rinominata in cascata.
  'referral-source': {
    label: 'Fonti di invio del paziente', byName: true, maxName: 80,
    seed: [['word-of-mouth', 'Passaparola'], ['doctor', 'Medico curante'], ['website', 'Sito web'], ['social', 'Social network'],
      ['other', 'Altro']],
  },
  // Posizioni nel nucleo e gradi di parentela: le voci predefinite hanno gli stessi codici del programma;
  // «Figlio», «Padre» e «Madre» servono ai tutori predefiniti e non si disattivano.
  'household-position': {
    label: 'Posizioni nel nucleo familiare', locked: ['child'],
    seed: [['single', 'Celibe o nubile'], ['married', 'Coniugato'], ['child', 'Figlio'], ['widowed', 'Vedovo'], ['divorced', 'Divorziato']],
  },
  // Lingue di contatto (codici BCP 47): i messaggi sono tradotti in italiano e portoghese; per le altre lingue
  // si usa la lingua dello studio. Le voci sono fisse: si attivano quelle che servono e si rinominano.
  'patient-language': {
    label: 'Lingue di contatto', locked: ['it-IT'], fixed: true,
    seed: [['it-IT', 'Italiano'], ['pt-PT', 'Português (Portugal)'], ['pt-AO', 'Português (Angola)'], ['en-GB', 'English'],
      ['fr-FR', 'Français'], ['es-ES', 'Español'], ['de-DE', 'Deutsch'], ['ro-RO', 'Română'], ['uk-UA', 'Українська'],
      ['ar', 'العربية'], ['zh-CN', '中文']],
    seedInactive: ['en-GB', 'fr-FR', 'es-ES', 'de-DE', 'ro-RO', 'uk-UA', 'ar', 'zh-CN'],
  },
  'patient-class': {
    label: 'Classi del paziente',
    seed: [['adult', 'Adulto'], ['pediatric', 'Pedodonzia'], ['orthodontic', 'Ortodonzia'], ['special-needs', 'Bisogni speciali']],
  },
  // Attività e messaggi interni: priorità con colore; postazioni, messaggi e dettagli predefiniti (i SigElementDef del desktop).
  'task-priority': {
    label: 'Priorità delle attività', color: true,
    seed: [['high', 'Alta', '#a44938'], ['normal', 'Normale', '#2f6f9f'], ['low', 'Bassa', '#55606b']],
  },
  'staff-recipient': {
    label: 'Postazioni dei messaggi interni',
    seed: [['reception', 'Reception'], ['chair-1', 'Studio 1'], ['chair-2', 'Studio 2'], ['sterilization', 'Sterilizzazione']],
  },
  'staff-message': {
    label: 'Messaggi interni predefiniti',
    seed: [['patient-here', 'Il paziente è arrivato'], ['patient-ready', 'Il paziente è pronto in poltrona'], ['assistant', 'Serve un assistente'],
      ['doctor', 'Serve il dottore'], ['phone', 'C’è una telefonata per te']],
  },
  'staff-extra': {
    label: 'Dettagli dei messaggi interni',
    seed: [['urgent', 'Urgente'], ['when-free', 'Quando sei libero'], ['five-minutes', 'Tra cinque minuti']],
  },
  // Assenze del cartellino (Timbrature).
  'leave-type': {
    label: 'Tipi di assenza',
    seed: [['holiday', 'Ferie'], ['permit', 'Permesso'], ['sick', 'Malattia'], ['bank-holiday', 'Festività']],
  },
  'credit-type': {
    label: 'Tipi di credito',
    seed: [['regular', 'Regolare'], ['prepay', 'Pagamento anticipato'], ['hold', 'In sospeso']],
  },
  'studio-site': {
    label: 'Sedi dello studio',
    seed: [['main', 'Sede principale']],
  },
  'relationship-degree': {
    label: 'Gradi di parentela', locked: ['father', 'mother'],
    seed: [['father', 'Padre'], ['mother', 'Madre'], ['stepfather', 'Patrigno'], ['stepmother', 'Matrigna'], ['grandfather', 'Nonno'],
      ['grandmother', 'Nonna'], ['grandparent', 'Nonno o nonna'], ['parent', 'Genitore'], ['guardian', 'Tutore legale'],
      ['caregiver', 'Assistente familiare'], ['sitter', 'Baby-sitter'], ['sibling', 'Fratello o sorella'], ['child', 'Figlio o figlia'],
      ['spouse', 'Coniuge'], ['other', 'Altro']],
  },
};
const maxPerCategory = 60;
const colorPattern = /^#[0-9a-f]{6}$/;

// Tabelle che usano le voci: una voce in uso si disattiva ma non si elimina.
const usageQueries = {
  'payment-method': [['account_entries', 'SELECT 1 FROM account_entries WHERE method = $id LIMIT 1'], ['carrier_payments', 'SELECT 1 FROM carrier_payments WHERE method = $id LIMIT 1']],
  'claim-payment-group': [['carrier_payments', 'SELECT 1 FROM carrier_payments WHERE group_id = $id LIMIT 1']],
  'claim-work-status': [['insurance_claim_work', 'SELECT 1 FROM insurance_claim_work WHERE status_id = $id LIMIT 1']],
  'supply-category': [['supplies', 'SELECT 1 FROM supplies WHERE category_id = $id LIMIT 1']],
  'adjustment-type': [['account_entries', 'SELECT 1 FROM account_entries WHERE adjustment_type = $id LIMIT 1']],
  'procedure-category': [
    ['account_procedure_prices', 'SELECT 1 FROM account_procedure_prices WHERE category = $name LIMIT 1'],
    ['insurance_plans', `SELECT 1 FROM insurance_plans, json_each(insurance_plans.terms, '$.categoryRules') AS rule
      WHERE json_extract(rule.value, '$.category') = $name LIMIT 1`],
  ],
  'document-folder': [
    ['patient_documents', 'SELECT 1 FROM patient_documents WHERE folder = $id LIMIT 1'],
    ['document_templates', 'SELECT 1 FROM document_templates WHERE folder = $id LIMIT 1'],
  ],
  'confirmation-status': [['appointment_confirmation_events', 'SELECT 1 FROM appointment_confirmation_events WHERE status = $id LIMIT 1']],
  'alert-category': [['patient_alerts', 'SELECT 1 FROM patient_alerts WHERE severity = $id LIMIT 1']],
  'clinical-note-type': [['clinical_notes', 'SELECT 1 FROM clinical_notes WHERE note_type = $id LIMIT 1']],
  prognosis: [
    ['clinical_procedures', 'SELECT 1 FROM clinical_procedures WHERE prognosis = $id LIMIT 1'],
    ['treatment_plan_lines', 'SELECT 1 FROM treatment_plan_lines WHERE prognosis = $id LIMIT 1'],
  ],
  diagnosis: [
    ['clinical_procedures', 'SELECT 1 FROM clinical_procedures WHERE diagnosis = $id LIMIT 1'],
    ['treatment_plan_lines', 'SELECT 1 FROM treatment_plan_lines WHERE diagnosis = $id LIMIT 1'],
  ],
  'billing-type': [['patient_registration', 'SELECT 1 FROM patient_registration WHERE billing_type_id = $id LIMIT 1'],
    ['billing_dunning', 'SELECT 1 FROM billing_dunning WHERE billing_type_id = $id LIMIT 1']],
  'referral-source': [['patient_registration', 'SELECT 1 FROM patient_registration WHERE referral_source = $name LIMIT 1']],
  'household-position': [['patient_household_members', 'SELECT 1 FROM patient_household_members WHERE position = $id LIMIT 1']],
  'patient-language': [['patient_registration', 'SELECT 1 FROM patient_registration WHERE preferred_language = $id LIMIT 1']],
  'patient-class': [['patient_registration', 'SELECT 1 FROM patient_registration WHERE patient_class_id = $id LIMIT 1']],
  'task-priority': [['tasks', 'SELECT 1 FROM tasks WHERE priority_id = $id LIMIT 1']],
  'staff-recipient': [['staff_messages', "SELECT 1 FROM staff_messages WHERE to_kind = 'station' AND to_id = $id LIMIT 1"]],
  'leave-type': [['timeclock_adjustments', 'SELECT 1 FROM timeclock_adjustments WHERE leave_type = $id LIMIT 1']],
  'credit-type': [['patient_registration', 'SELECT 1 FROM patient_registration WHERE credit_type_id = $id LIMIT 1']],
  'studio-site': [['patient_registration', 'SELECT 1 FROM patient_registration WHERE site_id = $id LIMIT 1']],
  'relationship-degree': [['patient_relationships', 'SELECT 1 FROM patient_relationships WHERE degree = $id LIMIT 1']],
  'block-type': [['agenda_windows', "SELECT 1 FROM agenda_windows WHERE kind = 'block' AND block_type = $id LIMIT 1"]],
};

export class DefinitionError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireCategory(category) {
  if (!Object.hasOwn(definitionCategories, category)) throw new TypeError('Categoria di definizioni non valida.');
  return category;
}

const nameLimit = category => definitionCategories[category].maxName ?? 40;

function requireName(value, limit) {
  const name = typeof value === 'string' ? value.trim().normalize('NFC') : '';
  if (!name || name.length > limit || /[\p{Cc}\p{Bidi_Control}]/u.test(name)) {
    throw new TypeError(`Nome: da 1 a ${limit} caratteri senza caratteri di controllo.`);
  }
  return name;
}

export function attachDefinitions(db, transaction) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS studio_definitions (
      category TEXT NOT NULL,
      id TEXT NOT NULL,
      name TEXT NOT NULL,
      position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 999),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
      PRIMARY KEY (category, id)
    ) STRICT;
  `);
  transaction(() => {
    const definitionColumns = db.prepare('PRAGMA table_info(studio_definitions)').all().map(column => column.name);
    if (!definitionColumns.includes('color')) db.exec("ALTER TABLE studio_definitions ADD COLUMN color TEXT NOT NULL DEFAULT ''");
    // Opzioni della voce in JSON (tipi di blocco).
    if (!definitionColumns.includes('options')) db.exec("ALTER TABLE studio_definitions ADD COLUMN options TEXT NOT NULL DEFAULT ''");
    const seed = db.prepare('INSERT INTO studio_definitions (category, id, name, position, color, options) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING');
    const any = db.prepare('SELECT 1 FROM studio_definitions WHERE category = ? LIMIT 1');
    const deactivate = db.prepare('UPDATE studio_definitions SET active = 0 WHERE category = ? AND id = ?');
    for (const [category, { seed: rows, seedInactive = [] }] of Object.entries(definitionCategories)) {
      if (!any.get(category)) {
        rows.forEach(([id, name, color = '', options], index) => seed.run(category, id, name, index + 1, color, options ? JSON.stringify(options) : ''));
        for (const id of seedInactive) deactivate.run(category, id);
      }
    }
  });
  const columns = 'id, name, position, color, options, active, version';
  const read = db.prepare(`SELECT ${columns} FROM studio_definitions
    WHERE category = ? AND (? = 1 OR active = 1) ORDER BY active DESC, position, name COLLATE NOCASE`);
  const byId = db.prepare(`SELECT ${columns} FROM studio_definitions WHERE category = ? AND id = ?`);
  const byName = db.prepare('SELECT 1 FROM studio_definitions WHERE category = ? AND name = ?');
  const count = db.prepare('SELECT COUNT(*) AS total, COALESCE(SUM(active), 0) AS active FROM studio_definitions WHERE category = ?');
  const sameActiveName = db.prepare('SELECT 1 FROM studio_definitions WHERE category = ? AND name = ? COLLATE NOCASE AND id <> ? AND active = 1');
  const sameAnyName = db.prepare('SELECT 1 FROM studio_definitions WHERE category = ? AND name = ? COLLATE NOCASE AND id <> ?');
  const lastPosition = db.prepare('SELECT COALESCE(MAX(position), 0) AS position FROM studio_definitions WHERE category = ?');
  const insert = db.prepare('INSERT INTO studio_definitions (category, id, name, position, color, options) VALUES (?, ?, ?, ?, ?, ?)');
  const update = db.prepare(`UPDATE studio_definitions SET name = ?, position = ?, color = ?, options = ?, active = ?, version = version + 1
    WHERE category = ? AND id = ? AND version = ?`);
  const deleteRow = db.prepare('DELETE FROM studio_definitions WHERE category = ? AND id = ? AND version = ?');
  const tableExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
  const publicRow = ({ active, color, options, ...row }) => ({ ...row, ...(color && { color }), ...(options && JSON.parse(options)), active: active === 1 });
  const renameHandlers = new Map();
  const usageStatements = new Map();

  function used(category, row) {
    return (usageQueries[category] ?? []).some(([table, sql]) => {
      if (!tableExists.get(table)) return false;
      if (!usageStatements.has(sql)) usageStatements.set(sql, db.prepare(sql));
      const parameters = sql.includes('$name') ? { name: row.name } : { id: row.id };
      return Boolean(usageStatements.get(sql).get(parameters));
    });
  }

  // Tipi di blocco: «non prenotabile» (fisso per le voci riservate) e tipi di appuntamento ammessi, al massimo 30.
  // Un tipo non prenotabile non ammette appuntamenti, quindi l'elenco resta vuoto.
  const appointmentTypeExists = () => tableExists.get('studio_appointment_types')
    && db.prepare('SELECT 1 FROM studio_appointment_types WHERE id = ?');
  let syncStatement;
  const syncBlocks = { run: (blocking, type) => {
    syncStatement ??= db.prepare("UPDATE agenda_windows SET blocking = ?1, version = version + 1 WHERE kind = 'block' AND block_type = ?2 AND blocking <> ?1");
    syncStatement.run(blocking, type);
  } };
  // Direzione del tipo di rettifica; una voce già usata nei movimenti non cambia direzione.
  function readAdjustmentOptions(category, body, existing) {
    const previous = existing?.options ? JSON.parse(existing.options).direction ?? 'credit' : 'credit';
    const direction = body.direction ?? previous;
    if (direction !== 'credit' && direction !== 'charge') throw new TypeError('Scegli se il tipo di rettifica riduce o aumenta il saldo.');
    if (existing && direction !== previous && used(category, existing)) {
      throw new DefinitionError(409, 'Il tipo è già usato nei movimenti: la direzione non si può cambiare.');
    }
    return direction === 'charge' ? JSON.stringify({ direction }) : '';
  }
  // Codici del listino della prestazione rapida: da 1 a 10, senza ripetizioni, presenti nel listino quando c'è.
  function readQuickOptions(body, existing) {
    const codes = body.codes ?? (existing?.options ? JSON.parse(existing.options).codes : undefined);
    if (!Array.isArray(codes) || codes.length < 1 || codes.length > 10 || new Set(codes).size !== codes.length
      || codes.some(code => typeof code !== 'string' || !/^[A-Za-z0-9._-]{1,32}$/.test(code))) {
      throw new TypeError('Indica da 1 a 10 codici del listino, senza ripetizioni.');
    }
    if (tableExists.get('account_procedure_prices')) {
      const known = db.prepare('SELECT 1 FROM account_procedure_prices WHERE code = ?');
      const missing = codes.find(code => !known.get(code));
      if (missing) throw new DefinitionError(400, `Il codice ${missing} non è nel listino.`);
    }
    return JSON.stringify({ codes });
  }
  function readOptions(category, body, existing) {
    if (definitionCategories[category].quickOptions) return readQuickOptions(body, existing);
    if (definitionCategories[category].adjustmentOptions) return readAdjustmentOptions(category, body, existing);
    if (!definitionCategories[category].blockOptions) return '';
    const previous = existing?.options ? JSON.parse(existing.options) : { noSchedule: false, allowedTypes: [] };
    const fixed = { blocking: true, informative: false }[existing?.id];
    let noSchedule = fixed ?? body.noSchedule ?? previous.noSchedule;
    if (typeof noSchedule !== 'boolean') throw new TypeError('Indica se il tipo di blocco impedisce le prenotazioni.');
    let allowedTypes = body.allowedTypes ?? previous.allowedTypes;
    if (!Array.isArray(allowedTypes) || allowedTypes.length > 30 || new Set(allowedTypes).size !== allowedTypes.length
      || allowedTypes.some(id => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id))) {
      throw new TypeError('Scegli al massimo 30 tipi di appuntamento ammessi, senza ripetizioni.');
    }
    const lookup = appointmentTypeExists();
    if (lookup && allowedTypes.some(id => !lookup.get(id))) throw new DefinitionError(400, 'Uno dei tipi di appuntamento ammessi non esiste.');
    if (noSchedule) allowedTypes = [];
    return JSON.stringify({ noSchedule, allowedTypes });
  }

  function readColor(category, value, fallback = '') {
    if (!definitionCategories[category].color) return '';
    if (value === undefined) return fallback;
    const color = typeof value === 'string' ? value.toLowerCase() : '';
    if (color && !colorPattern.test(color)) throw new TypeError('Scegli un colore valido nel formato #RRGGBB.');
    return color;
  }

  const definitions = {
    categories: () => Object.keys(definitionCategories),
    // Descrizione delle categorie per l'interfaccia delle Tabelle.
    meta: () => Object.entries(definitionCategories).map(([id, { label, locked = [], color = false, blockOptions = false, adjustmentOptions = false,
      quickOptions = false, fixed = false }]) => ({ id, label, locked, color, blockOptions, adjustmentOptions, quickOptions, fixed })),
    list(category, { includeInactive = false } = {}) {
      return read.all(requireCategory(category), Number(includeInactive)).map(publicRow);
    },
    all() {
      return Object.fromEntries(Object.keys(definitionCategories)
        .map(category => [category, definitions.list(category, { includeInactive: true })]));
    },
    get(category, id) {
      const row = typeof id === 'string' ? byId.get(requireCategory(category), id) : undefined;
      return row ? publicRow(row) : null;
    },
    isActive(category, id) {
      const row = typeof id === 'string' ? byId.get(requireCategory(category), id) : undefined;
      return row?.active === 1;
    },
    // Chiamato dentro la transazione di salvataggio quando una voce collegata per nome cambia nome.
    onRename(category, handler) {
      requireCategory(category);
      renameHandlers.set(category, [...renameHandlers.get(category) ?? [], handler]);
    },
    // Migrazione: i nomi già usati nelle schede diventano voci attive se mancano.
    adopt(category, names) {
      requireCategory(category);
      transaction(() => {
        for (const raw of names) {
          const name = typeof raw === 'string' ? raw.trim().normalize('NFC') : '';
          if (!name || name.length > nameLimit(category) || /[\p{Cc}\p{Bidi_Control}]/u.test(name) || byName.get(category, name)) continue;
          insert.run(category, 'def-' + randomUUID().slice(0, 8), name, Math.min(999, lastPosition.get(category).position + 1), '', '');
        }
      });
    },
    inUse(category, id) {
      const row = typeof id === 'string' ? byId.get(requireCategory(category), id) : undefined;
      return row ? used(category, row) : false;
    },
    save(category, body) {
      requireCategory(category);
      if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati della definizione.');
      const name = requireName(body.name, nameLimit(category));
      const { position } = body;
      if (!Number.isInteger(position) || position < 1 || position > 999) throw new TypeError('Indica un ordine da 1 a 999.');
      const { byName: linkedByName, locked = [] } = definitionCategories[category];
      return transaction(() => {
        const existing = body.id === undefined ? null : byId.get(category, body.id);
        if (body.id !== undefined && !existing) throw new DefinitionError(404, 'Definizione non trovata.');
        const color = readColor(category, body.color, existing?.color ?? '');
        const options = readOptions(category, body, existing);
        // Varianti storiche con maiuscole diverse restano modificabili finché il nome non cambia.
        if (!(linkedByName && existing?.name === name) && (linkedByName ? sameAnyName : sameActiveName).get(category, name, body.id ?? '')) {
          throw new DefinitionError(409, 'Esiste già una voce con questo nome nella stessa categoria.');
        }
        if (!existing) {
          if (definitionCategories[category].fixed) throw new DefinitionError(409, 'Le voci di questa categoria non si aggiungono: attiva quelle che servono.');
          if (count.get(category).total >= maxPerCategory) throw new DefinitionError(409, `Puoi configurare al massimo ${maxPerCategory} voci.`);
          const id = 'def-' + randomUUID().slice(0, 8);
          insert.run(category, id, name, position, color, options);
          return id;
        }
        const active = body.active ?? existing.active === 1;
        if (typeof active !== 'boolean') throw new TypeError('Stato della definizione non valido.');
        if (!active && existing.active === 1) {
          if (locked.includes(existing.id)) throw new DefinitionError(409, 'Questa voce è usata dal programma e non si può disattivare.');
          if (count.get(category).active <= 1) throw new DefinitionError(409, 'Serve almeno una voce attiva nella categoria.');
        }
        if (!Number.isSafeInteger(body.version) || !update.run(name, position, color, options, Number(active), category, body.id, body.version).changes) {
          throw new DefinitionError(409, 'La definizione è cambiata. Aggiorna l’elenco e riprova.');
        }
        // I blocchi già registrati seguono subito l'opzione «non prenotabile» del loro tipo.
        if (definitionCategories[category].blockOptions && tableExists.get('agenda_windows')) {
          syncBlocks.run(JSON.parse(options).noSchedule ? 1 : 0, body.id);
        }
        if (linkedByName && existing.name !== name) {
          for (const handler of renameHandlers.get(category) ?? []) handler(existing.name, name);
        }
        return body.id;
      });
    },
    // Eliminazione solo per voci mai usate e non riservate; le altre si disattivano.
    remove(category, id, version) {
      requireCategory(category);
      if (!Number.isSafeInteger(version) || version < 1) throw new TypeError('Versione della definizione non valida.');
      return transaction(() => {
        const existing = typeof id === 'string' ? byId.get(category, id) : undefined;
        if (!existing) throw new DefinitionError(404, 'Definizione non trovata.');
        if ((definitionCategories[category].locked ?? []).includes(id) || definitionCategories[category].fixed) {
          throw new DefinitionError(409, 'Questa voce è usata dal programma e non si può eliminare.');
        }
        if (used(category, existing)) throw new DefinitionError(409, 'La voce è già usata: disattivala invece di eliminarla.');
        if (existing.active === 1 && count.get(category).active <= 1) throw new DefinitionError(409, 'Serve almeno una voce attiva nella categoria.');
        if (!deleteRow.run(category, id, version).changes) throw new DefinitionError(409, 'La definizione è cambiata. Aggiorna l’elenco e riprova.');
        return publicRow(existing);
      });
    },
  };
  return definitions;
}
