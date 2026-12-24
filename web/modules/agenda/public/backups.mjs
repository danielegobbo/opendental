import { can } from './access.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { button, element, table } from './list-tools.mjs';
import { sizeText } from './mail-compose.mjs';
import { zonedFormat } from './studio-zone.mjs';

const path = '/api/maintenance/backups';
const when = value => zonedFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));

/** Gestione › Copie di sicurezza (Backup del desktop): copia con esito, controllo, scaricamento e ripristino al riavvio. */
export function mountBackups({ request, container }) {
  const canRestore = can('backup:restore');
  const details = element('details', undefined, 'price-tools');
  details.id = 'backups';
  details.innerHTML = translateMarkup(`
    <summary>Copie di sicurezza</summary>
    <div class="billing-tools">
      <p class="muted">La copia contiene tutto l’archivio, compresi dati clinici, immagini e utenti. Resta sul server: conservane una anche altrove, in un luogo protetto.</p>
      <p data-last></p>
      <p class="feedback" role="status" data-status></p>
      <div data-pending hidden class="backup-pending"><p></p><button type="button" data-cancel>Annulla il ripristino</button></div>
      <div class="account-operation-actions"><button type="button" class="primary" data-create>Crea una copia adesso</button></div>
      <div data-list></div>
      <p class="muted" data-help hidden>Il ripristino parte al prossimo riavvio del server. Prima di sostituire l’archivio, il server ne conserva una copia. Ciò che è stato registrato dopo la copia scelta non sarà più visibile.</p>
    </div>`);
  container.append(details);
  const $ = selector => details.querySelector(selector);

  function message(text = '', error = false) {
    $('[data-status]').textContent = text;
    $('[data-status]').classList.toggle('error', error);
  }
  async function send(suffix, options, text, waiting) {
    message(waiting ?? '');
    for (const node of details.querySelectorAll('button')) node.disabled = true;
    try {
      const data = await request(path + suffix, options);
      render(data);
      message(text ? text(data) : '');
    } catch (error) {
      // L'elenco riporta anche l'esito della copia non riuscita.
      await request(path).then(render, () => { for (const node of details.querySelectorAll('button')) node.disabled = false; });
      message(error.message, true);
    }
  }
  function render(data) {
    $('[data-create]').hidden = !data.available;
    $('[data-create]').disabled = false;
    $('[data-cancel]').disabled = false;
    if (!data.available) {
      $('[data-last]').textContent = t('Le copie richiedono un archivio su disco.');
      return;
    }
    const last = data.copies[0];
    $('[data-last]').textContent = [last ? t('Ultima copia: {0}.', when(last.createdAt)) : t('Non c’è ancora nessuna copia.'),
      data.overdue && last && t('Sono passati più di {0} giorni: crea una nuova copia.', data.warnDays),
      data.failure && t('Ultima operazione non riuscita ({0}): {1}', when(data.failure.createdAt), t(data.failure.error))].filter(Boolean).join(' ');
    $('[data-last]').classList.toggle('message-failed', data.overdue || Boolean(data.failure));
    $('[data-pending]').hidden = !data.pending;
    $('[data-cancel]').hidden = !canRestore;
    if (data.pending) $('[data-pending] p').textContent = t('Al prossimo riavvio il server ripristina {0}, richiesto da {1}. Fino ad allora si lavora sull’archivio attuale.', data.pending.name, data.pending.actor);
    $('[data-help]').hidden = !canRestore || !data.copies.length;
    $('[data-list]').replaceChildren(...data.copies.length ? [table([t('Data'), t('Nome'), t('Dimensione'), t('Creata da'), ''], data.copies.map(copy => {
      const row = element('tr');
      const actions = element('td', undefined, 'billing-actions');
      const target = '/' + encodeURIComponent(copy.name);
      actions.append(button(t('Controlla'), () => send(target + '/check', { method: 'POST', body: {} },
        ({ checked }) => t('Copia integra: {0} pazienti e {1} appuntamenti.', checked.patients, checked.appointments), t('Controllo in corso…')), t('Controlla la copia {0}', copy.name)));
      if (can('backup:download')) {
        const link = Object.assign(element('a', t('Scarica'), 'button'), { href: path + target });
        link.setAttribute('aria-label', t('Scarica la copia {0}', copy.name));
        actions.append(link);
      }
      if (canRestore) actions.append(button(t('Ripristina'), () => {
        if (window.confirm(t('Ripristinare la copia del {0} al prossimo riavvio? I dati registrati dopo quella data non saranno più visibili.', when(copy.createdAt)))) {
          send(target + '/restore', { method: 'POST', body: {} }, () => t('Ripristino programmato: riavvia il server per completarlo.'), t('Controllo in corso…'));
        }
      }, t('Ripristina la copia {0}', copy.name)), button(t('Elimina'), () => {
        if (window.confirm(t('Eliminare la copia {0}?', copy.name))) send(target, { method: 'DELETE' }, () => t('Copia eliminata.'));
      }, t('Elimina la copia {0}', copy.name)));
      row.append(element('td', when(copy.createdAt)), element('td', copy.name), element('td', sizeText(copy.sizeBytes)), element('td', copy.actor || '—'), actions);
      return row;
    }))] : []);
  }
  $('[data-create]').addEventListener('click', () => send('', { method: 'POST', body: {} }, data => t('Copia creata e verificata: {0}.', data.copies[0].name), t('Copia in corso…')));
  $('[data-cancel]').addEventListener('click', () => send('/restore', { method: 'DELETE' }, () => t('Ripristino annullato.')));
  details.addEventListener('toggle', () => { if (details.open) send(''); });
}
