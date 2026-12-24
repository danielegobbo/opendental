import { definitionLabel, definitionOptions } from './definitions.mjs';
import { t, translateMarkup } from './i18n.mjs';
import { openMountEditor } from './mount-editor.mjs';
import { darkColors, imageItems } from './mount-layouts.mjs';

const path = '/api/tables/mount-layouts';

/** Gestione: schemi dei montaggi dello studio. Ogni montaggio ne copia uno alla creazione, quindi le modifiche valgono per i nuovi. */
export function mountMountLayouts({ request, container, writable }) {
  container.innerHTML = translateMarkup(`
    <details class="price-tools" id="studio-mount-layouts">
      <summary>Schemi dei montaggi radiografici</summary>
      <p class="muted">Le modifiche valgono per i nuovi montaggi: quelli già creati conservano la propria disposizione.</p>
      <ul class="documents-list"></ul>
      <button type="button" data-new>Nuovo schema</button>
      <p class="feedback" role="status" hidden></p>
    </details>`);
  const section = container.querySelector('#studio-mount-layouts');
  const list = section.querySelector('ul');
  const status = section.querySelector('[role="status"]');
  const create = section.querySelector('[data-new]');
  create.hidden = !writable;
  let layouts = [];

  const feedback = (message, error = false) => {
    status.textContent = message;
    status.hidden = !message;
    status.classList.toggle('error', error);
  };
  async function call(options) {
    ({ layouts } = await request(path, options));
    paint();
  }
  const run = async (options, message = '') => {
    try {
      await call(options);
      feedback(message);
    } catch (error) {
      feedback(error.message, true);
    }
  };

  function edit(layout) {
    const head = document.createElement('div');
    head.className = 'documents-controls';
    head.innerHTML = translateMarkup(`
      <label>Nome dello schema <input name="name" maxlength="80" required></label>
      <label>Cartella dei montaggi <select name="folder" required></select></label>
      <label>Scala: pixel per unità <input name="scale" type="number" min="0.001" max="100000" step="any"></label>
      <label>Unità di misura <input name="units" maxlength="10" value="mm"></label>
      <label>Decimali <input name="decimals" type="number" min="0" max="5" value="1"></label>`);
    const field = name => head.querySelector(`[name="${name}"]`);
    field('folder').append(...definitionOptions('document-folder', layout?.folder ?? 'radiografie'));
    field('folder').value = layout?.folder ?? 'radiografie';
    field('name').value = layout ? t(layout.name) : '';
    if (layout?.scale) for (const [name, key] of [['scale', 'value'], ['units', 'units'], ['decimals', 'decimals']]) field(name).value = layout.scale[key];
    openMountEditor({
      title: t(layout ? 'Modifica schema' : 'Nuovo schema'), head: [head],
      design: layout?.design ?? { width: 1280, height: 480, ...darkColors, items: [] },
      async onSave({ design }) {
        // Il nome tradotto di uno schema iniziale non sostituisce quello originale se non è stato toccato.
        const name = layout && field('name').value === t(layout.name) ? layout.name : field('name').value;
        const scale = field('scale').value ? { value: field('scale').valueAsNumber, units: field('units').value, decimals: field('decimals').valueAsNumber } : null;
        await call({ method: 'PUT', body: { ...(layout && { id: layout.id, version: layout.version }), name, folder: field('folder').value, scale, design } });
        feedback(t('Schema salvato.'));
      },
    });
  }

  function paint() {
    list.replaceChildren(...layouts.map((layout, index) => {
      const item = document.createElement('li');
      const text = document.createElement('span');
      const name = t(layout.name);
      text.textContent = [name, t('{0} caselle', imageItems(layout.design).length), definitionLabel('document-folder', layout.folder)].filter(Boolean).join(' · ');
      item.append(text);
      if (!writable) return item;
      const button = (label, title, action, disabled = false) => {
        const node = document.createElement('button');
        node.type = 'button';
        node.textContent = label;
        node.setAttribute('aria-label', title);
        node.disabled = disabled;
        node.addEventListener('click', action);
        item.append(' ', node);
      };
      const key = { id: layout.id, version: layout.version };
      button(t('Modifica'), t('Modifica schema {0}', name), () => edit(layout));
      button('↑', t('Sposta su {0}', name), () => run({ method: 'PUT', body: { ...key, move: -1 } }), !index);
      button('↓', t('Sposta giù {0}', name), () => run({ method: 'PUT', body: { ...key, move: 1 } }), index === layouts.length - 1);
      button(t('Elimina'), t('Elimina schema {0}', name), () => {
        if (window.confirm(t('Eliminare lo schema «{0}»? I montaggi già creati restano.', name))) run({ method: 'PUT', body: { ...key, remove: true } }, t('Schema eliminato.'));
      });
      return item;
    }));
  }
  create.addEventListener('click', () => edit(null));
  section.addEventListener('toggle', () => { if (section.open) run(); });
}
