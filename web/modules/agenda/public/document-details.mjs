// Finestre di un allegato: PDF, nota e firma, storico e spostamento a un altro paziente.
import { definitionLabel } from './definitions.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { zonedFormat } from './studio-zone.mjs';

const birthDates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const day = value => birthDates.format(new Date(value + 'T00:00:00Z'));
const moment = value => zonedFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
export const kindLabels = { document: 'Documento', radiograph: 'Radiografia', photo: 'Foto', file: 'File' };

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

/** Firma con mouse, penna o dito su un canvas. */
export function signaturePad(canvas) {
  const pen = canvas.getContext('2d');
  let drawing = false;
  let signed = false;
  const point = event => {
    const box = canvas.getBoundingClientRect();
    return [(event.clientX - box.left) * canvas.width / box.width, (event.clientY - box.top) * canvas.height / box.height];
  };
  canvas.addEventListener('pointerdown', event => {
    drawing = true;
    canvas.setPointerCapture(event.pointerId);
    Object.assign(pen, { lineWidth: 2.5, lineCap: 'round', strokeStyle: '#1b2b27' });
    pen.beginPath();
    pen.moveTo(...point(event));
  });
  canvas.addEventListener('pointermove', event => {
    if (!drawing) return;
    pen.lineTo(...point(event));
    pen.stroke();
    signed = true;
  });
  for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, () => { drawing = false; });
  return {
    get signed() { return signed; },
    clear() {
      pen.clearRect(0, 0, canvas.width, canvas.height);
      signed = false;
    },
    base64: () => canvas.toDataURL('image/png').split(',')[1],
  };
}

/**
 * endpoint() dà l'indirizzo dei documenti del paziente scelto; session() cambia con il paziente e chiude le finestre rimaste aperte.
 * onChanged(message) ricarica l'elenco dopo una modifica.
 */
