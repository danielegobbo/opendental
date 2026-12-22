import { randomUUID } from 'node:crypto';
import { checkContent, mimeTypeOf } from '../documents/store.mjs';
import { attachTaskLists } from './lists.mjs';
import { TaskError } from './error.mjs';
import { nextDate, readRepeat } from './repeat.mjs';

// Elenco attività dello studio (come le Task List del desktop): promemoria per lo staff, facoltativamente collegati
// a un paziente e a un appuntamento, assegnati a un collega o raccolti in un elenco. Un promemoria ricorrente crea il successivo
// quando si chiude. «activity» cresce a ogni cambiamento: chi non l'ha ancora letto vede l'attività come nuova.
export { TaskError } from './error.mjs';

const maxFiles = 10;
const maxFileBytes = 10 * 1024 * 1024;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

function text(value, label, maximum, { required = false, multiline = false } = {}) {
  if (value !== undefined && value !== null && typeof value !== 'string') throw new TaskError(400, label + ': inserisci un testo valido.');
  const trimmed = (value ?? '').trim();
  const control = multiline ? /[\p{Cc}--[\n\r\t]]/v : /\p{Cc}/u;
  if (control.test(trimmed)) throw new TaskError(400, label + ': inserisci un testo valido.');
  if (required && !trimmed) throw new TaskError(400, label + ': campo obbligatorio.');
  if (trimmed.length > maximum) throw new TaskError(400, label + ': inserisci al massimo ' + maximum + ' caratteri.');
  return trimmed;
}

function dueDate(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !datePattern.test(value) || new Date(Date.parse(value + 'T00:00:00Z') || 0).toISOString().slice(0, 10) !== value
    || value < '2000-01-01' || value > '2099-12-31') {
    throw new TaskError(400, 'Indica una scadenza valida.');
  }
  return value;
}

