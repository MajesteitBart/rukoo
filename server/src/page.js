// @ts-check
// The page at / tells anyone who opens the server's address what it is, who runs it and what it can see. It is plain
// HTML with no scripts and nothing loaded from elsewhere, like the privacy statement (privacy.js), which shares its
// helpers.

const PROTOCOL_URL = 'https://github.com/MajesteitBart/rukoo/blob/main/server/PROTOCOL.md';

/** @type {Record<string, string>} */
const PLACES = {
  eu: 'in the European Union',
  us: 'in the United States',
  fedramp: 'in FedRAMP-Moderate data centers in the United States'
};

/** @type {Record<string, string>} */
const NEW_ACCOUNTS = {
  open: 'Anyone can make an account here.',
  verified: 'Anyone can make an account here, after confirming their email address with a code sent to it.',
  invite: 'New accounts need an invite code.',
  closed: 'This server takes no new accounts.'
};

/** @type {Record<string, string>} */
const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** @param {unknown} text */
export function escape(text) {
  return String(text).replace(/[&<>"']/g, (c) => ENTITIES[c]);
}

// Only web addresses become links; the values come from the operator's settings, but a javascript: link is never right.
/** @param {string | null | undefined} url @param {unknown} label */
export function link(url, label) {
  return /^https?:\/\//i.test(url || '') ? `<a href="${escape(url)}">${escape(label)}</a>` : escape(label);
}

// The operator's contact: a mail address or a web address as a link, anything else as text.
/** @param {string | null | undefined} value */
export function contactLink(value) {
  if (!value) return '';
  return /^[^\s@]+@[^\s@]+$/.test(value) ? `<a href="mailto:${escape(value)}">${escape(value)}</a>` : link(value, value);
}

// One of the server's plain pages, with title as its heading over body. extra: CSS for the second line of rules.
/** @param {{ lang: string, title: string, width: string, extra?: string }} page @param {string} body */
export function plainPage({ lang, title, width, extra = '' }, body) {
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>
body { font: 16px/1.55 system-ui, sans-serif; max-width: ${width}; margin: 2.5rem auto; padding: 0 1.25rem; color: #1f2328; }
h1 { font-size: 1.5rem; } h2 { font-size: 1.1rem; margin-top: 2rem; } a { color: #0b62c4; }${extra}
@media (prefers-color-scheme: dark) { body { background: #16181c; color: #e6e8eb; } a { color: #6cb0ff; } }
</style>
</head>
<body>
<h1>${escape(title)}</h1>
${body}
</body>
</html>
`;
}

/** @typedef {{ name: string | null, url: string | null, contact: string | null, privacy: string | null }} Operator */

/** @param {{ operator: Operator, jurisdiction: string, signups: string }} settings */
export function page({ operator, jurisdiction, signups }) {
  const reach = operator.contact ? ` You can reach them at ${contactLink(operator.contact)}.` : '';
  const runBy = operator.name
    ? `This server is run by ${link(operator.url, operator.name)}.`
    : "Whoever runs this server hasn't filled in their name.";
  const place = PLACES[jurisdiction]
    ? `Each account is stored and handled ${PLACES[jurisdiction]} (Cloudflare's "${jurisdiction}" jurisdiction).`
    : 'Each account is stored in one Cloudflare location, usually near the first device that used it.';
  const privacy = operator.privacy && link(operator.privacy, 'Privacy statement');
  const links = [privacy, link(PROTOCOL_URL, 'The Rukoo account protocol')].filter(Boolean).join(' · ');

  return plainPage(
    { lang: 'en', title: 'Rukoo account server', width: '38rem' },
    `<p>This is a server for Rukoo accounts. Rukoo is an open-source mail app. A Rukoo account keeps a person's inbox categories, the category each email got and their corrections in step between their devices. Account holders can also turn on a booking page here, where other people and their AI assistants book time with them. No mail and no mail passwords pass through this server. ${escape(NEW_ACCOUNTS[signups])}</p>

<h2>Who runs it</h2>
<p>${runBy}${reach}</p>

<h2>Where the data is</h2>
<p>The server runs on Cloudflare, a service of Cloudflare, Inc., a company in the United States. ${escape(place)}</p>

<h2>What the server can see</h2>
<p>Records are encrypted on the person's devices, end to end, with a key this server never has. What it can see:</p>
<ul>
<li>The account's email address, when it was made and the <code>kdf</code> parameters.</li>
<li>Device names and platforms, and when each device last connected.</li>
<li>How many records there are, their sizes and when they change.</li>
<li>IP addresses, in Cloudflare's request logs and in the rate limiter.</li>
<li>For an account with a booking page: what the page publishes (the host's name and texts, meeting types, open hours and busy times) and the bookings made on it. A guest's name, email and note pass through the server readable when they book; it stores them sealed to a key only the host's devices hold. For each booking it counts the guest's network as a hash under a key that changes daily.</li>
</ul>
<p>It can't see what a record holds: no category names, no senders, no Message-IDs and nothing about the mail.</p>

<p>${links}</p>`
  );
}
