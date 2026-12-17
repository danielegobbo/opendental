import { locale, t } from './i18n.mjs';
import { localDate, studioTimeZone, today as studioToday } from './studio-zone.mjs';
import { laboratoryStatusLabel } from './clinical-laboratory.mjs';

const dueDateFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });

// Sigla e testi del caso di laboratorio collegato alla visita, condivisi da griglia, settimana e stampa.
export function labIsLate(lab, appointment, today = studioToday()) {
  if (!lab) return false;
  const visitDate = localDate(appointment.startMinute, studioTimeZone());
  if (lab.dueDate && lab.dueDate > visitDate) return true;
  return visitDate <= today && !['received', 'completed'].includes(lab.status);
}

export function labBadgeText(lab, appointment, today) {
  if (!lab) return '';
  return labIsLate(lab, appointment, today) ? t('LAB in ritardo') : t('LAB');
}

export function labDueLabel(lab) {
  return lab?.dueDate ? dueDateFormat.format(new Date(lab.dueDate + 'T12:00:00Z')) : t('non indicata');
}

export function labPopoverText(lab) {
  if (!lab) return '';
  return [
    t('Laboratorio: {0}', lab.lab),
    t('Lavorazione: {0}', lab.work),
    t('Stato: {0}', laboratoryStatusLabel(lab.status)),
    t('Consegna prevista: {0}', labDueLabel(lab)),
  ].join(' · ');
}
