// Editor della disposizione di un montaggio: caselle e testi con posizione, misura, ordine, denti e rotazione.
import { t, translateMarkup } from './i18n.mjs';
import { darkColors, generateDesign, generatorKinds, isText, textFields } from './mount-layouts.mjs';

const clamp = (value, low, high) => Math.max(low, Math.min(high, Math.round(value)));

/** Nome leggibile di una casella: etichetta, oppure denti, oppure numero. */
export const cellName = (item, number) => item.label ? t(item.label) : item.teeth?.length ? item.teeth.join(', ') : String(number);

/**
 * Apre l'editor in una finestra. contents ha per ogni casella immagine ciò che contiene e la segue se la casella cambia posto.
 * onSave riceve { design, contents, removed, head }; se rifiuta, la finestra resta aperta con il messaggio.
 */
export function openMountEditor({ title, design, contents = [], head = null, onSave }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'documents-preview mount-editor';
  dialog.setAttribute('aria-labelledby', 'mount-editor-title');
  dialog.innerHTML = translateMarkup(`
    <h2 id="mount-editor-title"></h2>
    <form class="documents-controls" data-form="head"></form>
    <form class="documents-controls" data-form="board">
      <label>Larghezza (pixel) <input name="width" type="number" min="100" max="12000" required></label>
      <label>Altezza (pixel) <input name="height" type="number" min="100" max="12000" required></label>
      <label>Colore di fondo <input name="background" type="color"></label>
      <label>Colore di testi e disegni <input name="color" type="color"></label>
      <label class="documents-check"><input name="filled" type="checkbox"> Sfondo dei testi</label>
      <label>Colore dello sfondo <input name="textBackground" type="color"></label>
    </form>
    <details>
      <summary>Genera uno schema</summary>
      <form class="documents-controls" data-form="generate">
        <label>Tipo <select name="kind"></select></label>
        <label>Larghezza di una casella <input name="width" type="number" min="20" max="6000" value="640" required></label>
        <label>Altezza di una casella <input name="height" type="number" min="20" max="6000" value="480" required></label>
        <label data-grid hidden>Colonne <input name="columns" type="number" min="1" max="20" value="3" required></label>
        <label data-grid hidden>Righe <input name="rows" type="number" min="1" max="20" value="2" required></label>
        <button type="submit">Genera caselle</button>
      </form>
    </details>
    <p class="muted">Trascina una casella per spostarla e l’angolo in basso a destra per cambiarne la misura. Da tastiera usa le frecce; con Maiusc cambi la misura.</p>
    <div class="documents-actions">
      <button type="button" data-add="cell">Aggiungi casella</button>
      <button type="button" data-add="text">Aggiungi testo</button>
    </div>
    <div class="mount-board mount-board-editor"></div>
    <form class="documents-controls" data-form="item" hidden>
      <strong data-item-name></strong>
      <label>Da sinistra <input name="x" type="number" min="0" required></label>
      <label>Dall’alto <input name="y" type="number" min="0" required></label>
      <label>Larghezza <input name="width" type="number" min="5" required></label>
      <label>Altezza <input name="height" type="number" min="5" required></label>
      <label data-cell>Etichetta <input name="label" maxlength="40"></label>
      <label data-cell>Denti FDI <input name="teeth" maxlength="120"></label>
      <label data-cell>Rotazione all’acquisizione <select name="rotate"><option>0</option><option>90</option><option>180</option><option>270</option></select></label>
      <label data-text>Testo <textarea name="text" rows="4" maxlength="500"></textarea></label>
      <label data-text>Grandezza (pixel) <input name="size" type="number" min="8" max="400" required></label>
      <button type="button" data-order="-1" data-cell>Prima nell’ordine</button>
      <button type="button" data-order="1" data-cell>Dopo nell’ordine</button>
      <button type="button" data-delete>Elimina casella</button>
      <p class="muted" data-text data-tokens></p>
    </form>
    <p class="feedback" role="status" hidden></p>
    <div class="dialog-actions"><button type="button" data-close>Annulla</button><button type="button" class="primary" data-save>Salva disposizione</button></div>`);
  document.body.append(dialog);
  const $ = selector => dialog.querySelector(selector);
  const [headForm, boardForm, generateForm, itemForm] = ['head', 'board', 'generate', 'item'].map(name => $(`[data-form="${name}"]`));
  const board = $('.mount-board');
  const status = $('[role="status"]');
  const saveButton = $('[data-save]');
  $('h2').textContent = title;
  $('[data-tokens]').textContent = t('Segnaposto: {0}', textFields.map(name => '{' + name + '}').join(' '));
  generateForm.elements.kind.append(...Object.entries(generatorKinds).map(([id, name]) => new Option(t(name), id)));
  headForm.hidden = !head;
  if (head) headForm.append(...head);

  let state = structuredClone(design);
  let position = 0;
  for (const item of state.items) if (!isText(item)) item.content = contents[position++] ?? null;
  const removed = [];
  let selected = null;
  let drag = null;
  let changed = false;

  const feedback = message => {
    status.textContent = message;
    status.hidden = !message;
    status.classList.toggle('error', Boolean(message));
  };
  const numberOf = item => state.items.filter(other => !isText(other)).indexOf(item) + 1;
  const share = (value, whole) => value / whole * 100 + '%';

  function draw() {
    Object.assign(board.style, { aspectRatio: `${state.width} / ${state.height}`, background: state.background, color: state.color });
    board.replaceChildren(...state.items.map(item => {
      const cell = document.createElement('div');
      cell.className = 'mount-cell' + (isText(item) ? ' is-text' : '') + (item === selected ? ' is-selected' : '');
      cell.tabIndex = 0;
      cell.setAttribute('role', 'button');
      cell.setAttribute('aria-pressed', String(item === selected));
      const name = isText(item) ? t('Testo') : t('Casella {0}', numberOf(item));
      cell.setAttribute('aria-label', name);
      Object.assign(cell.style, { left: share(item.x, state.width), top: share(item.y, state.height), width: share(item.width, state.width), height: share(item.height, state.height) });
      const label = document.createElement('span');
      label.textContent = isText(item) ? item.text : numberOf(item) + (item.label || item.teeth.length ? ' · ' + cellName(item, numberOf(item)) : '');
      cell.append(label);
      if (item === selected) {
        const corner = document.createElement('i');
        corner.className = 'mount-corner';
        cell.append(corner);
      }
      cell.dataset.index = state.items.indexOf(item);
      return cell;
    }));
  }

  function fillBoard() {
    const fields = boardForm.elements;
    for (const name of ['width', 'height', 'background', 'color']) fields[name].value = state[name];
    fields.filled.checked = Boolean(state.textBackground);
    fields.textBackground.value = state.textBackground ?? darkColors.background;
    fields.textBackground.disabled = !state.textBackground;
  }

  function fillItem() {
    itemForm.hidden = !selected;
    if (!selected) return;
    const text = isText(selected);
    for (const node of itemForm.querySelectorAll('[data-cell]')) node.hidden = text;
    for (const node of itemForm.querySelectorAll('[data-text]')) node.hidden = !text;
    const fields = itemForm.elements;
    for (const name of ['x', 'y', 'width', 'height']) fields[name].value = selected[name];
    fields.label.value = selected.label ?? '';
    fields.teeth.value = (selected.teeth ?? []).join(', ');
    fields.rotate.value = selected.rotate ?? 0;
    fields.text.value = selected.text ?? '';
    fields.size.value = selected.size ?? 24;
    $('[data-item-name]').textContent = text ? t('Testo') : t('Casella {0}', numberOf(selected));
  }

  function choose(item) {
    selected = item;
    fillItem();
    draw();
  }

  // Sposta o ridimensiona restando dentro il montaggio.
  function shape(item, { x = item.x, y = item.y, width = item.width, height = item.height }) {
    item.width = clamp(width, 5, state.width);
    item.height = clamp(height, 5, state.height);
    item.x = clamp(x, 0, state.width - item.width);
    item.y = clamp(y, 0, state.height - item.height);
    changed = true;
  }

  board.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    const cell = event.target.closest('[data-index]');
    if (!cell) return choose(null);
    const item = state.items[cell.dataset.index];
    drag = { x: event.clientX, y: event.clientY, resize: Boolean(event.target.closest('.mount-corner')), from: { ...item } };
    board.setPointerCapture(event.pointerId);
    if (item !== selected) choose(item);
    event.preventDefault();
    board.querySelector(`[data-index="${cell.dataset.index}"]`)?.focus({ preventScroll: true });
  });
  board.addEventListener('pointermove', event => {
    if (!drag || !selected) return;
    const ratio = state.width / board.clientWidth;
    const [dx, dy] = [(event.clientX - drag.x) * ratio, (event.clientY - drag.y) * ratio];
    if (Math.abs(dx) + Math.abs(dy) < 1) return;
    const { from } = drag;
    if (drag.resize) shape(selected, { width: Math.min(from.width + dx, state.width - from.x), height: Math.min(from.height + dy, state.height - from.y) });
    else shape(selected, { x: from.x + dx, y: from.y + dy });
    fillItem();
    draw();
  });
  for (const type of ['pointerup', 'pointercancel']) board.addEventListener(type, () => { drag = null; });
  board.addEventListener('keydown', event => {
    const cell = event.target.closest('[data-index]');
    if (!cell) return;
    const item = state.items[cell.dataset.index];
    const steps = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (event.key === 'Enter' || event.key === ' ') choose(item);
    else if (Object.hasOwn(steps, event.key)) {
      const amount = Math.max(1, Math.round(state.width / 200));
      const [dx, dy] = steps[event.key].map(value => value * amount);
      if (event.shiftKey) shape(item, { width: item.width + dx, height: item.height + dy });
      else shape(item, { x: item.x + dx, y: item.y + dy });
      choose(item);
    } else return;
    event.preventDefault();
    board.querySelector(`[data-index="${cell.dataset.index}"]`).focus();
  });

  boardForm.addEventListener('submit', event => event.preventDefault());
  boardForm.addEventListener('change', () => {
    if (!boardForm.reportValidity()) return;
    const fields = boardForm.elements;
    Object.assign(state, { width: fields.width.valueAsNumber, height: fields.height.valueAsNumber, background: fields.background.value, color: fields.color.value,
      textBackground: fields.filled.checked ? fields.textBackground.value : null });
    // Le caselle rimaste fuori rientrano nel montaggio più piccolo.
    for (const item of state.items) shape(item, {});
    changed = true;
    fillBoard();
    fillItem();
    draw();
  });

  const showGrid = () => { for (const node of generateForm.querySelectorAll('[data-grid]')) node.hidden = generateForm.elements.kind.value !== 'grid'; };
  generateForm.elements.kind.addEventListener('change', showGrid);
  generateForm.addEventListener('submit', event => {
    event.preventDefault();
    if (state.items.length && !window.confirm(t('Sostituire tutte le caselle con quelle generate?'))) return;
    const { kind, width, height, columns, rows } = generateForm.elements;
    const kept = state.items.map(item => item.content).filter(Boolean);
    state = generateDesign(kind.value, { width: width.valueAsNumber, height: height.valueAsNumber, columns: columns.valueAsNumber, rows: rows.valueAsNumber });
    for (const item of state.items) if (!isText(item)) item.content = kept.shift() ?? null;
    removed.push(...kept);
    changed = true;
    feedback('');
    fillBoard();
    choose(null);
  });

  itemForm.addEventListener('submit', event => event.preventDefault());
  itemForm.addEventListener('input', () => {
    if (!selected) return;
    const fields = itemForm.elements;
    const numbers = Object.fromEntries(['x', 'y', 'width', 'height'].map(name => [name, fields[name].valueAsNumber]).filter(([, value]) => Number.isFinite(value)));
    shape(selected, numbers);
    if (isText(selected)) Object.assign(selected, { text: fields.text.value, size: Math.round(fields.size.valueAsNumber) || selected.size });
    else Object.assign(selected, { label: fields.label.value, rotate: Number(fields.rotate.value), teeth: fields.teeth.value.split(/[\s,]+/).filter(Boolean) });
    draw();
  });
  // Il campo riprende il valore effettivo se era fuori dal montaggio.
  itemForm.addEventListener('change', fillItem);
  itemForm.addEventListener('click', event => {
    const { order } = event.target.dataset;
    if (order) {
      const from = state.items.indexOf(selected);
      let to = from + Number(order);
      while (state.items[to] && isText(state.items[to])) to += Number(order);
      if (!state.items[to]) return;
      state.items.splice(from, 1);
      state.items.splice(to, 0, selected);
      changed = true;
      choose(selected);
    } else if (event.target.matches('[data-delete]')) {
      state.items.splice(state.items.indexOf(selected), 1);
      if (selected.content) removed.push(selected.content);
      changed = true;
      choose(null);
      $('[data-add="cell"]').focus();
    }
  });
  dialog.addEventListener('click', event => {
    const kind = event.target.dataset.add;
    if (!kind) return;
    if (state.items.length >= 60) return feedback(t('Un montaggio può avere al massimo 60 caselle.'));
    const last = state.items.findLast(item => !isText(item));
    const [width, height] = [Math.min(last?.width ?? 640, state.width), Math.min(last?.height ?? 480, state.height)];
    // Accanto all'ultima casella se c'è posto, altrimenti nell'angolo.
    const beside = last && last.x + last.width + width <= state.width ? { x: last.x + last.width, y: last.y } : { x: 0, y: 0 };
    const item = { ...beside, width, height, ...(kind === 'text' ? { text: '{paziente}', size: 24 } : { label: '', teeth: [], rotate: 0, content: null }) };
    state.items.push(item);
    changed = true;
    choose(item);
  });

  const leave = () => !changed || window.confirm(t('Scartare le modifiche alla disposizione?'));
  $('[data-close]').addEventListener('click', () => { if (leave()) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (event.target === dialog && !leave()) event.preventDefault(); });
  dialog.addEventListener('close', () => dialog.remove());
  saveButton.addEventListener('click', async () => {
    if (!headForm.reportValidity() || !boardForm.reportValidity()) return;
    saveButton.disabled = true;
    feedback('');
    try {
      const cells = state.items.filter(item => !isText(item));
      await onSave({ design: { ...state, items: state.items.map(({ content, ...item }) => item) }, contents: cells.map(item => item.content ?? null), removed });
      dialog.close();
    } catch (error) {
      feedback(error.message);
    } finally {
      saveButton.disabled = false;
    }
  });
  showGrid();
  fillBoard();
  choose(null);
  dialog.showModal();
}
