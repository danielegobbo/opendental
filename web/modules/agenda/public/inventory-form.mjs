import { locale, t } from './i18n.mjs';
import { formatCents, parseEuro } from './insurance-worklist.mjs';
import { element } from './list-tools.mjs';

export { formatCents, formatDate } from './insurance-worklist.mjs';
const decimals = new Intl.NumberFormat(locale, { maximumFractionDigits: 2, useGrouping: false });
export const formatLevel = value => decimals.format(value);
export const euroText = cents => cents ? (cents / 100).toFixed(2).replace('.', ',') : '';
export const priceText = cents => cents ? formatCents(cents) : '';

/** Numero anche con la virgola; il campo vuoto vale zero. */
export function parseLevel(value, label) {
  const text = value.trim().replace(',', '.');
  if (!/^(?:\d{1,7}(?:\.\d{1,2})?)?$/.test(text)) throw new Error(t('{0}: scrivi un numero, per esempio 2,5.', label));
  return Number(text);
}
export function parseCents(value, label) {
  const cents = value.trim() ? parseEuro(value) : 0;
  if (cents === null) throw new Error(t('{0}: scrivi un importo, per esempio 12,50.', label));
  return cents;
}
export function parseWhole(value, label) {
  if (!/^\d{0,6}$/.test(value.trim())) throw new Error(t('{0}: scrivi un numero intero.', label));
  return Number(value.trim());
}
const readers = { level: parseLevel, euro: parseCents, whole: parseWhole };
const writers = { level: value => value ? formatLevel(value) : '', euro: euroText, whole: value => value ? String(value) : '' };

function control({ name, type = 'text', required, maximum, options, readOnly }, value) {
  const node = element(type === 'textarea' ? 'textarea' : type === 'select' ? 'select' : 'input');
  node.name = name;
  if (options) node.append(...options.map(([key, label]) => new Option(label, key)));
  if (type === 'checkbox') Object.assign(node, { type, checked: Boolean(value) });
  else if (type === 'textarea') node.rows = 3;
  else if (!options) {
    node.type = ['date', 'email'].includes(type) ? type : 'text';
    if (readers[type]) node.inputMode = type === 'whole' ? 'numeric' : 'decimal';
  }
  if (type !== 'checkbox') node.value = writers[type] ? writers[type](value) : value ?? '';
  if (maximum) node.maxLength = maximum;
  node.required = Boolean(required);
  if (readOnly) node.readOnly = true;
  return node;
}

/**
 * Finestra con una scheda. `fields` descrive i campi; `onSave(valori)` e `onDelete()` restituiscono una promessa e la
 * finestra si chiude solo se riescono. Senza `onSave` la scheda è in sola lettura.
 */
export function openForm(container, { title, fields, values = {}, onSave, onDelete, deleteText, setup }) {
  const dialog = element('dialog', undefined, 'ledger-editor billing-tools inventory-editor');
  const heading = element('h2', title);
  heading.id = 'inventory-editor-title';
  dialog.setAttribute('aria-labelledby', heading.id);
  const form = element('form');
  const grid = element('div', undefined, 'account-form-grid');
  const feedback = element('p', undefined, 'feedback error');
  feedback.setAttribute('role', 'alert');
  for (const field of fields) {
    const input = control(field, values[field.name]);
    input.disabled = !onSave;
    const label = element('label', undefined, [field.wide && 'billing-wide', field.type === 'checkbox' && 'billing-check'].filter(Boolean).join(' '));
    if (field.type === 'checkbox') label.append(input, ' ' + field.label);
    else label.append(field.label + ' ', input);
    grid.append(label);
  }
  const actions = element('div', undefined, 'account-operation-actions');
  const add = (label, type, className) => {
    const node = element('button', label, className);
    node.type = type;
    actions.append(node);
    return node;
  };
  if (onSave) add(t('Salva'), 'submit', 'primary');
  const attempt = async operation => {
    feedback.textContent = '';
    for (const node of actions.children) node.disabled = true;
    try {
      await operation();
      dialog.close();
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      for (const node of actions.children) node.disabled = false;
    }
  };
  if (onDelete) add(t('Elimina'), 'button').addEventListener('click', () => window.confirm(deleteText) && attempt(onDelete));
  add(t(onSave ? 'Annulla' : 'Chiudi'), 'button').addEventListener('click', () => dialog.close());
  form.append(grid, feedback, actions);
  form.addEventListener('submit', event => {
    event.preventDefault();
    attempt(() => onSave(Object.fromEntries(fields.map(({ name, type, label }) => {
      const input = form.elements[name];
      return [name, type === 'checkbox' ? input.checked : readers[type] ? readers[type](input.value, label) : input.value];
    }))));
  });
  dialog.append(heading, form);
  dialog.addEventListener('close', () => dialog.remove());
  container.append(dialog);
  setup?.(form.elements, grid);
  dialog.showModal();
  return dialog;
}