export function mountDocumentDetails({ container, request, endpoint, session, canEdit, can, onChanged }) {
  // Finestra creata all'apertura; restituisce i suoi elementi e un controllo che la richiesta riguardi ancora lo stesso paziente.
  function open(id, title, name, markup) {
    const dialog = element('dialog', undefined, 'document-details');
    dialog.setAttribute('aria-labelledby', id);
    dialog.innerHTML = '<h2></h2><p class="muted" data-name></p>' + translateMarkup(markup) + translateMarkup(`
      <p class="feedback" role="status" hidden></p>
      <div class="dialog-actions"><button type="button" data-close>Chiudi</button></div>`);
    const heading = dialog.querySelector('h2');
    heading.id = id;
    heading.textContent = title;
    dialog.querySelector('[data-name]').textContent = name;
    dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => dialog.remove());
    const token = session();
    const status = dialog.querySelector('[role="status"]');
    container.append(dialog);
    dialog.showModal();
    return {
      dialog, $: selector => dialog.querySelector(selector), actions: dialog.querySelector('.dialog-actions'),
      current: () => dialog.open && token === session(),
      feedback(message = '', error = false) {
        status.textContent = message;
        status.hidden = !message;
        status.classList.toggle('error', error);
      },
    };
  }
  const base = attachment => endpoint() + '/' + encodeURIComponent(attachment.id);

  function showPdf(attachment) {
    const view = open('documents-pdf-title', t('Documento PDF'), attachment.name, '<iframe class="document-pdf"></iframe>');
    view.dialog.classList.add('is-wide');
    const frame = view.$('iframe');
    frame.title = attachment.name;
    frame.src = base(attachment) + '?preview=1';
    const print = element('button', t('Stampa'));
    print.type = 'button';
    print.disabled = true;
    frame.addEventListener('load', () => { print.disabled = false; });
    print.addEventListener('click', () => {
      try {
        frame.contentWindow.focus();
        frame.contentWindow.print();
      } catch {
        view.feedback(t('Usa il comando di stampa del visualizzatore PDF.'), true);
      }
    });
    view.actions.prepend(print);
  }

  async function showSignature(attachment) {
    const maySign = canEdit && can('documents:sign');
    const view = open('documents-sign-title', t('Nota e firma'), attachment.name, `
      <form>
        <label>Nota <textarea name="note" rows="4" maxlength="2000"></textarea></label>
        <div data-signature hidden>
          <p data-signed></p>
          <img class="documents-signature" alt="Firma sul documento">
          <button type="button" data-remove>Togli firma</button>
        </div>
        <details data-new>
          <summary>Aggiungi una firma</summary>
          <label>Firmatario <input name="signer" maxlength="120"></label>
          <p class="muted">Firma nel riquadro con il mouse, la penna o il dito. La firma vale per la nota e per il file: se la nota cambia va ripetuta.</p>
          <canvas class="documents-signature" width="600" height="180" aria-label="Riquadro per la firma"></canvas>
          <button type="button" data-clear>Cancella firma</button>
        </details>
        <button type="submit" class="primary">Salva nota e firma</button>
      </form>`);
    const { $ } = view;
    const form = $('form');
    const fields = form.elements;
    const pad = signaturePad($('canvas'));
    let version = null;
    fields.note.readOnly = !canEdit;
    fields.note.disabled = true;
    $('[type="submit"]').disabled = true;
    $('[type="submit"]').hidden = !canEdit;
    $('[data-new]').hidden = !maySign;
    $('[data-remove]').hidden = !maySign;
    $('[data-clear]').addEventListener('click', () => pad.clear());

    function show(data) {
      ({ version } = data);
      fields.note.value = data.note;
      fields.note.disabled = false;
      const { signature } = data;
      $('[data-signature]').hidden = !signature;
      $('[data-new] summary').textContent = t(signature ? 'Sostituisci la firma' : 'Aggiungi una firma');
      if (!signature) return;
      const line = $('[data-signed]');
      line.textContent = t(signature.valid ? 'Firmato da {0} il {1}, registrato da {2}.'
        : 'Firma non più valida: la nota o il file sono cambiati dopo la firma di {0} del {1}, registrata da {2}.',
      signature.signer, moment(signature.signedAt), signature.recordedBy);
      line.classList.toggle('error', !signature.valid);
      $('[data-signature] img').src = base(attachment) + '/signature?image=1&at=' + encodeURIComponent(signature.signedAt);
    }
    async function run(options, message) {
      const submit = $('[type="submit"]');
      submit.disabled = true;
      try {
        const data = await request(base(attachment) + '/signature', options);
        if (!view.current()) return;
        show(data);
        view.feedback(message);
        if (options) {
          pad.clear();
          fields.signer.value = '';
          $('[data-new]').open = false;
          await onChanged();
        }
      } catch (error) {
        if (view.current()) view.feedback(error.message, true);
      } finally {
        submit.disabled = version === null;
      }
    }
    $('[data-remove]').addEventListener('click', () => run({ method: 'PATCH', body: { version, note: fields.note.value, signature: null } }, t('Firma tolta.')));
    form.addEventListener('submit', event => {
      event.preventDefault();
      const signing = pad.signed || Boolean(fields.signer.value.trim());
      if (signing && !pad.signed) return view.feedback(t('Aggiungi la firma prima di salvare.'), true);
      run({ method: 'PATCH', body: { version, note: fields.note.value,
        ...(signing && { signature: { signer: fields.signer.value, imageBase64: pad.base64() } }) } }, t('Nota e firma salvate.'));
    });
    await run();
  }

  const fieldLabels = {
    name: 'Nome file', nome: 'Nome file', folder: 'Cartella', kind: 'Tipo', description: 'Descrizione', acquiredOn: 'Data di acquisizione', acquiredTime: 'Ora',
    providerId: 'Operatore', teeth: 'Denti FDI', archivedAt: 'Archiviato', appointmentId: 'Appuntamento', note: 'Nota', firmatario: 'Firmatario',
    dataFirma: 'Data della firma', view: 'Regolazioni dell’immagine', scale: 'Scala delle misure', paziente: 'Paziente',
  };
  function fieldValue(field, value, names) {
    if (value === null || value === '') return '—';
    if (field === 'folder') return definitionLabel('document-folder', value, value);
    if (field === 'kind') return t(kindLabels[value] ?? value);
    if (field === 'providerId') return names.providerId[value] ?? value;
    if (field === 'acquiredOn') return day(value);
    if (field === 'archivedAt' || field === 'dataFirma') return moment(value);
    if (field === 'teeth') return JSON.parse(value).join(', ') || '—';
    return String(value);
  }
  // Regolazioni, disegni, scala e collegamenti si indicano senza i valori interni.
  const plain = new Set(['view', 'scale', 'appointmentId', 'paziente', 'signature']);
  function historyLines({ kind, changes }, names) {
    if (kind === 'created') return [t('Allegato acquisito.')];
    if (changes.paziente) return [t('Spostato da un’altra scheda.')];
    const lines = [];
    let drawings = false;
    for (const [field, [before, after]] of Object.entries(changes)) {
      if (field.startsWith('disegno ')) drawings = true;
      else if (fieldLabels[field]) {
        lines.push(plain.has(field) ? t('{0}: modificato', t(fieldLabels[field]))
          : t('{0}: da {1} a {2}', t(fieldLabels[field]), fieldValue(field, before, names), fieldValue(field, after, names)));
      }
    }
    if (drawings) lines.push(t('Disegni modificati'));
    return lines;
  }

  async function showHistory(attachment) {
    const view = open('documents-history-title', t('Storico dell’allegato'), attachment.name, '<ol class="document-history"></ol>');
    try {
      const { events, names } = await request(base(attachment) + '/history');
      if (!view.current()) return;
      const rows = events.map(event => ({ event, lines: historyLines(event, names) })).filter(row => row.lines.length);
      view.$('ol').append(...rows.map(({ event, lines }) => {
        const item = element('li');
        item.append(element('strong', [moment(event.occurredAt), event.actor].filter(Boolean).join(' · ')), ...lines.map(line => element('p', line)));
        return item;
      }));
      if (!rows.length) view.feedback(t('Nessuna modifica registrata.'));
    } catch (error) {
      if (view.current()) view.feedback(error.message, true);
    }
  }

  /** target: { id, name, version, mount } dove mount indica un montaggio con tutte le sue immagini. */
  function showMove(target) {
    const view = open('documents-move-title', t(target.mount ? 'Sposta montaggio a un altro paziente' : 'Sposta a un altro paziente'), target.name, `
      <p class="muted" data-hint></p>
      <form class="documents-controls">
        <label>Cerca paziente <input name="q" type="search" maxlength="120" required></label>
        <button type="submit">Cerca</button>
      </form>
      <ul class="documents-list"></ul>`);
    const { $ } = view;
    $('[data-hint]').textContent = t(target.mount ? 'Il montaggio passa alla nuova scheda con tutte le sue immagini.'
      : 'L’allegato passa alla nuova scheda con nota, firma e attività; il collegamento all’appuntamento si toglie.');
    const query = $('[name="q"]');
    query.focus();
    async function move(patient) {
      const name = patient.firstName + ' ' + patient.lastName;
      if (!window.confirm(t('Spostare «{0}» nella scheda di {1}?', target.name, name))) return;
      try {
        await request(endpoint() + '/' + (target.mount ? 'mounts/' : '') + encodeURIComponent(target.id) + '/move', {
          method: 'POST', body: { version: target.version, patientId: patient.id } });
        if (!view.current()) return;
        view.dialog.close();
        await onChanged(t('Spostato nella scheda di {0}.', name), target);
      } catch (error) {
        if (view.current()) view.feedback(error.message, true);
      }
    }
    $('form').addEventListener('submit', async event => {
      event.preventDefault();
      try {
        const { patients } = await request('/api/patients?' + new URLSearchParams({ q: query.value }));
        if (!view.current()) return;
        const others = patients.filter(patient => !endpoint().includes(patient.id));
        $('ul').replaceChildren(...others.map(patient => {
          const item = element('li');
          const label = [patient.firstName + ' ' + patient.lastName, patient.birthDate && day(patient.birthDate)].filter(Boolean).join(' · ');
          const choose = element('button', t('Sposta qui'));
          choose.type = 'button';
          choose.setAttribute('aria-label', t('Sposta nella scheda di {0}', label));
          choose.addEventListener('click', () => move(patient));
          item.append(element('span', label), choose);
          return item;
        }));
        view.feedback(others.length ? '' : t('Nessun paziente trovato.'));
      } catch (error) {
        if (view.current()) view.feedback(error.message, true);
      }
    });
  }

  return {
    showPdf, showSignature, showHistory, showMove,
    close() { for (const dialog of container.querySelectorAll('dialog.document-details')) dialog.close(); },
  };
}
