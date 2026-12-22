import { definitionLabel } from './definitions.mjs';
import { acceptAll, readBase64 } from './document-files.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { mountTaskFields, repeatLabel } from './task-fields.mjs';
import { zonedFormat } from './studio-zone.mjs';

const actionLabels = { created: 'Creata', copied: 'Creata da una copia', repeated: 'Creata dal promemoria precedente', changed: 'Modificata', done: 'Chiusa', reopened: 'Riaperta',
  replied: 'Risposta inviata', 'file-added': 'Allegato aggiunto', 'file-removed': 'Allegato eliminato' };
const fieldLabels = { title: 'Titolo', description: 'Descrizione', dueDate: 'Scadenza', patient: 'Paziente', appointment: 'Appuntamento collegato', assignee: 'Assegnata a', list: 'Elenco',
  priority: 'Priorità', repeat: 'Promemoria ricorrente', status: 'Stato', file: 'Allegato' };

/** Scheda di un'attività: dati, note con risposta, allegati, storico e azioni. */
export function mountTaskDetail({ container, request, can, options, onChanged, onOpenDay, onOpenPatient }) {
  container.innerHTML = translateMarkup(`
    <dialog aria-labelledby="task-detail-title" class="task-detail">
      <h2 id="task-detail-title">Attività</h2>
      <p class="muted" data-meta></p>
      <div class="task-actions" data-actions></div>
      <form class="fields" data-edit><div class="fields" data-fields></div><div><button type="submit" class="primary">Salva modifiche</button></div></form>
      <section aria-labelledby="task-notes-title">
        <h3 id="task-notes-title">Note</h3>
        <ul class="task-notes"></ul>
        <form class="fields" data-note>
          <label>Nuova nota <textarea name="text" rows="2" maxlength="1000" required></textarea></label>
          <div class="task-actions"><button type="submit" value="note">Aggiungi nota</button><button type="submit" value="reply" data-reply>Aggiungi e rispondi</button></div>
        </form>
      </section>
      <section aria-labelledby="task-files-title">
        <h3 id="task-files-title">Allegati dell’attività</h3>
        <ul class="task-files"></ul>
        <label class="task-upload" data-upload>Aggiungi un allegato, massimo 10 MiB <input type="file"></label>
      </section>
      <details data-history><summary>Storico</summary><ul></ul></details>
      <p class="feedback" role="status" hidden></p>
      <div class="dialog-actions"><button type="button" data-done>Chiudi</button></div>
    </dialog>`);
  const dialog = container.querySelector('dialog');
  const $ = selector => dialog.querySelector(selector);
  const feedback = $('.feedback');
  const form = $('[data-edit]');
  const noteForm = $('[data-note]');
  const upload = $('[data-upload] input');
  const fields = mountTaskFields(form, { request, can });
  const moment = value => zonedFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
  const calendarDay = value => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(value + 'T00:00:00Z'));
  let task = null;
  let setup = null;
  let busy = false;
  upload.accept = acceptAll;

  const path = (suffix = '') => '/api/tasks/' + encodeURIComponent(task.id) + suffix;
  const element = (tag, text, className) => Object.assign(document.createElement(tag), { textContent: text, ...(className && { className }) });
  function button(label, action, accessibleName) {
    const node = element('button', label);
    node.type = 'button';
    if (accessibleName) node.setAttribute('aria-label', accessibleName);
    node.addEventListener('click', action);
    return node;
  }
  function message(text = '', error = false) {
    feedback.hidden = !text;
    feedback.textContent = text;
    feedback.classList.toggle('error', error);
  }

  function historyValue(key, value) {
    if (value === null || value === false || value === '') return t('nessuno');
    if (value === true) return t('collegato');
    if (key === 'dueDate') return calendarDay(value);
    if (key === 'status') return t(value === 'done' ? 'Fatta' : 'Da fare');
    if (key === 'repeat') return repeatLabel(JSON.parse(value));
    return key === 'priority' ? t(value) : value;
  }

  function paint({ notes, files, history }) {
    const writable = can('tasks:write');
    $('#task-detail-title').textContent = task.title;
    $('[data-meta]').textContent = [
      t('Creata da {0}', task.createdBy) + ' · ' + moment(task.createdAt),
      task.assignee && t('Assegnata a {0}', task.assignee),
      task.priorityId && t('Priorità {0}', definitionLabel('task-priority', task.priorityId, task.priorityId)),
      task.patientName,
      repeatLabel(task.repeat),
      task.documentId && t('Allegato collegato'),
      task.status === 'done' && t('Fatta da {0}', task.doneBy) + ' · ' + moment(task.doneAt),
    ].filter(Boolean).join(' · ');
    $('[data-actions]').replaceChildren(...[
      writable && button(t(task.status === 'open' ? 'Segna come fatta' : 'Riapri'), () => patch({ status: task.status === 'open' ? 'done' : 'open' },
        task.status === 'open' ? 'Attività completata.' : 'Attività riaperta.')),
      task.patientId && can('patients:read') && button(t('Vai al paziente'), () => leave(() => onOpenPatient(task.patientId))),
      Number.isSafeInteger(task.appointmentStart) && can('agenda:read') && button(t('Vai all’appuntamento'), () => leave(() => onOpenDay(task.appointmentStart))),
      writable && button(t('Copia'), copy),
      can('tasks:manage') && button(t('Elimina attività'), remove),
    ].filter(Boolean));
    $('.task-notes').replaceChildren(...notes.map(note => {
      const row = element('li', '');
      row.append(element('span', note.author + ' · ' + moment(note.createdAt), 'muted'), element('p', note.text));
      return row;
    }), ...notes.length ? [] : [element('li', t('Nessuna nota.'), 'muted')]);
    $('.task-files').replaceChildren(...files.map(file => {
      const row = element('li', '');
      const link = element('a', file.name);
      link.href = path('/files/' + encodeURIComponent(file.id));
      link.download = file.name;
      row.append(link, element('span', ' · ' + file.author + ' · ' + moment(file.createdAt) + ' ', 'muted'));
      if (writable) row.append(button(t('Elimina'), () => dropFile(file), t('Elimina allegato {0}', file.name)));
      return row;
    }), ...files.length ? [] : [element('li', t('Nessun allegato.'), 'muted')]);
    $('[data-history] ul').replaceChildren(...history.map(entry => {
      const row = element('li', moment(entry.createdAt) + ' · ' + entry.author + ' · ' + t(actionLabels[entry.action] ?? entry.action));
      for (const [key, [before, after]] of Object.entries(entry.changes)) {
        row.append(element('p', t(fieldLabels[key] ?? key) + ': ' + historyValue(key, before) + ' → ' + historyValue(key, after), 'muted'));
      }
      return row;
    }));
    // Si risponde a chi ha aperto l'attività o ha scritto una nota: non a sé stessi.
    $('[data-reply]').hidden = ![task.createdById, ...notes.map(note => note.authorId)].some(id => id && id !== setup.me);
    form.hidden = noteForm.hidden = $('[data-upload]').hidden = !writable;
  }

  async function load({ keepEdits = false } = {}) {
    const data = await request(path());
    task = data.task;
    paint(data);
    if (!keepEdits || !Object.keys(fields.changes()).length) await fields.fill(task, setup, { linked: Boolean(task.documentId) });
  }

  // Ogni azione aggiorna la scheda e avvisa l'elenco; i campi non salvati restano come sono.
  async function run(operation, done, { keepEdits = true } = {}) {
    if (busy) return false;
    busy = true;
    message();
    try {
      const result = await operation();
      await load({ keepEdits });
      message(typeof done === 'function' ? done(result) : t(done));
      onChanged();
      return true;
    } catch (error) {
      if (error.status === 409) await load({ keepEdits: true }).catch(() => {});
      message(error.message, true);
      return false;
    } finally {
      busy = false;
    }
  }
  const patch = (body, done, options) => run(() => request(path(), { method: 'PATCH', body: { version: task.version, ...body } }), ({ task: saved }) =>
    saved.nextDueDate ? t(done) + ' ' + t('Prossimo promemoria: {0}.', calendarDay(saved.nextDueDate)) : t(done), options);
  async function copy() {
    await run(async () => {
      const { task: created } = await request(path('/copy'), { method: 'POST', body: {} });
      task = created;
    }, 'Copia creata: stai modificando la copia.', { keepEdits: false });
  }
  async function remove() {
    if (!window.confirm(t('Eliminare l’attività «{0}» con note, allegati e storico?', task.title))) return;
    try {
      await request(path('?version=' + task.version), { method: 'DELETE' });
      dialog.close();
      onChanged(t('Attività eliminata.'));
    } catch (error) {
      await load({ keepEdits: true }).catch(() => {});
      message(error.message, true);
    }
  }
  function dropFile(file) {
    if (window.confirm(t('Eliminare l’allegato «{0}»?', file.name))) run(() => request(path('/files/' + encodeURIComponent(file.id)), { method: 'DELETE' }), 'Allegato eliminato.');
  }
  const mayClose = () => !Object.keys(fields.changes()).length && !noteForm.elements.text.value.trim() || window.confirm(t('Chiudere senza salvare le modifiche?'));
  function leave(next) {
    if (!mayClose()) return;
    dialog.close();
    onChanged('', { close: true });
    next();
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const changes = fields.changes();
    if (!Object.keys(changes).length) return message(t('Nessuna modifica da salvare.'));
    patch(changes, 'Attività aggiornata.', { keepEdits: false });
  });
  noteForm.addEventListener('submit', async event => {
    event.preventDefault();
    const reply = event.submitter?.value === 'reply';
    const saved = await run(() => request(path('/notes'), { method: 'POST', body: { text: noteForm.elements.text.value, reply } }), ({ task: updated }) =>
      reply ? t('Risposta inviata a {0}.', updated.assignee) : t('Nota aggiunta.'));
    if (saved) noteForm.reset();
  });
  upload.addEventListener('change', async () => {
    const [file] = upload.files;
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) message(t('L’allegato dell’attività può pesare al massimo 10 MiB.'), true);
    else await run(async () => request(path('/files'), { method: 'POST', body: { name: file.name, contentBase64: await readBase64(file) } }), 'Allegato aggiunto.');
    upload.value = '';
  });
  $('[data-done]').addEventListener('click', () => { if (mayClose()) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (!mayClose()) event.preventDefault(); });

  return {
    async open(id) {
      if (dialog.open && !mayClose()) return;
      task = { id };
      setup = await options();
      noteForm.reset();
      $('[data-history]').open = false;
      message();
      await load();
      if (!dialog.open) dialog.showModal();
      if (task.unread) {
        await request(path('/read'), { method: 'POST', body: {} });
        onChanged();
      }
    },
  };
}