export function attachTasks(db, write, { definitions } = {}) {
  write(() => db.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      due_date TEXT,
      patient_id TEXT REFERENCES patients(id),
      appointment_id TEXT REFERENCES appointments(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      done_by TEXT,
      done_at TEXT,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS tasks_open ON tasks (status, due_date);
    CREATE INDEX IF NOT EXISTS tasks_appointment ON tasks (appointment_id) WHERE appointment_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS tasks_patient ON tasks (patient_id) WHERE patient_id IS NOT NULL;
  `));
  if (!db.prepare('PRAGMA table_info(tasks)').all().some(column => column.name === 'document_id')) {
    write(() => db.exec('ALTER TABLE tasks ADD COLUMN document_id TEXT REFERENCES patient_documents(id) ON DELETE SET NULL'));
  }
  // Colonne arrivate dopo: le attività già presenti restano senza assegnatario ed elenco, e nessuno le vede come nuove.
  const columns = new Set(db.prepare('PRAGMA table_info(tasks)').all().map(column => column.name));
  write(() => {
    for (const [name, type] of [
      ['list_id', 'TEXT REFERENCES task_lists(id)'], ['created_by_sub', "TEXT NOT NULL DEFAULT ''"], ['assignee_sub', 'TEXT'], ['assignee', 'TEXT'],
      ['priority_id', 'TEXT'], ['repeat', 'TEXT'], ['next_id', 'TEXT'], ['activity', 'INTEGER NOT NULL DEFAULT 0'],
    ]) if (!columns.has(name)) db.exec(`ALTER TABLE tasks ADD COLUMN ${name} ${type}`);
    db.exec(`
      CREATE INDEX IF NOT EXISTS tasks_document ON tasks (document_id) WHERE document_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS tasks_list ON tasks (list_id) WHERE list_id IS NOT NULL;
      CREATE TABLE IF NOT EXISTS task_notes (
        id TEXT PRIMARY KEY NOT NULL,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        author_sub TEXT NOT NULL,
        author TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS task_notes_task ON task_notes (task_id, created_at);
      CREATE TABLE IF NOT EXISTS task_files (
        id TEXT PRIMARY KEY NOT NULL,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        content BLOB NOT NULL,
        author TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS task_files_task ON task_files (task_id, created_at);
      CREATE TABLE IF NOT EXISTS task_reads (
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        user_sub TEXT NOT NULL,
        activity INTEGER NOT NULL,
        read_on TEXT NOT NULL,
        PRIMARY KEY (task_id, user_sub)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS task_events (
        id INTEGER PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        action TEXT NOT NULL,
        changes TEXT NOT NULL,
        author TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS task_events_task ON task_events (task_id, id);
    `);
  });
  const lists = attachTaskLists(db, write);

  // Nuova per l'utente: cambiata dopo la sua ultima lettura, oppure promemoria ricorrente arrivato alla scadenza.
  const unread = `(t.activity > COALESCE(r.activity, 0)
    OR (t.status = 'open' AND t.repeat IS NOT NULL AND t.due_date <= $today AND COALESCE(r.read_on, '') < t.due_date))`;
  // Riguarda l'utente: assegnata a lui, aperta da lui o in un elenco che segue; una volta chiusa interessa solo chi l'ha aperta.
  const concerned = `(t.created_by_sub = $me OR (t.status = 'open' AND (t.assignee_sub = $me OR t.list_id IN (
    WITH RECURSIVE covered(id) AS (SELECT list_id FROM task_subscriptions WHERE user_sub = $me
      UNION SELECT l.id FROM task_lists AS l JOIN covered AS c ON l.parent_id = c.id) SELECT id FROM covered))))`;
  const fields = `t.id, t.title, t.description, t.due_date AS dueDate, t.patient_id AS patientId, t.appointment_id AS appointmentId, t.document_id AS documentId,
    t.status, t.created_by AS createdBy, t.created_by_sub AS createdById, t.created_at AS createdAt, t.done_by AS doneBy, t.done_at AS doneAt, t.version,
    t.assignee_sub AS assigneeId, t.assignee, t.list_id AS listId, l.name AS listName, t.priority_id AS priorityId, t.repeat, t.activity,
    CASE WHEN p.id IS NULL THEN NULL ELSE p.first_name || ' ' || p.last_name END AS patientName,
    a.start_minute AS appointmentStart, ${unread} AS unread,
    (SELECT COUNT(*) FROM task_notes WHERE task_id = t.id) AS noteCount, (SELECT COUNT(*) FROM task_files WHERE task_id = t.id) AS fileCount`;
  const from = `FROM tasks AS t LEFT JOIN patients AS p ON p.id = t.patient_id LEFT JOIN appointments AS a ON a.id = t.appointment_id
    LEFT JOIN task_lists AS l ON l.id = t.list_id LEFT JOIN task_reads AS r ON r.task_id = t.id AND r.user_sub = $me`;
  const byId = db.prepare(`SELECT ${fields} ${from} WHERE t.id = $id`);
  const counts = db.prepare("SELECT COUNT(*) AS open, COALESCE(SUM(due_date IS NOT NULL AND due_date <= ?), 0) AS due FROM tasks WHERE status = 'open'");
  const freshRows = db.prepare(`SELECT ${fields} ${from} WHERE ${unread} AND ${concerned} ORDER BY t.due_date IS NULL, t.due_date, t.created_at LIMIT 100`);
  const appointmentPatient = db.prepare('SELECT patient_id AS patientId FROM appointments WHERE id = ?');
  const documentPatient = db.prepare('SELECT patient_id AS patientId FROM patient_documents WHERE id = ?');
  const patientExists = db.prepare('SELECT 1 FROM patients WHERE id = ?');
  const insert = db.prepare(`INSERT INTO tasks (id, title, description, due_date, patient_id, appointment_id, document_id, created_by, created_by_sub, created_at,
    assignee_sub, assignee, list_id, priority_id, repeat, activity) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const update = db.prepare(`UPDATE tasks SET title = ?, description = ?, due_date = ?, patient_id = ?, appointment_id = ?, assignee_sub = ?, assignee = ?,
    list_id = ?, priority_id = ?, repeat = ?, status = ?, done_by = ?, done_at = ?, next_id = COALESCE(?, next_id), activity = activity + 1, version = version + 1
    WHERE id = ? AND version = ?`);
  const nextOf = db.prepare('SELECT next_id AS id FROM tasks WHERE id = ?');
  const touch = db.prepare('UPDATE tasks SET activity = activity + 1 WHERE id = ?');
  const markRead = db.prepare(`INSERT INTO task_reads (task_id, user_sub, activity, read_on) SELECT id, ?, activity, ? FROM tasks WHERE id = ?
    ON CONFLICT (task_id, user_sub) DO UPDATE SET activity = excluded.activity, read_on = excluded.read_on`);
  const removeTask = db.prepare('DELETE FROM tasks WHERE id = ? AND version = ?');
  const noteRows = db.prepare('SELECT id, author_sub AS authorId, author, text, created_at AS createdAt FROM task_notes WHERE task_id = ? ORDER BY created_at, rowid');
  const insertNote = db.prepare('INSERT INTO task_notes (id, task_id, author_sub, author, text, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  const fileRows = db.prepare(`SELECT id, name, mime_type AS mimeType, length(content) AS size, author, created_at AS createdAt
    FROM task_files WHERE task_id = ? ORDER BY created_at, rowid`);
  const fileContent = db.prepare('SELECT name, mime_type AS mimeType, content FROM task_files WHERE id = ? AND task_id = ?');
  const insertFile = db.prepare('INSERT INTO task_files (id, task_id, name, mime_type, content, author, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const removeFile = db.prepare('DELETE FROM task_files WHERE id = ? AND task_id = ?');
  const eventRows = db.prepare('SELECT action, changes, author, created_at AS createdAt FROM task_events WHERE task_id = ? ORDER BY id DESC LIMIT 200');
  const insertEvent = db.prepare('INSERT INTO task_events (task_id, action, changes, author, created_at) VALUES (?, ?, ?, ?, ?)');

  const now = () => new Date().toISOString();
  const day = () => now().slice(0, 10);
  // L'autore è l'utente collegato ({ sub, name }) oppure il solo nome.
  const actorOf = actor => typeof actor === 'string' ? { sub: '', name: actor } : actor;
  const publicTask = row => row && { ...row, repeat: row.repeat ? JSON.parse(row.repeat) : null, unread: row.unread === 1 };
  const get = (id, { me = '', today = day() } = {}) => publicTask(byId.get({ $id: id, $me: me, $today: today }));
  function existing(id) {
    const task = get(id);
    if (!task) throw new TaskError(404, 'Attività non trovata.');
    return task;
  }
  const read = (id, { sub }, today = day()) => { if (sub) markRead.run(sub, today, id); };
  const record = (id, action, actor, changes = {}) => insertEvent.run(id, action, JSON.stringify(changes), actor.name, now());
  const priorityName = id => id ? definitions?.get('task-priority', id)?.name ?? id : null;

  // Nome del file accettato e contenuto coerente con l'estensione: stessi formati dei documenti del paziente.
  function readFile(body) {
    const name = text(body?.name, 'Nome del file', 160, { required: true });
    const mimeType = /[<>:"/\\|?*\p{Bidi_Control}]/u.test(name) ? null : mimeTypeOf(name);
    if (!mimeType || typeof body.contentBase64 !== 'string') throw new TaskError(400, 'Allega un PDF, un’immagine oppure un file Word o Excel.');
    const content = Buffer.from(body.contentBase64, 'base64');
    if (!content.length || content.length > maxFileBytes) throw new TaskError(400, 'L’allegato dell’attività può pesare al massimo 10 MiB.');
    try {
      checkContent(mimeType, content);
    } catch (error) {
      if (error instanceof TypeError) throw new TaskError(400, error.message);
      throw error;
    }
    return { name, mimeType, content };
  }

  // Valori completi di un'attività a partire da quelli attuali: ogni collegamento deve esistere e riguardare lo stesso paziente.
  function values(body, current, people) {
    const has = name => Object.hasOwn(body, name) && body[name] !== undefined;
    const title = has('title') || !current ? text(body.title, 'Titolo', 120, { required: true }) : current.title;
    const description = has('description') ? text(body.description, 'Descrizione', 1000, { multiline: true }) : current?.description ?? '';
    const due = has('dueDate') ? dueDate(body.dueDate) : current?.dueDate ?? null;
    const documentId = current ? current.documentId : body.documentId ?? null;
    let patientId = has('patientId') ? body.patientId || null : current?.patientId ?? null;
    let appointmentId = has('appointmentId') ? body.appointmentId || null : has('patientId') && patientId !== current?.patientId ? null : current?.appointmentId ?? null;
    if (appointmentId !== null && appointmentId !== current?.appointmentId) {
      const visit = typeof appointmentId === 'string' ? appointmentPatient.get(appointmentId) : undefined;
      if (!visit) throw new TaskError(404, 'Appuntamento non trovato.');
      if (patientId !== null && patientId !== visit.patientId) throw new TaskError(400, 'L’appuntamento è di un altro paziente.');
      patientId = visit.patientId;
    }
    if (documentId !== null) {
      const document = typeof documentId === 'string' ? documentPatient.get(documentId) : undefined;
      if (!document) throw new TaskError(404, 'Allegato non trovato.');
      if (patientId !== null && patientId !== document.patientId) throw new TaskError(400, 'L’allegato è di un altro paziente.');
      patientId = document.patientId;
    }
    if (patientId !== null && patientId !== current?.patientId && (typeof patientId !== 'string' || !patientExists.get(patientId))) {
      throw new TaskError(404, 'Paziente non trovato.');
    }
    let assignee = { id: current?.assigneeId ?? null, name: current?.assignee ?? null };
    if (has('assigneeId') && (body.assigneeId || null) !== assignee.id) {
      const person = body.assigneeId ? people().find(item => item.id === body.assigneeId) : { id: null, name: null };
      if (!person) throw new TaskError(400, 'Scegli una persona dello studio che può consultare le attività.');
      assignee = person;
    }
    let listId = current?.listId ?? null;
    let listName = current?.listName ?? null;
    if (has('listId') && (body.listId || null) !== listId) {
      listId = body.listId || null;
      const list = listId && lists.get(listId);
      if (listId && !list) throw new TaskError(404, 'Elenco non trovato.');
      if (list?.archived) throw new TaskError(400, 'L’elenco è archiviato: riaprilo prima di usarlo.');
      listName = list?.name ?? null;
    }
    let priorityId = current?.priorityId ?? null;
    if (has('priorityId') && (body.priorityId || null) !== priorityId) {
      priorityId = body.priorityId || null;
      if (priorityId && !definitions?.isActive('task-priority', priorityId)) throw new TaskError(400, 'Scegli una priorità disponibile.');
    }
    const repeat = has('repeat') || (current?.repeat && has('dueDate')) ? readRepeat(has('repeat') ? body.repeat : current.repeat, due) : current?.repeat ?? null;
    return { title, description, dueDate: due, patientId, appointmentId, documentId, assigneeId: assignee.id, assignee: assignee.name, listId, listName,
      priorityId, repeat };
  }

  // Dentro la transazione. I promemoria generati alla chiusura diventano nuovi solo alla scadenza (activity 0).
  function add(task, author, { action = 'created', activity = 1 } = {}) {
    const id = randomUUID();
    insert.run(id, task.title, task.description, task.dueDate, task.patientId, task.appointmentId, task.documentId, author.name, author.sub, now(),
      task.assigneeId, task.assignee, task.listId, task.priorityId, task.repeat && JSON.stringify(task.repeat), activity);
    record(id, action, author);
    return id;
  }

  // Differenze leggibili per lo storico: persone, elenchi e priorità con il nome.
  function differences(before, after) {
    const shown = task => ({ title: task.title, description: task.description, dueDate: task.dueDate, patient: task.patientId, appointment: task.appointmentId,
      assignee: task.assignee, list: task.listName, priority: priorityName(task.priorityId), repeat: task.repeat && JSON.stringify(task.repeat), status: task.status });
    const [was, is] = [shown(before), shown(after)];
    return Object.fromEntries(Object.keys(was).filter(key => (was[key] ?? null) !== (is[key] ?? null))
      // Paziente e appuntamento: nello storico solo che il collegamento è cambiato.
      .map(key => [key, ['patient', 'appointment'].includes(key) ? [Boolean(was[key]), Boolean(is[key])] : [was[key] ?? null, is[key] ?? null]]));
  }

  return {
    lists,
    get,
    list({ status = 'open', patientId = null, appointmentId = null, documentId = null, me = '', today = day(), mine = false, fresh = false, created = false,
      assigneeId = null, listId = null, priorityId = null, from: first = null, to: last = null, q = '' } = {}) {
      if (status !== null && !['open', 'done'].includes(status)) throw new TaskError(400, 'Stato dell’attività non valido.');
      const search = text(q, 'Testo da cercare', 120);
      const parameters = { $me: me, $today: today };
      const where = [];
      const filter = (condition, name, value) => { where.push(condition); if (name) parameters[name] = value; };
      if (fresh) filter(`${unread} AND ${concerned}`);
      else if (status !== null) filter('t.status = $status', '$status', status);
      if (patientId) filter('t.patient_id = $patient', '$patient', patientId);
      if (appointmentId) filter('t.appointment_id = $appointment', '$appointment', appointmentId);
      if (documentId) filter('t.document_id = $document', '$document', documentId);
      if (mine) filter('t.assignee_sub = $me');
      if (created) filter('t.created_by_sub = $me');
      if (assigneeId) filter('t.assignee_sub = $assignee', '$assignee', assigneeId);
      if (listId) filter(`t.list_id IN (WITH RECURSIVE branch(id) AS (SELECT $list UNION SELECT c.id FROM task_lists AS c JOIN branch AS b ON c.parent_id = b.id)
        SELECT id FROM branch)`, '$list', listId);
      if (priorityId) filter('t.priority_id = $priority', '$priority', priorityId);
      if (first) filter('t.due_date >= $from', '$from', dueDate(first));
      if (last) filter('t.due_date <= $to', '$to', dueDate(last));
      if (search) {
        filter(`(t.title LIKE $q ESCAPE '\\' OR t.description LIKE $q ESCAPE '\\' OR p.first_name || ' ' || p.last_name LIKE $q ESCAPE '\\'
          OR EXISTS (SELECT 1 FROM task_notes AS n WHERE n.task_id = t.id AND n.text LIKE $q ESCAPE '\\'))`, '$q', '%' + search.replace(/[\\%_]/g, '\\$&') + '%');
      }
      return db.prepare(`SELECT ${fields} ${from}
        LEFT JOIN studio_definitions AS d ON d.category = 'task-priority' AND d.id = t.priority_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY t.status = 'done', t.due_date IS NULL, t.due_date, COALESCE(d.position, 1000), t.created_at DESC LIMIT 200`).all(parameters).map(publicTask);
    },
    counts: today => ({ ...counts.get(today) }),
    // Attività nuove che riguardano l'utente: conteggio sul pulsante e avvisi a comparsa.
    fresh: (me, today = day()) => me ? freshRows.all({ $me: me, $today: today }).map(publicTask) : [],
    detail(id, options) {
      const task = get(id, options);
      if (!task) throw new TaskError(404, 'Attività non trovata.');
      return { task, notes: noteRows.all(id).map(row => ({ ...row })), files: fileRows.all(id).map(row => ({ ...row })),
        history: eventRows.all(id).map(row => ({ ...row, changes: JSON.parse(row.changes) })) };
    },
    create(body, actor, { people = () => [], today = day() } = {}) {
      if (!body || typeof body !== 'object') throw new TaskError(400, 'Inserisci i dati dell’attività.');
      const author = actorOf(actor);
      return write(() => {
        const id = add(values(body, null, people), author);
        read(id, author, today);
        return get(id, { me: author.sub, today });
      });
    },
    // Modifica dei dati, oppure stato: «done» chiude l'attività con autore e data e prepara il promemoria successivo, «open» la riapre.
    update(id, body, actor, { people = () => [], today = day() } = {}) {
      if (!body || typeof body !== 'object' || !Number.isSafeInteger(body.version)) throw new TaskError(400, 'Dati dell’attività non validi.');
      const author = actorOf(actor);
      return write(() => {
        const current = existing(id);
        if (current.version !== body.version) throw new TaskError(409, 'L’attività è cambiata. Aggiorna l’elenco e riprova.');
        const status = body.status ?? current.status;
        if (!['open', 'done'].includes(status)) throw new TaskError(400, 'Stato dell’attività non valido.');
        const task = { ...values(body, current, people), status };
        const closing = status === 'done' && current.status !== 'done';
        const doneBy = status === 'done' ? (closing ? author.name : current.doneBy) : null;
        const doneAt = status === 'done' ? (closing ? now() : current.doneAt) : null;
        // Una sola attività successiva, anche se questa viene riaperta e chiusa di nuovo.
        const following = closing && task.repeat && !nextOf.get(id).id ? nextDate(task.dueDate, task.repeat, today) : null;
        // La visita di oggi non è quella del promemoria successivo.
        const next = following && add({ ...task, dueDate: following, appointmentId: null }, { sub: current.createdById, name: current.createdBy },
          { action: 'repeated', activity: 0 });
        update.run(task.title, task.description, task.dueDate, task.patientId, task.appointmentId, task.assigneeId, task.assignee, task.listId, task.priorityId,
          task.repeat && JSON.stringify(task.repeat), status, doneBy, doneAt, next, id, body.version);
        const changes = differences(current, task);
        if (Object.keys(changes).length) record(id, closing ? 'done' : status !== current.status ? 'reopened' : 'changed', author, changes);
        read(id, author, today);
        return { ...get(id, { me: author.sub, today }), ...(next && { nextDueDate: following }) };
      });
    },
    // Nota successiva; con «reply» l'attività passa all'ultima altra persona che ha scritto, o a chi l'ha aperta.
    addNote(id, body, actor, { people = () => [], today = day() } = {}) {
      const author = actorOf(actor);
      const note = text(body?.text, 'Nota', 1000, { required: true, multiline: true });
      return write(() => {
        const current = existing(id);
        let target;
        if (body.reply === true) {
          const writers = [...noteRows.all(id).reverse().map(row => row.authorId), current.createdById].filter(sub => sub && sub !== author.sub);
          target = people().find(person => person.id === writers[0]);
          if (!target) throw new TaskError(400, 'Non c’è un’altra persona a cui rispondere.');
        }
        insertNote.run(randomUUID(), id, author.sub, author.name, note, now());
        if (target && target.id !== current.assigneeId) {
          db.prepare('UPDATE tasks SET assignee_sub = ?, assignee = ?, version = version + 1 WHERE id = ?').run(target.id, target.name, id);
          record(id, 'replied', author, { assignee: [current.assignee, target.name] });
        }
        touch.run(id);
        read(id, author, today);
        return get(id, { me: author.sub, today });
      });
    },
    read(id, actor, today = day()) {
      return write(() => {
        existing(id);
        read(id, actorOf(actor), today);
      });
    },
    copy(id, actor, today = day()) {
      const author = actorOf(actor);
      return write(() => {
        const source = existing(id);
        const list = source.listId && lists.get(source.listId);
        const copy = add({ ...source, ...(list?.archived && { listId: null }) }, author, { action: 'copied' });
        for (const note of noteRows.all(id)) insertNote.run(randomUUID(), copy, note.authorId, note.author, note.text, note.createdAt);
        for (const { id: fileId } of fileRows.all(id)) {
          const file = fileContent.get(fileId, id);
          insertFile.run(randomUUID(), copy, file.name, file.mimeType, file.content, author.name, now());
        }
        read(copy, author, today);
        return get(copy, { me: author.sub, today });
      });
    },
    remove(id, version) {
      return write(() => {
        const current = existing(id);
        if (!removeTask.run(id, version ?? null).changes) throw new TaskError(409, 'L’attività è cambiata. Aggiorna l’elenco e riprova.');
        return current;
      });
    },
    addFile(id, body, actor, today = day()) {
      const author = actorOf(actor);
      const file = readFile(body);
      return write(() => {
        existing(id);
        if (fileRows.all(id).length >= maxFiles) throw new TaskError(409, 'Un’attività può avere al massimo 10 allegati.');
        insertFile.run(randomUUID(), id, file.name, file.mimeType, file.content, author.name, now());
        record(id, 'file-added', author, { file: [null, file.name] });
        touch.run(id);
        read(id, author, today);
        return get(id, { me: author.sub, today });
      });
    },
    file: (id, fileId) => fileContent.get(fileId, id),
    removeFile(id, fileId, actor) {
      const author = actorOf(actor);
      return write(() => {
        const file = fileContent.get(fileId, id);
        if (!file) throw new TaskError(404, 'Allegato non trovato.');
        removeFile.run(fileId, id);
        record(id, 'file-removed', author, { file: [file.name, null] });
        return get(id, { me: author.sub });
      });
    },
  };
}
