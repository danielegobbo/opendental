import { locale, t } from './i18n.mjs';
import { today, zonedFormat } from './studio-zone.mjs';
import { browserStations, messageText, recipientLabel } from './staff-messages.mjs';

const interval = 10_000;

/** Avvisi a comparsa di messaggi interni e attività nuove, controllati ogni dieci secondi senza rinnovare la sessione. */
export function mountStaffAlerts({ onCounts, onClock, onOpenTask, onReadTask, onAcknowledge, onReply, onMessagesChange, onOpenBackups }) {
  const box = document.createElement('section');
  box.className = 'staff-alerts';
  box.setAttribute('role', 'log');
  box.setAttribute('aria-label', t('Avvisi'));
  document.body.append(box);
  const title = document.title;
  let painted = '';
  let messagesState = null;
  let running = null;
  let again = false;
  let timer;
  // Una volta per apertura della pagina: chi rimanda ritrova l'avviso alla prossima.
  let backupDismissed = false;

  // Con una finestra aperta il resto della pagina non risponde: gli avvisi stanno in cima a quella più in alto, senza coprirne i comandi.
  function place() {
    const host = [...document.querySelectorAll('dialog:modal')].at(-1) ?? document.body;
    if (box.parentElement !== host) host.prepend(box);
  }
  document.addEventListener('close', place, true);

  function card(text, detail, actions) {
    const node = document.createElement('article');
    node.append(Object.assign(document.createElement('strong'), { textContent: text }));
    if (detail) node.append(Object.assign(document.createElement('p'), { textContent: detail }));
    for (const [label, action, accessibleName] of actions) {
      const button = Object.assign(document.createElement('button'), { type: 'button', textContent: label });
      if (accessibleName) button.setAttribute('aria-label', accessibleName);
      button.addEventListener('click', () => { button.disabled = true; action(); });
      node.append(button);
    }
    return node;
  }

  function taskCard(task) {
    const reminder = task.repeat && task.dueDate && task.dueDate <= today();
    const heading = task.status === 'done' ? t('Fatta da {0}', task.doneBy) : reminder ? t('Promemoria') : t('Attività nuova o aggiornata');
    return card(heading + ': ' + task.title, [task.patientName, task.assignee && t('Assegnata a {0}', task.assignee), t('Creata da {0}', task.createdBy)].filter(Boolean).join(' · '), [
      [t('Apri'), () => onOpenTask(task.id), t('Apri attività: {0}', task.title)],
      [t('Segna come letta'), () => onReadTask(task.id), t('Segna come letta: {0}', task.title)],
    ]);
  }

  function messageCard(message) {
    const time = zonedFormat(locale, { timeStyle: 'short' }).format(new Date(message.createdAt));
    return card(messageText(message), message.sender + ' → ' + recipientLabel(message) + ' · ' + time, [
      [t('Letto'), () => onAcknowledge(message.id), t('Segna come letto: {0}', messageText(message))],
      ...onReply ? [[t('Rispondi'), () => onReply(message), t('Rispondi a {0}', message.sender)]] : [],
    ]);
  }

  function paint({ messages = [], freshTasks = [], backupOverdue = false }) {
    place();
    const overdue = backupOverdue && !backupDismissed;
    const state = JSON.stringify([messages, freshTasks, overdue]);
    if (state === painted) {
      for (const button of box.querySelectorAll('button')) button.disabled = false;
      return;
    }
    painted = state;
    const total = messages.length + freshTasks.length;
    const shown = [...messages.map(messageCard), ...freshTasks.map(taskCard)].slice(0, 5);
    if (overdue) shown.push(card(t('Copia di sicurezza da fare'), t('L’ultima copia manca o è vecchia.'), [
      [t('Apri le copie'), () => { backupDismissed = true; onOpenBackups(); refresh(); }], [t('Più tardi'), () => { backupDismissed = true; refresh(); }]]));
    box.replaceChildren(...shown, ...total > 5 ? [Object.assign(document.createElement('p'), { textContent: t('Altri avvisi: {0}', total - 5) })] : []);
    document.title = total ? '(' + total + ') ' + title : title;
  }

  async function check() {
    // fetch diretto: la richiesta periodica non conta come attività della persona.
    const response = await fetch('/api/staff-alerts?' + new URLSearchParams({ stations: browserStations().join(',') })).catch(() => null);
    if (response?.status === 401) return clearInterval(timer);
    if (!response?.ok) return;
    const data = await response.json();
    if (data.tasks) onCounts(data.tasks);
    if (data.clock) onClock(data.clock);
    paint(data);
    const state = JSON.stringify([data.messages, data.lastConfirmation]);
    if (messagesState !== null && state !== messagesState) onMessagesChange();
    messagesState = state;
  }

  // Una richiesta alla volta; un aggiornamento chiesto nel frattempo riparte subito dopo.
  function refresh() {
    if (running) {
      again = true;
      return running;
    }
    running = check().catch(() => {}).finally(() => {
      running = null;
      if (again) {
        again = false;
        refresh();
      }
    });
    return running;
  }
  timer = setInterval(refresh, interval);
  refresh();
  return { refresh };
}
