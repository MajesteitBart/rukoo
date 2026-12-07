'use strict';

const http = require('http');

const PRINCIPAL = '/dav/principals/me/';
const HOME = '/dav/calendars/me/';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function caldavServer({ user = 'me@example.com', password = 'secret', objects = {}, etagOnPut = true, more = {}, fail = null, lose = null } = {}) {
  const calendars = {
    home: { name: 'Home', comps: ['VEVENT'], write: true, color: '#2952A3FF', timeZone: 'Europe/Amsterdam' },
    shared: { name: 'Shared with me', comps: ['VEVENT'], write: false, color: '#E6C800' },
    tasks: { name: 'Tasks', comps: ['VTODO'], write: true },
    ...more
  };
  const store = new Map();
  let version = 0;
  const nextEtag = () => `"v${++version}"`;
  for (const [name, data] of Object.entries(objects)) store.set(HOME + name, { data, etag: nextEtag() });
  const requests = [];

  const multistatus = (responses) => `<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">${responses.join('')}</d:multistatus>`;
  const response = (href, props, missing = '') =>
    `<d:response><d:href>${esc(href)}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>${
      missing ? `<d:propstat><d:prop>${missing}</d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat>` : ''
    }</d:response>`;
  const zoneData = (tzid) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTIMEZONE\r\nTZID:${tzid}\r\nEND:VTIMEZONE\r\nEND:VCALENDAR\r\n`;

  function handle(req, res, body) {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    requests.push({ method: req.method, path, depth: req.headers.depth, ifMatch: req.headers['if-match'] || null, ifNoneMatch: req.headers['if-none-match'] || null, destination: req.headers.destination || null, overwrite: req.headers.overwrite || null, body });
    const lost = lose ? lose({ method: req.method, path, body }) : null;
    const send = (status, text = '', headers = {}) => {
      if (lost === true) return res.socket.destroy();
      if (lost) {
        res.writeHead(lost, { 'content-type': 'text/plain; charset=utf-8' });
        return res.end('');
      }
      res.writeHead(status, { 'content-type': 'application/xml; charset=utf-8', ...headers });
      res.end(text);
    };
    if (fail) {
      const answer = fail({ method: req.method, path, body });
      if (answer) return send(answer.status, answer.body || '');
    }
    if (path === '/.well-known/caldav') return send(301, '', { location: '/dav/' });
    const expected = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
    if (req.headers.authorization !== expected) return send(401, '', { 'www-authenticate': 'Basic realm="test"' });

    if (req.method === 'OPTIONS') return send(200, '', { dav: '1, 2, 3, calendar-access' });
    if (req.method === 'PROPFIND') {
      if (path === '/dav/') return send(207, multistatus([response('/dav/', `<d:current-user-principal><d:href>${PRINCIPAL}</d:href></d:current-user-principal>`, '<cal:calendar-home-set/>')]));
      if (path === PRINCIPAL) {
        return send(207, multistatus([response(PRINCIPAL, `<d:current-user-principal><d:href>${PRINCIPAL}</d:href></d:current-user-principal><cal:calendar-home-set><d:href>${HOME}</d:href></cal:calendar-home-set>`)]));
      }
      if (path === HOME) {
        const list = [
          response(HOME, '<d:resourcetype><d:collection/></d:resourcetype><d:displayname>me</d:displayname>'),
          response(`${HOME}inbox/`, '<d:resourcetype><d:collection/><cal:schedule-inbox/></d:resourcetype>'),
          ...Object.entries(calendars).map(([id, c]) =>
            response(
              `${HOME}${id}/`,
              `<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><d:displayname>${esc(c.name)}</d:displayname>` +
                `<cal:supported-calendar-component-set>${c.comps.map((n) => `<cal:comp name="${n}"/>`).join('')}</cal:supported-calendar-component-set>` +
                `<d:current-user-privilege-set><d:privilege><d:read/></d:privilege>${c.write ? '<d:privilege><d:write/></d:privilege>' : ''}</d:current-user-privilege-set>` +
                (c.color ? `<a:calendar-color xmlns:a="http://apple.com/ns/ical/">${esc(c.color)}</a:calendar-color>` : '') +
                (c.timeZone ? `<cal:calendar-timezone>${esc(zoneData(c.timeZone))}</cal:calendar-timezone>` : '') +
                (c.sharedBy ? `<cs:shared-url xmlns:cs="http://calendarserver.org/ns/"><d:href>/dav/calendars/${esc(c.sharedBy)}/</d:href></cs:shared-url>` : ''),
              `<a:calendar-order xmlns:a="http://apple.com/ns/ical/"/>${c.color ? '' : '<a:calendar-color xmlns:a="http://apple.com/ns/ical/"/>'}`
            )
          )
        ];
        return send(207, multistatus(list));
      }
      return send(404);
    }
    const [, id] = path.slice(HOME.length).split('/');
    const cal = path.startsWith(HOME) ? calendars[path.slice(HOME.length).split('/')[0]] : null;
    if (req.method === 'REPORT') {
      if (!cal || path !== `${HOME}${path.slice(HOME.length).split('/')[0]}/`) return send(404);
      const items = [...store.entries()].filter(([p]) => p.startsWith(path));
      return send(207, multistatus(items.map(([p, o]) => response(p, `<d:getetag>${esc(o.etag)}</d:getetag><cal:calendar-data>${esc(o.data)}</cal:calendar-data>`))));
    }
    if (!cal || !id) return send(405);
    const item = store.get(path);
    if (req.method === 'GET') return item ? send(200, item.data, { 'content-type': 'text/calendar; charset=utf-8', etag: item.etag }) : send(404);
    if (req.method === 'PUT') {
      if (!cal.write) return send(403);
      if (req.headers['if-none-match'] === '*' && item) return send(412);
      if (req.headers['if-match'] && (!item || item.etag !== req.headers['if-match'])) return send(412);
      const etag = nextEtag();
      store.set(path, { data: body, etag });
      return send(item ? 204 : 201, '', etagOnPut ? { etag } : {});
    }
    if (req.method === 'DELETE') {
      if (!item) return send(404);
      if (req.headers['if-match'] && item.etag !== req.headers['if-match']) return send(412);
      store.delete(path);
      return send(204);
    }
    return send(405);
  }

  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => (body += c));
    req.on('end', () => handle(req, res, body));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const url = `http://127.0.0.1:${server.address().port}`;
      resolve({
        url,
        home: `${url}${HOME}`,
        calendarUrl: (id) => `${url}${HOME}${id}/`,
        object: (name) => store.get(HOME + name) || null,
        names: () => [...store.keys()].map((p) => p.slice(HOME.length)),
        requests,
        close: () => new Promise((done) => server.close(done))
      });
    });
  });
}

module.exports = { caldavServer };
