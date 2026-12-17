import { weekdayIndex } from '../studio/store.mjs';
import { appointmentEnd, overlaps, placementConflicts } from './placement.mjs';
import { localDate, zonedMinute } from './public/studio-zone.mjs';

export function attachConflicts({ list, studio, availability }) {
  return {
    list({ start, end }) {
      const { timeZone, openingHours } = studio.settings.get();
      const chairs = new Set(studio.operatories.ids());
      const bookings = list(start, end).filter(booking => booking.status === 'scheduled');
      const lastFinish = bookings.reduce((latest, booking) => Math.max(latest, appointmentEnd(booking)), end);
      const following = lastFinish > end
        ? list(end, lastFinish).filter(booking => booking.status === 'scheduled' && booking.startMinute >= end) : [];
      const overlapsById = new Set();
      const lastByChair = new Map();
      // L'elenco è ordinato per inizio. Basta confrontare la visita precedente che termina più tardi.
      for (const booking of [...bookings, ...following]) {
        const { id, operatoryId, startMinute } = booking;
        const finish = appointmentEnd(booking);
        const last = lastByChair.get(operatoryId);
        if (last && overlaps(startMinute, finish, last.startMinute, last.finish)) {
          overlapsById.add(id);
          overlapsById.add(last.id);
        }
        if (!last || finish > last.finish) lastByChair.set(operatoryId, { id, startMinute, finish });
      }

      const conflicts = [];
      for (const booking of bookings) {
        const { id, patientName, operatoryId, providerId, startMinute } = booking;
        if (startMinute < start) continue;
        const finish = appointmentEnd(booking);
        const date = localDate(startMinute, timeZone);
        const open = openingHours[weekdayIndex(date)];
        const { blocked, outsideShift } = availability.bookingAvailability(booking, timeZone);
        const reasons = [];
        if (overlapsById.has(id)) reasons.push('overlap');
        if (!chairs.has(operatoryId)) reasons.push('inactive-chair');
        if (outsideShift) reasons.push('outside-shift');
        if (blocked || placementConflicts(booking, { reservations: [], blockouts: availability.chairBlocks(booking) }).length) {
          reasons.push('blocked');
        }
        if (!open || startMinute < zonedMinute(date, open.start, timeZone) || finish > zonedMinute(date, open.end, timeZone)) {
          reasons.push('closed');
        }
        if (reasons.length) {
          conflicts.push({ id, patientName, operatoryId, providerId: providerId ?? null, startMinute, duration: finish - startMinute, reasons });
        }
      }
      return conflicts;
    },
  };
}
