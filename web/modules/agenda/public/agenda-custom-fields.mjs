import { t } from './i18n.mjs';

// Campi aggiuntivi dell'appuntamento: valori leggibili condivisi da griglia, stampa e dialogo.
export function formatCustomFieldValue(field, value) {
  if (value === null || value === undefined || value === '') return '';
  if (field?.type === 'boolean' || typeof value === 'boolean') return value ? t('Sì') : t('No');
  return String(value);
}

export function customFieldEntries(appointment, fields = []) {
  const values = appointment?.customFields ?? {};
  return [...fields]
    .sort((left, right) => (left.position ?? 0) - (right.position ?? 0))
    .filter(field => Object.hasOwn(values, field.id) && formatCustomFieldValue(field, values[field.id]) !== '')
    .map(field => ({
      id: field.id, name: field.name, value: values[field.id], text: formatCustomFieldValue(field, values[field.id]),
    }));
}
