// Montaggi radiografici del paziente: caselle, immagini non montate, posizione nella casella, informazioni, disposizione, stampa ed esportazione.
import { definitionLabel, definitionOptions } from './definitions.mjs';
import { printSheet } from './agenda-print.mjs';
import { paintDrawings } from './image-drawing.mjs';
import { composeMount, viewedImage } from './image-view.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { can } from './access.mjs';
import { acceptImages, batchLimits } from './document-files.mjs';
import { cellName, openMountEditor } from './mount-editor.mjs';
import { fillText, imageItems, isText } from './mount-layouts.mjs';
import { today } from './studio-zone.mjs';

const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const showDate = value => value ? dates.format(new Date(value + 'T00:00:00Z')) : '';
const round = value => Math.round(value * 10_000) / 10_000;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function button(label, action, title) {
  const node = element('button', label);
  node.type = 'button';
  if (title) node.setAttribute('aria-label', title);
  node.addEventListener('click', action);
  return node;
}

/** Testi di un montaggio con i segnaposto sostituiti, nello stesso ordine delle caselle. */
export const mountTexts = mount => mount.design.items.map(item => isText(item)
  ? fillText(item.text, { ...mount.fields, nascita: showDate(mount.fields.nascita), data: showDate(mount.fields.data) }) : null);

/**
 * endpoint() dà l'indirizzo dei documenti del paziente scelto e session() cambia con il paziente.
 * readFile prepara un file per l'invio; onEnlarge e onImage aprono il montaggio o una sua immagine nel visualizzatore.
 */
