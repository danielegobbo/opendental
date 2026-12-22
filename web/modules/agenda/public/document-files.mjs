// Formati e limiti dei file accettati, uguali a quelli del server.
import { t } from './i18n.mjs';

const mebibyte = 1024 * 1024;
export const batchLimits = { files: 10, bytes: 40 * mebibyte };
const maxBytes = 20 * mebibyte;
const office = 'application/vnd.openxmlformats-officedocument.';
export const fileTypes = new Map([
  ['application/pdf', { category: 'document', label: 'Documento PDF', extensions: ['pdf'] }],
  ['image/png', { category: 'image', label: t('Immagine PNG'), extensions: ['png'] }],
  ['image/jpeg', { category: 'image', label: t('Immagine JPEG'), extensions: ['jpg', 'jpeg'] }],
  ['image/webp', { category: 'image', label: t('Immagine WebP'), extensions: ['webp'] }],
  ['image/tiff', { category: 'image', label: t('Immagine TIFF'), extensions: ['tif', 'tiff'] }],
  ['application/dicom', { category: 'image', label: 'DICOM', extensions: ['dcm', 'dicom'] }],
  [office + 'wordprocessingml.document', { category: 'document', label: t('Documento Word'), extensions: ['docx'] }],
  [office + 'spreadsheetml.sheet', { category: 'document', label: t('Foglio Excel'), extensions: ['xlsx'] }],
  ['application/msword', { category: 'document', label: t('Documento Word'), extensions: ['doc'] }],
  ['application/vnd.ms-excel', { category: 'document', label: t('Foglio Excel'), extensions: ['xls'] }],
]);
const accepted = types => types.flatMap(([mimeType, { extensions }]) => [...extensions.map(item => '.' + item), mimeType]).join(',');
export const acceptAll = accepted([...fileTypes]);
export const acceptImages = accepted([...fileTypes].filter(([, { category }]) => category === 'image'));

/** Nome, categoria e formato di un file scelto; il tipo dichiarato dal sistema, se c'è, deve concordare con l'estensione. */
export function detailsFor(file) {
  const name = file.name.trim();
  const suffix = name.lastIndexOf('.') > 0 ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  const [mimeType, type] = [...fileTypes].find(([, { extensions }]) => extensions.includes(suffix)) ?? [];
  if (!type || (file.type && file.type !== 'application/octet-stream' && file.type !== mimeType)) {
    throw new Error(t('Scegli un PDF, un’immagine PNG, JPEG, WebP, TIFF o DICOM oppure un file Word o Excel, con l’estensione corretta.'));
  }
  if (file.size < 1 || file.size > maxBytes) throw new Error(t('Scegli un file non vuoto di massimo 20 MiB.'));
  return { name: file.name, category: type.category, mimeType };
}

export function readBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(reader.result.slice(reader.result.indexOf(',') + 1)), { once: true });
    reader.addEventListener('error', () => reject(new Error(t('Impossibile leggere il file selezionato.'))), { once: true });
    reader.readAsDataURL(file);
  });
}

export const readFile = async file => ({ ...detailsFor(file), contentBase64: await readBase64(file) });
