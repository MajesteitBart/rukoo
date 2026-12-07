'use strict';

function monday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

const at = (base, days, h, m = 0) => {
  const d = new Date(base);
  d.setDate(d.getDate() + days);
  d.setHours(h, m, 0, 0);
  return d;
};

const iso = (d) => d.toISOString();
const day = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function fakeCalendar({ events = [], more = [] } = {}) {
  const calendars = [
    {
      id: 'me@example.com',
      summary: 'me@example.com',
      primary: true,
      accessRole: 'owner',
      timeZone: 'Europe/Amsterdam',
      selected: true,
      backgroundColor: '#9FE1E7',
      conferenceProperties: { allowedConferenceSolutionTypes: ['hangoutsMeet'] },
      defaultReminders: [{ method: 'popup', minutes: 10 }, { method: 'email', minutes: 1440 }]
    },
    { id: 'nl#holiday@group.v.calendar.google.com', summary: 'Holidays', accessRole: 'reader', selected: false, backgroundColor: '#16a765' },
    { id: 'busy@example.com', summary: 'Free/busy only', accessRole: 'freeBusyReader' },
    { id: 'team@example.com', summary: 'Team', accessRole: 'writerWithoutPrivateAccess', backgroundColor: '#FA573C', conferenceProperties: { allowedConferenceSolutionTypes: ['eventHangout'] } },
    ...more
  ];
  const store = events.map(event => ({ calendarId: 'me@example.com', etag: '"1"', ...event }));
  const requests = [];
  let version = 1;
  async function fetchImpl(url, options = {}) {
    const u = new URL(url);
    const method = options.method || 'GET';
    const pathname = decodeURIComponent(u.pathname.slice('/calendar/v3'.length));
    const query = Object.fromEntries(u.searchParams);
    const body = options.body ? JSON.parse(options.body) : null;
    const ifMatch = options.headers['if-match'];
    requests.push({ method, path: pathname, query, body, ifMatch });
    const json = (status, data) => ({ ok: status < 300, status, json: async () => structuredClone(data) });
    if (pathname.startsWith('/users/')) return json(200, { items: calendars });
    const [, , calendarId, , id] = pathname.split('/');
    const rows = store.filter(event => event.calendarId === calendarId);
    if (!id && method === 'GET') {
      const ms = time => time.date ? new Date(time.date + 'T00:00:00').getTime() : Date.parse(time.dateTime);
      return json(200, { items: rows.filter(event => event.status !== 'cancelled' &&
        (!query.timeMin || ms(event.end) > Date.parse(query.timeMin)) &&
        (!query.timeMax || ms(event.start) < Date.parse(query.timeMax))) });
    }
    const event = rows.find(row => row.id === id);
    if (!event) return json(404, { error: { code: 404, message: 'Not Found' } });
    if (ifMatch && event.etag !== ifMatch) return json(412, { error: { code: 412, message: 'Precondition Failed' } });
    if (method === 'DELETE') event.status = 'cancelled';
    else if (method === 'PATCH') Object.assign(event, body, { etag: '"' + ++version + '"' });
    return json(method === 'DELETE' ? 204 : 200, event);
  }
  return { calendars, store, requests, fetchImpl };
}

module.exports = { fakeCalendar, monday, at, day, iso };
