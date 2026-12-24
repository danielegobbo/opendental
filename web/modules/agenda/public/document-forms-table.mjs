import { definitionLabel, definitionOptions } from './definitions.mjs';
import { t, translateMarkup } from './i18n.mjs';

const path = '/api/tables/document-forms';

/** Gestione: file standard dello studio da copiare nella scheda di un paziente. readFile prepara un file per l'invio. */
export function mountDocumentForms({ request, container, writable, readFile, accept }) {
  container.innerHTML = translateMarkup(`
    <details class="price-tools" id="studio-document-forms">
      <summary>Moduli standard dello studio</summary>
      <p class="muted">File pronti da inserire nella scheda di un paziente con «Inserisci modulo» in Documenti e immagini. Le copie già inserite non cambiano.</p>
      <form class="documents-controls">
        <label>File del modulo <input name="file" type="file" required></label>
        <label>Cartella di destinazione <select name="folder" required></select></label>
        <button type="submit">Aggiungi modulo</button>
      </form>
      <ul class="documents-list"></ul>
      <p class="feedback" role="status" hidden></p>
    </details>`);
  const section = container.querySelector('#studio-document-forms');
  const form = section.querySelector('form');
  const list = section.querySelector('ul');
  const status = section.querySelector('[role="status"]');
  const fields = form.elements;
  form.hidden = !writable;
  fields.file.accept = accept;

  async function run(suffix = '', options, message = '') {
    status.classList.remove('error');
    try {
      const { forms } = await request(path + suffix, options);
      paint(forms);
      status.textContent = message;
      return true;
    } catch (error) {
      status.textContent = error.message;
      status.classList.add('error');
      return false;
    } finally {
      status.hidden = !status.textContent;
    }
  }

  function paint(forms) {
    list.replaceChildren(...forms.map(item => {
      const row = document.createElement('li');
      const text = document.createElement('span');
      text.textContent = [item.name, !item.active && t('Disattivato')].filter(Boolean).join(' · ');
      row.append(text);
      const folder = document.createElement('select');
      folder.setAttribute('aria-label', t('Cartella di {0}', item.name));
      folder.append(...definitionOptions('document-folder', item.folder));
      folder.value = item.folder;
      folder.disabled = !writable;
      folder.addEventListener('change', () => change({ folder: folder.value }));
      const change = body => run('/' + item.id, { method: 'PATCH', body: { version: item.version, ...body } }, t('Modulo aggiornato.'));
      if (!writable) {
        text.textContent += ' · ' + definitionLabel('document-folder', item.folder);
        return row;
      }
      const button = (label, title, action) => {
        const node = document.createElement('button');
        node.type = 'button';
        node.textContent = label;
        node.setAttribute('aria-label', title);
        node.addEventListener('click', action);
        return node;
      };
      row.append(' ', folder, ' ', button(t(item.active ? 'Disattiva' : 'Attiva'), t(item.active ? 'Disattiva {0}' : 'Attiva {0}', item.name), () => change({ active: !item.active })),
        ' ', button(t('Elimina'), t('Elimina {0}', item.name), () => {
          if (window.confirm(t('Eliminare il modulo «{0}»? Le copie già inserite restano nelle schede.', item.name))) {
            run('/' + item.id + '?version=' + item.version, { method: 'DELETE' }, t('Modulo eliminato.'));
          }
        }));
      return row;
    }));
  }

  section.addEventListener('toggle', () => {
    if (!section.open) return;
    const chosen = fields.folder.value;
    fields.folder.replaceChildren(...definitionOptions('document-folder'));
    fields.folder.value = chosen || 'altro';
    run();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    try {
      const file = await readFile(fields.file.files[0]);
      if (await run('', { method: 'POST', body: { ...file, folder: fields.folder.value } }, t('Modulo aggiunto.'))) fields.file.value = '';
    } catch (error) {
      status.textContent = error.message;
      status.hidden = false;
      status.classList.add('error');
    }
  });
}
