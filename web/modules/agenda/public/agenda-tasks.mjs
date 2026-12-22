import { locale, t, translateMarkup } from './i18n.mjs';
import { today as studioToday, zonedFormat } from './studio-zone.mjs';

// Elenco attività dall'Agenda: tutte le aperte, quelle collegate a una visita (C06) e l'invio di una nuova attività (E19).
const calendarDay = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });

export function taskLabel(task, today = studioToday()) {
  const due = task.dueDate ? calendarDay.format(new Date(task.dueDate + 'T00:00:00Z')) : null;
  return [
    task.title,
    task.patientName,
    Number.isSafeInteger(task.appointmentStart)
      && t('Visita del {0}', zonedFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(task.appointmentStart * 60_000)),
    task.documentId && t('Allegato collegato'),
    due && (task.status === 'open' && task.dueDate < today ? t('Scaduta il {0}', due) : t('Scadenza {0}', due)),
    task.status === 'done' ? t('Fatta da {0}', task.doneBy) : t('Creata da {0}', task.createdBy),
  ].filter(Boolean).join(' · ');
}

export function mountAgendaTasks({ container, request, can, onCounts = () => {}, onOpenDay = () => {} }) {
  container.innerHTML = translateMarkup(`
    <dialog aria-labelledby="tasks-title" class="agenda-tasks">
      <h2 id="tasks-title"></h2>
      <p class="muted" data-scope></p>
      <form class="fields" data-create>
        <label>Titolo <input name="title" maxlength="120" required></label>
        <label>Descrizione <textarea name="description" rows="2" maxlength="1000"></textarea></label>
        <label>Scadenza <input name="dueDate" type="date" min="2000-01-01" max="2099-12-31"></label>
        <div><button type="submit" class="primary">Aggiungi attività</button></div>
      </form>
      <div class="inline-fields" data-filter>
        <label>Mostra
          <select name="status">
            <option value="open">Da fare</option>
            <option value="done">Fatte</option>
            <option value="all">Tutte</option>
          </select>
        </label>
      </div>
      <ul class="agenda-tasks__list"></ul>
      <p class="feedback" role="status" hidden></p>
      <div class="dialog-actions"><button type="button" data-close>Chiudi</button></div>
    </dialog>
  `);
  const dialog = container.querySelector('dialog');
  const feedback = container.querySelector('.feedback');
  const form = container.querySelector('[data-create]');
  const status = container.querySelector('[name="status"]');
  const list = container.querySelector('ul');
  let scope = null;
  let generation = 0;

  const link = () => scope?.appointmentId ? { appointmentId: scope.appointmentId } : scope?.documentId ? { documentId: scope.documentId } : {};

  function message(text = '', error = false) {
    feedback.hidden = !text;
    feedback.textContent = text;
    feedback.classList.toggle('error', error);
  }

  function render(tasks) {
    list.replaceChildren(...(tasks.length ? tasks : [null]).map(task => {
      const item = document.createElement('li');
      if (!task) {
        item.textContent = t('Nessuna attività.');
        return item;
      }
      const label = document.createElement('span');
      label.textContent = taskLabel(task);
      item.append(label);
      if (task.description) {
        const description = document.createElement('p');
        description.className = 'muted';
        description.textContent = task.description;
        item.append(description);
      }
      if (task.status === 'open' && task.dueDate && task.dueDate < studioToday()) item.classList.add('agenda-tasks__late');
      if (can('tasks:write')) {
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.textContent = t(task.status === 'open' ? 'Segna come fatta' : 'Riapri');
        toggle.setAttribute('aria-label', toggle.textContent + ': ' + task.title);
        toggle.addEventListener('click', () => change(task, task.status === 'open' ? 'done' : 'open'));
        item.append(toggle);
      }
      if (Number.isSafeInteger(task.appointmentStart) && !scope?.appointmentId) {
        const day = document.createElement('button');
        day.type = 'button';
        day.textContent = t('Apri il giorno');
        day.addEventListener('click', () => {
          dialog.close();
          onOpenDay(task.appointmentStart);
        });
        item.append(day);
      }
      return item;
    }));
  }

  async function load() {
    const token = ++generation;
    const query = new URLSearchParams({ status: status.value, ...link() });
    try {
      const data = await request('/api/tasks?' + query);
      if (token !== generation) return;
      render(data.tasks);
      onCounts(data.counts);
    } catch (error) {
      if (token === generation) message(error.message, true);
    }
  }

  async function change(task, next) {
    message();
    try {
      await request('/api/tasks/' + encodeURIComponent(task.id), { method: 'PATCH', body: { version: task.version, status: next } });
      message(t(next === 'done' ? 'Attività completata.' : 'Attività riaperta.'));
    } catch (error) {
      message(error.message, true);
    }
    await load();
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    message();
    try {
      await request('/api/tasks', { method: 'POST', body: {
        title: form.elements.title.value, description: form.elements.description.value, dueDate: form.elements.dueDate.value || null,
        ...link(),
      } });
      form.reset();
      form.elements.dueDate.value = studioToday();
      message(t('Attività aggiunta.'));
      status.value = 'open';
      await load();
    } catch (error) {
      message(error.message, true);
    }
  });
  status.addEventListener('change', load);
  container.querySelector('[data-close]').addEventListener('click', () => dialog.close());

  // scope: null per tutte le attività; { appointmentId, patientName, title } per quelle di una visita, { documentId, … } per quelle di un allegato.
  function open(nextScope = null, { create = false } = {}) {
    scope = nextScope;
    container.querySelector('h2').textContent = scope ? t('Attività di {0}', scope.patientName) : t('Elenco attività');
    container.querySelector('[data-scope]').textContent = scope?.documentId ? t('Collegate all’allegato {0}.', scope.title) : scope ? t('Collegate all’appuntamento selezionato.') : '';
    form.hidden = !can('tasks:write');
    form.reset();
    form.elements.dueDate.value = studioToday();
    if (create && scope?.title) form.elements.title.value = scope.title;
    status.value = 'open';
    message();
    list.replaceChildren();
    if (!dialog.open) dialog.showModal();
    if (create) form.elements.title.focus();
    return load();
  }

  return { open, refresh: load };
}
