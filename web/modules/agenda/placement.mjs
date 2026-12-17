const minutesPerSlot = 5;

export function appointmentEnd(appointment) {
  const { startMinute, pattern } = appointment;
  if (!Number.isSafeInteger(startMinute) || typeof pattern !== 'string' || !/^[X/]+$/.test(pattern)) {
    throw new TypeError('An appointment requires an epoch minute and a non-empty X/ pattern');
  }
  const endMinute = startMinute + pattern.length * minutesPerSlot;
  if (!Number.isSafeInteger(endMinute)) throw new RangeError('Appointment end minute is out of range');
  return endMinute;
}

export function overlaps(start, end, otherStart, otherEnd) {
  return start < otherEnd && otherStart < end;
}

/**
 * Evaluate placement in the chosen operatory. Supply only appointments that
 * reserve a slot, plus all relevant blockouts. Identifiers are strings and
 * times are integer epoch minutes. This function neither saves nor moves a booking.
 */
export function placementConflicts(appointment, { reservations, blockouts, allowOverlap = false }) {
  const end = appointmentEnd(appointment);
  const { id, operatoryId, startMinute, allowedBlockoutTypes = [] } = appointment;
  const conflicts = [];

  for (const blockout of blockouts) {
    if (blockout.operatoryId !== operatoryId) continue;
    if (!overlaps(startMinute, end, blockout.startMinute, blockout.endMinute)) continue;
    // Tipo di blocco: non prenotabile, oppure con tipi di appuntamento ammessi che non comprendono quello della visita.
    const typeExcluded = blockout.allowedTypes?.length > 0 && !blockout.allowedTypes.includes(appointment.typeId);
    if (blockout.noSchedule || typeExcluded || (allowedBlockoutTypes.length > 0 && !allowedBlockoutTypes.includes(blockout.type))) {
      conflicts.push({ kind: 'blockout', id: blockout.id, ...(!blockout.noSchedule && typeExcluded && { reason: 'type' }) });
    }
  }

  if (allowOverlap) return conflicts;
  for (const reservation of reservations) {
    if (reservation.operatoryId !== operatoryId) continue;
    if (id != null && id === reservation.id) continue;
    if (overlaps(startMinute, end, reservation.startMinute, appointmentEnd(reservation))) {
      conflicts.push({ kind: 'appointment', id: reservation.id });
    }
  }
  return conflicts;
}
