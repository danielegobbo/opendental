import { can } from './access.mjs';
import { detailsFor, readBase64 } from './document-files.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { button, element, fullName } from './list-tools.mjs';
import { zonedFormat } from './studio-zone.mjs';

const plainFile = /\.(?:txt|csv|ics|vcf)$/i;
const placeholder = /\{(?:nome|cognome|studio)\}/;
export const sizeText = bytes => bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + ' kB' : (bytes / 1024 / 1024).toLocaleString(locale, { maximumFractionDigits: 1 }) + ' MB';
const when = value => zonedFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
const addresses = value => (value ?? '').split(/[,;]/).map(part => part.trim()).filter(Boolean);

/** Destinatari, oggetto e testo citato di una risposta o di un inoltro; gli indirizzi dello studio non tornano tra i destinatari. */
export function answerTo(message, mode, own) {
  const ours = new Set(own.map(({ address }) => address.toLowerCase()));
  const received = message.direction === 'in';
  const prefix = mode === 'forward' ? 'I: ' : 'R: ';
  const subject = (new RegExp(mode === 'forward' ? '^(?:i|fwd?|enc): ' : '^(?:r|re): ', 'i').test(message.subject) ? '' : prefix) + message.subject;
  const author = received ? message.address : message.sender || t('Studio');
  const quoted = message.body.split('\n').map(line => '> ' + line).join('\n');
  const text = '\n\n' + t('{0}, {1} ha scritto:', when(message.createdAt), author) + '\n' + quoted;
  if (mode === 'forward') return { to: '', cc: '', subject, text };
  const to = received ? [message.address] : addresses(message.recipients || message.address);
  const seen = new Set([...to.map(item => item.toLowerCase()), ...ours]);
  const others = mode === 'reply-all' ? [...received ? addresses(message.recipients) : [], ...addresses(message.cc)].filter(item => !seen.has(item.toLowerCase()) && seen.add(item.toLowerCase())) : [];
  // Si risponde dall'indirizzo che ha ricevuto o spedito il messaggio.
  const from = received ? addresses(message.recipients + ',' + message.cc).find(item => ours.has(item.toLowerCase())) : message.sender;
  return { to: to.join(', '), cc: others.join(', '), subject, text, from: own.find(({ address }) => address.toLowerCase() === from?.toLowerCase())?.address };
}

