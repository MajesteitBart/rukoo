'use strict';
// socket.js opens a wake socket the way Node's undici takes it, with headers: { authorization: 'Ticket <ticket>' }. A browser can't send
// headers on an upgrade, so the ticket goes in the offered subprotocols; the server answers with rukoo.workspace.v1 only.
const TICKET_PREFIX = 'rukoo.ticket.';
const TICKET_HEADER = /^Ticket (\S+)$/i;
// Any other header can't be sent from a browser, so it is refused rather than dropped.
function protocolsFor(init) {
  if (init === undefined || init === null) return [];
  if (typeof init === 'string' || Array.isArray(init)) return init;
  if (typeof init !== 'object') throw new TypeError('WebSocket protocols must be a string, an array or an init object');
  const out = init.protocols === undefined ? [] : [].concat(init.protocols).map(String);
  for (const [name, value] of Object.entries(init.headers || {})) {
    if (name.toLowerCase() !== 'authorization') throw new TypeError(`A browser WebSocket can't send the ${name} header`);
    const ticket = TICKET_HEADER.exec(String(value));
    if (!ticket) throw new TypeError('A browser WebSocket can send only a socket ticket, as a subprotocol entry');
    out.push(TICKET_PREFIX + ticket[1]);
  }
  return out;
}
function webSocketAdapter(Native = globalThis.WebSocket) {
  if (typeof Native !== 'function') return null;
  class WebSocketAdapter { constructor(url, init) { return new Native(url, protocolsFor(init)); } }
  for (const name of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) WebSocketAdapter[name] = Native[name];
  return WebSocketAdapter;
}
module.exports = { webSocketAdapter, protocolsFor, TICKET_PREFIX };