export function mountMounts({ section, request, canEdit, canDelete, endpoint, session, readFile, onEnlarge, onImage, onDocuments, onMove, onAcquire, onChoose, onWindow }) {
  section.innerHTML = translateMarkup(`
    <summary>Montaggi radiografici</summary>
    <p class="muted">Raccogli le immagini in uno schema (status completo, bitewing, endorali o griglia) e visualizzale insieme.</p>
    <form id="documents-mount-form" class="documents-upload">
      <label>Titolo <input id="documents-mount-title" maxlength="80" required></label>
      <label>Schema <select id="documents-mount-layout"></select></label>
      <button type="submit">Crea montaggio</button>
    </form>
    <ul id="documents-mount-list" class="documents-list"></ul>
    <p id="documents-mount-feedback" class="feedback" role="status" hidden></p>
    <div id="documents-mount-view" hidden>
      <h4></h4>
      <p class="muted" data-about></p>
      <p class="documents-note" data-note></p>
      <div class="documents-actions" data-actions></div>
      <div data-acquisition></div>
      <div class="mount-board"></div>
      <div class="documents-controls" data-cell hidden></div>
      <section class="mount-loose" aria-labelledby="documents-mount-loose">
        <h5 id="documents-mount-loose">Immagini non montate</h5>
        <p class="muted">Trascina qui un’immagine per toglierla dalla casella. Resta tra i documenti del paziente.</p>
        <ul></ul>
      </section>
    </div>`);
  const $ = selector => section.querySelector(selector);
  const view = $('#documents-mount-view');
  const board = $('.mount-board');
  const actions = $('[data-actions]');
  const cellPanel = $('[data-cell]');
  const loose = $('.mount-loose');
  const status = $('#documents-mount-feedback');
  const layoutSelect = $('#documents-mount-layout');
  $('#documents-mount-form').hidden = !canEdit;
  let state = { mounts: [], layouts: [], providers: [] };
  let images = [];
  // Montaggio aperto con le modifiche non ancora salvate.
  let open = null;
  let selected = null;
  let positioning = false;
  let dragged = null;
  let pan = null;
  let busy = false;
  // Durante un'acquisizione il server riempie le caselle: la pagina lascia scegliere solo la prossima o quella da ripetere.
  let acquiring = null;
  const editing = () => canEdit && !acquiring;

  const feedback = (message = '', error = false) => {
    status.textContent = message;
    status.hidden = !message;
    status.classList.toggle('error', error);
  };
  const imageOf = id => images.find(image => image.id === id);
  const source = id => endpoint() + '/' + encodeURIComponent(id) + '?preview=1';
  const cells = () => imageItems(open.mount.design);
  const nameOf = index => t('Casella {0}', index + 1);
  const mayLeave = () => !open?.dirty || window.confirm(t('Scartare le modifiche non salvate del montaggio?'));

  function start(id) {
    const mount = state.mounts.find(item => item.id === id);
    selected = null;
    positioning = false;
    open = mount ? { mount, slots: [...mount.slots], placements: [...mount.placements], unmounted: [...mount.unmounted], dirty: false } : null;
    render();
  }

  // Le modifiche si leggono solo se il paziente è ancora lo stesso.
  async function call(suffix = '', options, reopen = open?.mount.id) {
    const token = session();
    const next = await request(endpoint() + '/mounts' + suffix, options);
    if (token !== session()) return false;
    const known = new Set(state.mounts.map(mount => mount.id));
    const [created] = options?.method === 'POST' && !suffix ? next.mounts.filter(mount => !known.has(mount.id)) : [];
    state = next;
    try {
      const { documents } = await request(endpoint() + '?include=edit&archived=1');
      if (token === session()) images = documents.filter(item => item.category === 'image');
    } finally {
      // Il montaggio è già salvato: si riapre con la versione nuova anche se l'elenco dei file non arriva.
      if (token === session()) {
        start(created?.id ?? reopen);
        renderList();
      }
    }
    if (token !== session()) return false;
    if (options) await onDocuments();
    return true;
  }
  async function run(work, message = '') {
    if (busy) return false;
    busy = true;
    feedback();
    const token = session();
    try {
      const done = await work();
      if (token === session() && done !== false) feedback(message);
      return done !== false;
    } catch (error) {
      if (token === session()) feedback(error.message, true);
      return false;
    } finally {
      if (token === session()) busy = false;
    }
  }
  const body = extra => ({ version: open.mount.version, slots: open.slots, placements: open.placements, unmounted: open.unmounted, ...extra });
  const save = extra => call('/' + open.mount.id, { method: 'PATCH', body: body(extra) });

  function renderList() {
    const chosen = layoutSelect.value;
    layoutSelect.replaceChildren(...state.layouts.map(item => new Option(t(item.name), item.id)));
    if (state.layouts.some(item => item.id === chosen)) layoutSelect.value = chosen;
    $('#documents-mount-list').replaceChildren(...state.mounts.map(mount => {
      const item = element('li');
      const filled = mount.slots.filter(Boolean).length;
      item.append(element('span', [mount.title, showDate(mount.date), definitionLabel('document-folder', mount.folder), t(mount.layoutName),
        t('{0} immagini su {1}', filled, mount.slots.length)].filter(Boolean).join(' · ')), ' ',
      button(t('Apri'), () => { if (!acquiring && mayLeave()) { feedback(); start(mount.id); } }, t('Apri montaggio {0}', mount.title)));
      return item;
    }));
  }

  function touch() {
    open.dirty = true;
    render();
  }

  // Scambia il contenuto di due caselle; la posizione regolata segue l'immagine.
  function move(from, to) {
    if (from === to) return;
    for (const values of [open.slots, open.placements]) [values[from], values[to]] = [values[to], values[from]];
    selected = to;
    touch();
  }
  function fill(index, id) {
    const previous = open.slots[index];
    open.unmounted = open.unmounted.filter(entry => entry !== id);
    if (previous && previous !== id && !open.slots.some((slot, position) => slot === previous && position !== index)) open.unmounted.push(previous);
    open.slots[index] = id;
    open.placements[index] = null;
    selected = index;
    touch();
  }
  function empty(index) {
    const id = open.slots[index];
    if (!id) return;
    open.slots[index] = null;
    open.placements[index] = null;
    if (!open.slots.includes(id) && !open.unmounted.includes(id)) open.unmounted.push(id);
    touch();
  }

  // File scelti o trascinati: caselle libere in sequenza, a gruppi entro i limiti di una acquisizione.
  async function place(files, from = 0) {
    const list = [...files];
    if (!list.length) return;
    await run(async () => {
      const prepared = [];
      for (const file of list) prepared.push({ file: await readFile(file), size: file.size });
      if (open.dirty && !await save()) return false;
      while (prepared.length) {
        const group = [prepared.shift()];
        let bytes = group[0].size;
        while (prepared.length && group.length < batchLimits.files && bytes + prepared[0].size <= batchLimits.bytes) {
          bytes += prepared[0].size;
          group.push(prepared.shift());
        }
        if (!await call('/' + open.mount.id, { method: 'POST', body: { version: open.mount.version, start: from, files: group.map(item => item.file) } })) return false;
      }
    }, t('Immagini acquisite nelle caselle.'));
  }

  function placeStyle(node, placement) {
    const { zoom, x, y } = placement ?? { zoom: 1, x: 0, y: 0 };
    node.style.transform = `translate(${x * 100}%, ${y * 100}%) scale(${zoom})`;
  }

  function render() {
    view.hidden = !open;
    if (!open) return;
    const { mount } = open;
    const { design } = mount;
    const provider = mount.fields.operatore;
    view.querySelector('h4').textContent = mount.title + ' · ' + t(mount.layoutName);
    $('[data-about]').textContent = [[showDate(mount.date), mount.time].filter(Boolean).join(' '), definitionLabel('document-folder', mount.folder), provider,
      open.dirty && t('Modifiche non salvate')].filter(Boolean).join(' · ');
    $('[data-note]').textContent = mount.note;
    $('[data-note]').hidden = !mount.note;
    renderActions();
    renderBoard(design);
    renderCell();
    renderLoose();
  }

  function renderActions() {
    const { mount } = open;
    const nodes = [button(t('Ingrandisci, disegna e misura'), () => onEnlarge(open, pictures())), button(t('Stampa montaggio'), () => run(printMount))];
    if (can('documents:export')) nodes.push(button(t('Esporta PNG'), () => run(exportMount)));
    if (onWindow) nodes.push(button(t('In finestra'), () => onWindow(mount)));
    if (editing()) {
      const file = element('input');
      file.type = 'file';
      file.multiple = true;
      file.accept = acceptImages;
      const label = element('label', t('Acquisisci nelle caselle') + ' ', 'documents-check');
      label.append(file);
      file.addEventListener('change', () => place(file.files, selected ?? 0));
      const saveButton = button(t('Salva montaggio'), () => run(() => save(), t('Montaggio salvato.')));
      saveButton.className = 'primary';
      nodes.push(button(t('Informazioni'), editInfo), button(t('Disposizione e colori'), editLayout), ...can('documents:create') ? [label] : [],
        ...onAcquire ? [button(t('Acquisisci da un dispositivo'), acquireHere)] : [], saveButton);
    }
    if (editing() && canDelete) {
      if (can('documents:create')) nodes.push(button(t('Sposta montaggio'), () => { if (mayLeave()) onMove(mount); }));
      nodes.push(button(t('Elimina montaggio'), () => {
        if (!window.confirm(t('Eliminare il montaggio «{0}» con i suoi disegni? Le immagini restano tra i documenti.', mount.title))) return;
        run(() => call('/' + mount.id + '?version=' + mount.version, { method: 'DELETE' }, null), t('Montaggio eliminato.'));
      }));
    }
    actions.replaceChildren(...nodes);
  }

  function renderBoard(design) {
    const focused = board.contains(document.activeElement) ? document.activeElement.dataset.slot : undefined;
    Object.assign(board.style, { aspectRatio: `${design.width} / ${design.height}`, background: design.background, color: design.color });
    const texts = mountTexts(open.mount);
    let position = 0;
    board.replaceChildren(...design.items.map((item, order) => {
      const cell = element('div', undefined, 'mount-cell');
      const share = (value, whole) => value / whole * 100 + '%';
      Object.assign(cell.style, { left: share(item.x, design.width), top: share(item.y, design.height), width: share(item.width, design.width), height: share(item.height, design.height) });
      if (isText(item)) {
        cell.classList.add('is-text');
        // cqw: la grandezza segue la larghezza del montaggio sullo schermo.
        cell.style.fontSize = item.size / design.width * 100 + 'cqw';
        cell.style.background = design.textBackground ?? 'transparent';
        cell.append(element('span', texts[order]));
        return cell;
      }
      const index = position++;
      const id = open.slots[index];
      cell.dataset.slot = index;
      cell.tabIndex = 0;
      cell.setAttribute('role', 'button');
      cell.setAttribute('aria-pressed', String(index === selected));
      cell.classList.toggle('is-selected', index === selected);
      cell.classList.toggle('is-next', index === acquiring?.next);
      cell.classList.toggle('is-positioning', positioning && index === selected);
      const label = cellName(item, index + 1);
      cell.setAttribute('aria-label', [nameOf(index), label !== String(index + 1) && label, id ? imageOf(id)?.name : t('Vuota')].filter(Boolean).join(' · '));
      if (id) {
        const picture = viewedImage(source(id), '', imageOf(id)?.view);
        picture.classList.add('documents-mount-picture');
        picture.draggable = false;
        placeStyle(picture, open.placements[index]);
        cell.append(picture);
        cell.draggable = editing() && !(positioning && index === selected);
      } else cell.append(element('span', String(index + 1) + (label !== String(index + 1) ? ' · ' + label : '')));
      return cell;
    }));
    if (focused !== undefined) board.querySelector(`[data-slot="${selected ?? focused}"]`)?.focus({ preventScroll: true });
  }

  function choose(index) {
    selected = index === selected ? null : index;
    positioning = false;
    render();
    if (acquiring) onChoose(index, Boolean(open.slots[index]));
  }

  function renderCell() {
    cellPanel.hidden = selected === null || !editing();
    if (cellPanel.hidden) return;
    const id = open.slots[selected];
    const heading = element('strong', nameOf(selected) + (cells()[selected].teeth.length ? ' · ' + t('Denti FDI {0}', cells()[selected].teeth.join(', ')) : ''));
    const labelled = (text, field) => {
      const label = element('label', text + ' ');
      label.append(field);
      return label;
    };
    const choice = element('select');
    const archived = id && imageOf(id)?.archivedAt ? [imageOf(id)] : [];
    choice.append(new Option(t('Vuota'), ''), ...[...images.filter(image => !image.archivedAt), ...archived].map(image => new Option(image.name, image.id)));
    choice.value = id ?? '';
    choice.addEventListener('change', () => { if (choice.value) fill(selected, choice.value); else empty(selected); });
    const nodes = [heading, labelled(t('Immagine della casella'), choice)];
    if (id) {
      const target = element('select');
      target.append(new Option(t('Scegli una casella'), ''), ...cells().flatMap((item, index) => index === selected ? [] : [new Option(nameOf(index), index)]));
      target.addEventListener('change', () => { if (target.value) move(selected, Number(target.value)); });
      const zoom = element('input');
      Object.assign(zoom, { type: 'range', min: 20, max: 500, step: 5, value: (open.placements[selected]?.zoom ?? 1) * 100 });
      zoom.addEventListener('input', () => adjust({ zoom: zoom.valueAsNumber / 100 }));
      const mode = element('input');
      Object.assign(mode, { type: 'checkbox', checked: positioning });
      mode.addEventListener('change', () => { positioning = mode.checked; render(); });
      const check = labelled(t('Trascina per regolare la posizione'), mode);
      check.className = 'documents-check';
      nodes.push(labelled(t('Sposta in'), target), labelled(t('Grandezza nella casella'), zoom), check,
        button(t('Centra'), () => { open.placements[selected] = null; touch(); }), button(t('Regola immagine'), () => onImage(imageOf(id))),
        button(t('Togli dalla casella'), () => empty(selected)));
    }
    cellPanel.replaceChildren(...nodes);
  }

  // Aggiorna la posizione senza ridisegnare tutto, così il trascinamento e il cursore restano fluidi.
  function adjust(change) {
    const current = open.placements[selected] ?? { zoom: 1, x: 0, y: 0 };
    const next = { ...current, ...change };
    const limit = value => round(Math.max(-(next.zoom + 1) / 2, Math.min((next.zoom + 1) / 2, value)));
    open.placements[selected] = { zoom: next.zoom, x: limit(next.x), y: limit(next.y) };
    open.dirty = true;
    const picture = board.querySelector(`[data-slot="${selected}"] .documents-mount-picture`);
    if (picture) placeStyle(picture, open.placements[selected]);
  }

  function renderLoose() {
    loose.hidden = !open.unmounted.length && !canEdit;
    loose.querySelector('ul').replaceChildren(...open.unmounted.map((id, index) => {
      const item = element('li');
      const image = imageOf(id);
      item.draggable = editing();
      item.dataset.loose = index;
      item.append(viewedImage(source(id), '', image?.view), element('span', image?.name ?? ''));
      if (editing()) {
        item.append(button(t('Rimetti'), () => {
          const free = selected !== null && !open.slots[selected] ? selected : open.slots.indexOf(null);
          if (free < 0) return feedback(t('Non ci sono caselle libere.'), true);
          fill(free, id);
        }, t('Rimetti {0} in una casella', image?.name ?? '')), button(t('Stacca dal montaggio'), () => {
          open.unmounted.splice(index, 1);
          touch();
        }, t('Stacca {0} dal montaggio', image?.name ?? '')));
      }
      return item;
    }));
  }

  board.addEventListener('click', event => {
    const cell = event.target.closest('[data-slot]');
    if (cell && !positioning) choose(Number(cell.dataset.slot));
    else if (cell && Number(cell.dataset.slot) !== selected) choose(Number(cell.dataset.slot));
  });
  board.addEventListener('keydown', event => {
    const cell = event.target.closest('[data-slot]');
    if (!cell) return;
    const index = Number(cell.dataset.slot);
    const steps = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (event.key === 'Enter' || event.key === ' ') choose(index);
    else if (event.key === 'Delete' && editing()) empty(index);
    else if (positioning && index === selected && Object.hasOwn(steps, event.key)) {
      const { x = 0, y = 0 } = open.placements[index] ?? {};
      adjust({ x: x + steps[event.key][0] * .02, y: y + steps[event.key][1] * .02 });
    } else return;
    event.preventDefault();
  });
  board.addEventListener('pointerdown', event => {
    const cell = event.target.closest('.is-positioning');
    if (!cell || event.button !== 0) return;
    const { x = 0, y = 0 } = open.placements[selected] ?? {};
    pan = { left: event.clientX, top: event.clientY, x, y, width: cell.clientWidth, height: cell.clientHeight };
    board.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  board.addEventListener('pointermove', event => {
    if (pan) adjust({ x: pan.x + (event.clientX - pan.left) / pan.width, y: pan.y + (event.clientY - pan.top) / pan.height });
  });
  for (const type of ['pointerup', 'pointercancel']) board.addEventListener(type, () => { pan = null; });
  board.addEventListener('wheel', event => {
    if (!event.target.closest('.is-positioning')) return;
    event.preventDefault();
    const zoom = Math.max(.2, Math.min(5, (open.placements[selected]?.zoom ?? 1) * Math.exp(-event.deltaY / 1200)));
    adjust({ zoom: round(zoom) });
    const range = cellPanel.querySelector('[type="range"]');
    if (range) range.value = zoom * 100;
  }, { passive: false });

  view.addEventListener('dragstart', event => {
    const from = event.target.closest?.('[data-slot], [data-loose]');
    if (!from) return;
    dragged = from.dataset.slot !== undefined ? { slot: Number(from.dataset.slot) } : { loose: open.unmounted[from.dataset.loose] };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', '');
  });
  view.addEventListener('dragend', () => { dragged = null; });
  view.addEventListener('dragover', event => {
    if (!editing() || (!dragged && !event.dataTransfer.types.includes('Files'))) return;
    if (event.target.closest('[data-slot], .mount-board, .mount-loose')) event.preventDefault();
  });
  view.addEventListener('drop', event => {
    if (!editing()) return;
    const cell = event.target.closest('[data-slot]');
    if (!cell && !event.target.closest('.mount-board, .mount-loose')) return;
    event.preventDefault();
    const { files } = event.dataTransfer;
    const from = dragged;
    dragged = null;
    if (files.length) return void place(files, cell ? Number(cell.dataset.slot) : 0);
    if (!from) return;
    const target = cell && Number(cell.dataset.slot);
    const unmount = !cell && Boolean(event.target.closest('.mount-loose'));
    const current = open;
    // Le caselle si ridisegnano a trascinamento concluso: togliere prima quella di partenza lascerebbe il browser senza «dragend».
    setTimeout(() => {
      if (open !== current) return;
      if (cell && from.slot !== undefined) move(from.slot, target);
      else if (cell) fill(target, from.loose);
      else if (from.slot !== undefined && unmount) empty(from.slot);
    });
  });

  function acquireHere() {
    const { mount } = open;
    onAcquire({ id: mount.id, host: $('[data-acquisition]'), slot: () => selected ?? 0, prepare: async () => open?.mount.id === mount.id && (!open.dirty || await run(() => save())) });
  }

  function editInfo() {
    const { mount } = open;
    const dialog = document.createElement('dialog');
    dialog.setAttribute('aria-labelledby', 'documents-mount-info-title');
    dialog.innerHTML = translateMarkup(`
      <form id="documents-mount-info">
        <h2 id="documents-mount-info-title">Informazioni del montaggio</h2>
        <div class="fields">
          <label>Titolo <input name="title" maxlength="80" required></label>
          <label>Data <input name="date" type="date" required></label>
          <label>Ora <input name="time" type="time"></label>
          <label>Cartella <select name="folder" required></select></label>
          <label>Operatore <select name="providerId"><option value="">Nessuno</option></select></label>
          <label>Nota <textarea name="note" rows="4" maxlength="2000"></textarea></label>
        </div>
        <p class="feedback error" role="status" hidden></p>
        <div class="dialog-actions"><button type="button" data-close>Annulla</button><button type="submit" class="primary">Salva informazioni</button></div>
      </form>`);
    const form = dialog.querySelector('form');
    const fields = form.elements;
    fields.folder.append(...definitionOptions('document-folder', mount.folder));
    const providers = [...state.providers];
    if (mount.providerId && !providers.some(item => item.id === mount.providerId)) providers.push({ id: mount.providerId, name: mount.fields.operatore });
    fields.providerId.append(...providers.map(item => new Option(item.name, item.id)));
    fields.date.max = today();
    for (const name of ['title', 'date', 'time', 'folder', 'note']) fields[name].value = mount[name];
    fields.providerId.value = mount.providerId ?? '';
    dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => dialog.remove());
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const submit = form.querySelector('[type="submit"]');
      submit.disabled = true;
      try {
        await save({ title: fields.title.value, info: { date: fields.date.value, time: fields.time.value, folder: fields.folder.value,
          providerId: fields.providerId.value || null, note: fields.note.value } });
        dialog.close();
        feedback(t('Informazioni salvate.'));
      } catch (error) {
        const message = form.querySelector('[role="status"]');
        message.textContent = error.message;
        message.hidden = false;
        submit.disabled = false;
      }
    });
    section.append(dialog);
    dialog.showModal();
  }

  function editLayout() {
    openMountEditor({
      title: t('Disposizione di {0}', open.mount.title), design: open.mount.design,
      contents: open.slots.map((id, index) => id && { id, placement: open.placements[index] }),
      async onSave({ design, contents, removed }) {
        const slots = contents.map(item => item?.id ?? null);
        const unmounted = [...new Set([...open.unmounted, ...removed.map(item => item.id)])].filter(id => !slots.includes(id));
        await save({ design, slots, placements: contents.map(item => item?.placement ?? null), unmounted });
        feedback(t('Disposizione salvata.'));
      },
    });
  }

  const pictures = () => open.slots.map((id, index) => id && { source: source(id), view: imageOf(id)?.view, placement: open.placements[index] });

  // Montaggio con i disegni salvati, in un'unica immagine.
  async function compose() {
    const { mount } = open;
    const drawn = pictures();
    const { annotations } = await request(endpoint() + '/mounts/' + mount.id + '?include=annotations');
    const canvas = await composeMount(mount.design, drawn, mountTexts(mount));
    const pen = canvas.getContext('2d');
    pen.setTransform(canvas.width / mount.design.width, 0, 0, canvas.height / mount.design.height, 0, 0);
    paintDrawings(pen, annotations, mount.design);
    return { canvas, mount };
  }
  async function printMount() {
    const token = session();
    const { canvas, mount } = await compose();
    if (token !== session()) return false;
    printSheet(mount.design.width > mount.design.height ? 'mount-wide' : 'mount', root => {
      root.append(element('h1', mount.fields.paziente, 'print-title'),
        element('p', [mount.title, showDate(mount.date), mount.fields.operatore].filter(Boolean).join(' · '), 'print-subtitle'), canvas);
      if (mount.note) root.append(element('p', mount.note));
    });
  }
  async function exportMount() {
    const token = session();
    const { canvas, mount } = await compose();
    const file = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (token !== session()) return false;
    if (!file) throw new Error(t('Impossibile creare l’immagine del montaggio.'));
    const link = element('a');
    link.href = URL.createObjectURL(file);
    link.download = mount.title.replace(/[^\p{L}\p{N} _-]+/gu, '_') + '.png';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  }

  // Aprendo una riga dell'elenco la sezione si carica qui, non dal proprio evento.
  let opening = false;
  section.addEventListener('toggle', () => {
    if (section.open && session() && !opening) run(() => call('', undefined));
    opening = false;
  });
  $('#documents-mount-form').addEventListener('submit', async event => {
    event.preventDefault();
    const title = $('#documents-mount-title');
    if (!mayLeave()) return;
    if (await run(() => call('', { method: 'POST', body: { title: title.value, layout: layoutSelect.value } }), t('Montaggio creato.'))) title.value = '';
  });

  return {
    async open(id) {
      if (acquiring || !mayLeave()) return;
      opening = !section.open;
      section.open = true;
      if (await run(() => call('', undefined, id))) view.scrollIntoView({ block: 'start' });
    },
    // Dopo ogni immagine ricevuta restano aperti lo stesso montaggio e la stessa casella.
    async refresh() {
      const kept = selected;
      if (!open || !await run(() => call('', undefined))) return;
      selected = kept;
      render();
    },
    setAcquisition(active) {
      const next = active?.mountId && open?.mount.id === active.mountId ? active : null;
      if (next?.next === acquiring?.next && Boolean(next) === Boolean(acquiring)) return;
      acquiring = next;
      if (!next) selected = null;
      render();
    },
    // Una vista salvata altrove si vede subito nelle caselle.
    refreshImage(id, imageView) {
      const image = imageOf(id);
      if (!image) return;
      image.view = imageView;
      if (open) render();
    },
    reset() {
      busy = false;
      acquiring = null;
      state = { mounts: [], layouts: [], providers: [] };
      images = [];
      start(null);
      feedback();
      $('#documents-mount-list').replaceChildren();
      section.open = false;
    },
  };
}