/** Finestra per scrivere un'e-mail: nuova, risposta o inoltro. `onSent` riceve il messaggio accodato. */
export async function openCompose({ request, container, options, patient = null, selectedPatient, message, mode, onSent }) {
  const { senders, texts, limits } = options;
  const start = message ? answerTo(message, mode, senders) : { to: patient?.email ?? '', cc: '', subject: '', text: '' };
  const forwarded = mode === 'forward' ? message.files.map(file => ({ ...file, kind: 'forward' })) : [];
  let linked = patient;
  let files = forwarded;
  let signature = '';
  const dialog = element('dialog', undefined, 'ledger-editor billing-tools mail-compose');
  dialog.setAttribute('aria-labelledby', 'mail-compose-title');
  dialog.innerHTML = translateMarkup(`
    <h2 id="mail-compose-title">Nuovo messaggio</h2>
    <form>
      <p class="mail-linked"><span data-linked></span> <button type="button" data-link>Abbina al paziente selezionato</button><button type="button" data-unlink>Togli abbinamento</button></p>
      <div class="account-form-grid">
        <label>Da <select name="from"></select></label>
        <label class="billing-wide">A <input name="to" maxlength="4000" required autocomplete="off" spellcheck="false"></label>
        <label>Cc <input name="cc" maxlength="4000" autocomplete="off" spellcheck="false"></label>
        <label>Ccn <input name="bcc" maxlength="4000" autocomplete="off" spellcheck="false"></label>
        <label class="billing-wide">Oggetto <input name="subject" maxlength="200" required></label>
        <label>Modello <select name="template"></select></label>
        <label>Firma <select name="signature"></select></label>
        <label class="billing-wide">Messaggio <textarea name="text" rows="11" maxlength="20000" required></textarea></label>
        <label>Allega file dal computer <input name="files" type="file" multiple></label>
        <details data-documents><summary>Allega dai documenti del paziente</summary><div data-document-list class="mail-documents"></div></details>
      </div>
      <ul data-files class="mail-files" aria-label="Allegati"></ul>
      <p class="muted">Più destinatari si separano con una virgola.</p>
      <p class="feedback error" role="alert"></p>
      <div class="account-operation-actions"><button type="submit" class="primary">Invia messaggio</button><button type="button" data-close>Chiudi</button></div>
    </form>`);
  const $ = selector => dialog.querySelector(selector);
  const form = $('form');
  const fields = form.elements;
  const feedback = $('.feedback');
  if (mode) $('h2').textContent = t({ reply: 'Rispondi', 'reply-all': 'Rispondi a tutti', forward: 'Inoltra' }[mode]);
  const option = (label, value) => new Option(label, value);
  fields.from.append(...senders.map(({ address, name }) => option(name ? `${name} <${address}>` : address, address)));
  if (start.from) fields.from.value = start.from;
  const kinds = kind => texts.filter(item => item.kind === kind);
  fields.template.append(option(t('Nessun modello'), ''), ...kinds('template').map(item => option(item.name, item.id)));
  fields.signature.append(option(t('Nessuna firma'), ''), ...kinds('signature').map(item => option(item.name, item.id)));
  for (const name of ['to', 'cc', 'subject', 'text']) fields[name].value = start[name];

  // La firma precede il testo citato e si sostituisce solo se nessuno l'ha modificata.
  function sign(id) {
    const next = texts.find(item => item.id === id)?.body ?? '';
    const current = fields.text.value;
    const block = signature && '\n\n' + signature;
    if (block && current.includes(block)) fields.text.value = current.replace(block, () => next && '\n\n' + next);
    else if (next && start.text && current.endsWith(start.text)) fields.text.value = current.slice(0, -start.text.length) + '\n\n' + next + start.text;
    else if (next) fields.text.value = current + '\n\n' + next;
    signature = next;
    fields.signature.value = next ? id : '';
  }
  const signatureFor = address => (kinds('signature').find(item => item.address.toLowerCase() === address.toLowerCase()) ?? kinds('signature').find(item => !item.address))?.id ?? '';
  fields.from.addEventListener('change', () => sign(signatureFor(fields.from.value)));
  fields.signature.addEventListener('change', () => sign(fields.signature.value));
  sign(signatureFor(fields.from.value));

  const fill = text => text.replaceAll('{studio}', senders[0]?.name || '{studio}')
    .replaceAll('{nome}', linked?.firstName ?? '{nome}').replaceAll('{cognome}', linked?.lastName ?? '{cognome}');
  fields.template.addEventListener('change', () => {
    const template = texts.find(item => item.id === fields.template.value);
    if (!template) return;
    if (template.subject && !message) fields.subject.value = fill(template.subject);
    fields.text.value = fill(template.body) + (fields.text.value.startsWith('\n') || !fields.text.value ? '' : '\n\n') + fields.text.value;
    fields.text.focus();
    fields.text.setSelectionRange(0, 0);
  });

  function showFiles() {
    $('[data-files]').replaceChildren(...files.map(file => {
      const item = element('li', file.name + ' · ' + sizeText(file.sizeBytes) + ' ');
      item.append(button(t('Togli'), () => {
        files = files.filter(other => other !== file);
        for (const box of dialog.querySelectorAll('[data-document-list] input')) if (file.kind === 'document' && box.value === file.id) box.checked = false;
        showFiles();
      }, t('Togli l’allegato {0}', file.name)));
      return item;
    }));
  }
  function add(entries) {
    const next = [...files, ...entries];
    if (next.length > limits.files || next.reduce((sum, file) => sum + file.sizeBytes, 0) > limits.bytes) {
      feedback.textContent = t('Gli allegati superano il limite: al massimo 10 file e 10 MiB in tutto.');
      return false;
    }
    feedback.textContent = '';
    files = next;
    showFiles();
    return true;
  }
  fields.files.addEventListener('change', async () => {
    try {
      const chosen = [...fields.files.files];
      // I limiti si controllano prima di leggere i file.
      const entries = chosen.map(file => ({ kind: 'file', name: plainFile.test(file.name) ? file.name : detailsFor(file).name, sizeBytes: file.size, file }));
      add(entries);
    } catch (error) {
      feedback.textContent = error.message;
    }
    fields.files.value = '';
  });
  const documentBox = $('[data-documents]');
  documentBox.addEventListener('toggle', async () => {
    const list = $('[data-document-list]');
    if (!documentBox.open || list.childElementCount || !linked) return;
    try {
      const { documents } = await request('/api/patients/' + linked.id + '/documents');
      list.replaceChildren(...documents.length ? documents.map(({ id, name, sizeBytes }) => {
        const label = element('label', undefined, 'billing-check');
        const box = Object.assign(element('input'), { type: 'checkbox', value: id });
        box.addEventListener('change', () => {
          if (!box.checked) {
            files = files.filter(file => file.id !== id);
            showFiles();
          } else if (!add([{ kind: 'document', id, name, sizeBytes }])) box.checked = false;
        });
        label.append(box, ' ' + name);
        return label;
      }) : [element('p', t('Nessun documento.'), 'muted')]);
    } catch (error) {
      feedback.textContent = error.message;
    }
  });
  function showLinked() {
    $('[data-linked]').textContent = linked ? t('Paziente: {0}', fullName(linked)) : t('Nessun paziente abbinato.');
    $('[data-unlink]').hidden = !linked;
    $('[data-link]').hidden = Boolean(linked) || !selectedPatient();
    documentBox.hidden = !linked || !can('documents:read') || !can('documents:export');
    documentBox.open = false;
    $('[data-document-list]').replaceChildren();
  }
  $('[data-link]').addEventListener('click', () => {
    linked = selectedPatient();
    if (!fields.to.value.trim()) fields.to.value = linked.email ?? '';
    showLinked();
  });
  $('[data-unlink]').addEventListener('click', () => {
    files = files.filter(file => file.kind !== 'document');
    linked = null;
    showFiles();
    showLinked();
  });
  showFiles();
  showLinked();

  const initial = fields.text.value;
  const close = () => {
    if (fields.text.value !== initial && !window.confirm(t('Chiudere senza inviare il messaggio?'))) return;
    dialog.close();
  };
  $('[data-close]').addEventListener('click', close);
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  dialog.addEventListener('close', () => dialog.remove());
  form.addEventListener('submit', async event => {
    event.preventDefault();
    feedback.textContent = '';
    if (placeholder.test(fields.subject.value + fields.text.value)) {
      feedback.textContent = t('Il modello contiene ancora campi tra parentesi graffe: completali o abbina un paziente.');
      return;
    }
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      const uploads = [];
      for (const { name, file } of files.filter(item => item.kind === 'file')) uploads.push({ name, contentBase64: await readBase64(file) });
      const { message: sent } = await request('/api/mail', { method: 'POST', body: {
        from: fields.from.value, to: fields.to.value, cc: fields.cc.value, bcc: fields.bcc.value, subject: fields.subject.value, text: fields.text.value, patientId: linked?.id ?? null,
        files: uploads, documentIds: files.filter(item => item.kind === 'document').map(({ id }) => id),
        ...(mode === 'forward' && { forwardOf: message.id, forwardFileIds: files.filter(item => item.kind === 'forward').map(({ id }) => id) }),
      } });
      dialog.close();
      onSent(sent);
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  });
  container.append(dialog);
  dialog.showModal();
  if (start.to) {
    fields.text.focus();
    fields.text.setSelectionRange(0, 0);
  } else fields.to.focus();
}
