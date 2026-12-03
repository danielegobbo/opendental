const permissions = Object.freeze({
  edit: ['AppointmentEdit', 'AppointmentCompleteEdit'],
  move: ['AppointmentMove', 'AppointmentCompleteEdit'],
  break: ['AppointmentEdit', 'AppointmentCompleteEdit'],
  delete: ['AppointmentDelete', 'AppointmentCompleteDelete'],
});

/** Return the desktop permission for the operation covered by the pilot. */
export function appointmentPermission(action, { completed = false } = {}) {
  if (action === 'create') return 'AppointmentCreate';
  if (!Object.hasOwn(permissions, action)) throw new RangeError('Unknown appointment operation');
  return permissions[action][completed ? 1 : 0];
}
