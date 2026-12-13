'use strict';
const { t, languages, getLanguage } = require('../../i18n');
const { openWindows, freeWindows, formatFreeTimes, workWeekly } = require('./availability');
const { isZone, pcZone } = require('./zone');
const { calendarError } = require('./google');
const DAY = 86400000;
const MAX_SPAN = 31 * DAY;
const HOURS = new Set(['booking', 'working', 'any']);
// timeZone is only the zone shown: working hours are the PC's, booking hours the booking page's own zone.
async function free(calendars, settings, booking, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}; const { start, end } = o;
  const length = Number(o.length);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > MAX_SPAN || !Number.isInteger(length) || length < 5 || length > 480) {
    throw calendarError('invalid', t('errors.calendar.invalidFree'));
  }
  if (o.timeZone !== undefined && !isZone(o.timeZone)) throw calendarError('invalid', t('errors.calendar.invalidZone'));
  const timeZone = o.timeZone || pcZone(); const hours = HOURS.has(o.hours) && (o.hours !== 'booking' || booking) ? o.hours : 'working';
  const language = o.locale === 'en' || o.locale === 'nl' ? o.locale : getLanguage();
  const locale = (languages.find((l) => l.code === language) || languages[0]).locale;
  let open; let busyZone = pcZone();
  try {
    if (hours === 'booking') {
      open = openWindows({ weekly: booking.weekly, overrides: booking.overrides || {}, timeZone: booking.timeZone, from: start, to: end });
      busyZone = booking.timeZone;
    } else if (hours === 'working') open = openWindows({ weekly: workWeekly(settings && settings.calendar), timeZone: busyZone, from: start, to: end });
    else open = [[start, end]];
  } catch (err) {
    // Booking hours that don't make a schedule; the booking service checks them when they are saved.
    if (err instanceof RangeError) throw calendarError('invalid', t('errors.calendar.invalidFree'));
    throw err;
  }
  const busy = await calendars.busyTimes({ start, end, calendars: null, timeZone: busyZone });
  const windows = freeWindows({ open, busy: busy.intervals, minLength: length * 60000 }); const missed = new Set(busy.failed.map((f) => f.accountId));
  const checked = calendars.list().filter((acc) => !missed.has(acc.id))
    .flatMap((acc) => acc.calendars.filter((c) => c.availability).map((c) => ({ accountId: acc.id, calendarId: c.id, name: c.name, email: acc.email })));
  const hour12 = typeof o.hour12 === 'boolean' ? o.hour12 : undefined;
  return { windows, allDay: busy.allDay, failed: busy.failed, timeZone, checked, lines: formatFreeTimes(windows, { locale, timeZone, hour12 }) };
}
module.exports = { free };
