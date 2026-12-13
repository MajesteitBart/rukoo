// What keeps verified sign-ups from filling the server (README.md, "Limits on verified sign-ups"), as a catch-all
// domain delivers every name to one inbox. A domain makes at most DOMAIN_SIGNUPS_PER_DAY accounts with an emailed code
// a day, counted under a hash of its registrable domain once made, so asking for codes uses up nobody's; large mail
// providers and SIGNUP_DOMAINS_EXEMPT aren't counted. OPERATOR_EMAIL hears of it at most once a day, and once naming
// a domain that made its accounts for the day.

import { limit, list, pepperHash, registryObject } from './config.js';
import { mailbox } from './codes.js';
import { invalid } from './input.js';
import { mailer, sendMail } from './mail.js';
import { escape } from './page.js';

// Accounts per domain and UTC day. A setting below DOMAIN_SIGNUPS_MIN counts as that: a cap of one or two would tell
// whoever reads the answers that someone at a one-person domain made an account today.
export const DOMAIN_SIGNUPS = 20;
export const DOMAIN_SIGNUPS_MIN = 5;
// Sign-ups with an emailed code in an hour that mail the operator (ALERT_SIGNUPS_PER_HOUR).
export const ALERT_SIGNUPS = 20;

// Mail providers that give each person their own mailbox, where a domain-wide limit would let anyone with two
// mailboxes use up the day for everyone; services handing out aliases by the dozen are not on it. Each entry is its
// own registrable domain, or it would never match: the big providers first, then by country and region.
export const PUBLIC_PROVIDERS = new Set(
  [
    'gmail.com icloud.com me.com mac.com proton.me protonmail.com protonmail.ch pm.me zoho.com zohomail.com',
    'tutanota.com tutanota.de tutamail.com tuta.io tuta.com keemail.me outlook.com hotmail.com live.com msn.com',
    'passport.com windowslive.com outlook.at outlook.be outlook.cl outlook.co.id outlook.co.il outlook.co.nz',
    'outlook.co.th outlook.com.ar outlook.com.au outlook.com.br outlook.com.gr outlook.com.pe outlook.com.tr',
    'outlook.com.vn outlook.cz outlook.de outlook.dk outlook.es outlook.fr outlook.hu outlook.ie outlook.in',
    'outlook.it outlook.jp outlook.kr outlook.lv outlook.my outlook.nl outlook.ph outlook.pt outlook.sa outlook.sg',
    'outlook.sk hotmail.be hotmail.ca hotmail.cl hotmail.co.id hotmail.co.il hotmail.co.in hotmail.co.jp',
    'hotmail.co.kr hotmail.co.th hotmail.co.uk hotmail.co.za hotmail.com.ar hotmail.com.au hotmail.com.br',
    'hotmail.com.hk hotmail.com.tr hotmail.com.tw hotmail.com.vn hotmail.cz hotmail.de hotmail.dk hotmail.es',
    'hotmail.fi hotmail.fr hotmail.gr hotmail.hu hotmail.it hotmail.lt hotmail.lv hotmail.my hotmail.nl hotmail.no',
    'hotmail.ph hotmail.rs hotmail.se hotmail.sg hotmail.sk live.at live.be live.ca live.cl live.cn live.co.kr',
    'live.co.uk live.co.za live.com.ar live.com.au live.com.mx live.com.my live.com.ph live.com.pt live.com.sg',
    'live.de live.dk live.fi live.fr live.hk live.ie live.in live.it live.jp live.nl live.no live.ru live.se',
    'yahoo.com ymail.com rocketmail.com aol.com aim.com aol.co.uk aol.de aol.fr yahoo.at yahoo.be yahoo.ca yahoo.ch',
    'yahoo.co.id yahoo.co.in yahoo.co.jp yahoo.co.nz yahoo.co.th yahoo.co.uk yahoo.co.za yahoo.com.ar yahoo.com.au',
    'yahoo.com.br yahoo.com.hk yahoo.com.mx yahoo.com.my yahoo.com.ph yahoo.com.sg yahoo.com.tw yahoo.com.vn yahoo.de',
    'yahoo.dk yahoo.es yahoo.fi yahoo.fr yahoo.gr yahoo.ie yahoo.in yahoo.it yahoo.no yahoo.ro yahoo.se gmx.com',
    'gmx.net gmx.de gmx.at gmx.ch gmx.fr gmx.es gmx.co.uk gmx.us web.de t-online.de freenet.de arcor.de bluewin.ch',
    'orange.fr wanadoo.fr free.fr laposte.net sfr.fr neuf.fr bbox.fr telenet.be skynet.be libero.it virgilio.it',
    'alice.it tin.it tiscali.it sapo.pt ziggo.nl kpnmail.nl planet.nl home.nl xs4all.nl hetnet.nl btinternet.com',
    'sky.com talktalk.net virginmedia.com blueyonder.co.uk ntlworld.com eircom.net seznam.cz email.cz centrum.cz',
    'wp.pl o2.pl interia.pl onet.pl op.pl freemail.hu abv.bg ukr.net yandex.ru yandex.com ya.ru mail.ru inbox.ru',
    'list.ru bk.ru rambler.ru comcast.net verizon.net att.net sbcglobal.net bellsouth.net cox.net charter.net',
    'earthlink.net shaw.ca rogers.com sympatico.ca uol.com.br bol.com.br terra.com.br bigpond.com optusnet.com.au',
    'qq.com foxmail.com 163.com 126.com yeah.net sina.com naver.com daum.net hanmail.net rediffmail.com'
  ].flatMap((line) => line.split(' '))
);

// Public suffixes of two labels, as "top: second-level names", from the ICANN part of https://publicsuffix.org. Only
// real ones belong here: another would let its owner count each subdomain as a domain of its own.
const PUBLIC_SECOND_LEVEL = new Set(
  [
    'uk: co org me ltd plc net ac gov sch nhs police | au: com net org edu gov asn id',
    'nz: co net org ac govt school geek gen kiwi | jp: co ne or ac ad ed go gr lg | za: co org net gov ac edu web',
    'br: com net org gov edu | mx: com net org gob edu | ar: com net org gob edu',
    'tr: com net org gen edu gov biz info | cn: com net org gov edu ac | hk: com net org edu gov idv',
    'sg: com net org edu gov per | tw: com net org edu gov idv | in: co net org firm gen ind ac edu gov res',
    'kr: co or ne ac go re pe | il: co org net ac gov muni | id: co or web ac go net my biz | my: com net org edu gov',
    'th: co in or ac go net | ph: com net org edu gov | pk: com net org edu gov | ng: com org edu gov net',
    'ke: co or ac go ne | eg: com edu gov net org | sa: com edu gov net org | pl: com net org | at: co or ac gv',
    'es: com org nom edu gob | pt: com org edu gov | gr: com net org edu gov | ua: com net org edu gov',
    'co: com net org edu gov | pe: com net org edu gob | ec: com net org | uy: com net org edu | ve: com net org',
    'vn: com net org edu gov'
  ].flatMap((line) =>
    line.split(' | ').flatMap((entry) => {
      const [top, names] = entry.split(': ');
      return names.split(' ').map((name) => `${name}.${top}`);
    })
  )
);

// Second labels that country domains keep for registrations (example.co.ae, agency.gouv.fr), public suffixes too
// under a two-letter top: pooling everyone there would let one person use up the day for all of them.
const GENERIC_SECOND_LEVEL = new Set(['ac', 'co', 'com', 'edu', 'gob', 'gouv', 'gov', 'govt', 'mil', 'net', 'org']);

// The registrable domain of an address, so sub.example.com and other.example.com count as one: its ASCII domain as
// mailbox() reads it, cut to two labels, or three under a two-label public suffix. null when it isn't a host name.
export function registrableDomain(email) {
  const box = mailbox(email);
  const host = URL.parse(`http://${box.slice(box.lastIndexOf('@') + 1).replace(/\.+$/, '')}/`)?.hostname;
  const labels = host ? host.split('.').filter(Boolean) : [];
  if (labels.length === 0) return null;
  if (labels.length <= 2) return labels.join('.');
  const [second, top] = labels.slice(-2);
  const suffix = PUBLIC_SECOND_LEVEL.has(`${second}.${top}`) || (/^[a-z]{2}$/.test(top) && GENERIC_SECOND_LEVEL.has(second));
  return labels.slice(suffix ? -3 : -2).join('.');
}

export function domainCap(env) {
  const cap = limit(env.DOMAIN_SIGNUPS_PER_DAY, DOMAIN_SIGNUPS);
  return cap > 0 ? Math.max(cap, DOMAIN_SIGNUPS_MIN) : 0;
}

// SIGNUP_DOMAINS_EXEMPT: domains left out of the count, each as its registrable domain, as the count reads them.
export function exemptDomains(env) {
  const domain = (entry) => registrableDomain(`x@${entry.slice(entry.lastIndexOf('@') + 1)}`);
  return new Set(list(env.SIGNUP_DOMAINS_EXEMPT).map(domain).filter(Boolean));
}

// What the registry counts a sign-up with an emailed code under: { domain, cap }, domain null where it isn't counted.
export async function verifiedSignup(env, email) {
  const domain = registrableDomain(email);
  if (!domain) throw invalid('email must be an email address.');
  const cap = domainCap(env);
  if (cap === 0 || PUBLIC_PROVIDERS.has(domain) || exemptDomains(env).has(domain)) return { domain: null, cap: 0 };
  return { domain: await pepperHash(env, `signup domain\n${domain}`), cap };
}

// The 429 for a sign-up whose domain made its accounts for today; the code request got the usual 202 (codes.js).
export const DOMAIN_LIMIT = 'Too many accounts were made with addresses at this domain today. Try again tomorrow.';

// Seconds until the next UTC day, when the counts per domain start again: Retry-After for that 429.
export function untilTomorrow(now = Date.now()) {
  const day = 24 * 60 * 60 * 1000;
  return Math.max(1, Math.ceil(((Math.floor(now / day) + 1) * day - now) / 1000));
}

// After an account was made: mails the operator when the registry says it is due, after the answer, so a failure
// never reaches the device. capped: the domain whose day this sign-up completed, which the log names either way.
export function checkAlert(env, ctx, host, capped = null) {
  const max = limit(env.MAX_ACCOUNTS, 0);
  const perHour = limit(env.ALERT_SIGNUPS_PER_HOUR, ALERT_SIGNUPS);
  if (capped) {
    console.error(
      `Sign-ups with an emailed code at ${capped} reached DOMAIN_SIGNUPS_PER_DAY (${domainCap(env)}) today; more wait until midnight UTC. If it is a mail provider whose users each have their own mailbox, add it to SIGNUP_DOMAINS_EXEMPT.`
    );
  }
  const to = operatorEmail(env);
  const registry = to && mailer(env) ? registryObject(env) : null;
  if (!registry) return;
  ctx.waitUntil(
    (async () => {
      const due = await registry.alertDue({ perHour, max, capped: Boolean(capped) });
      if (!due) return;
      const sent = await sendMail(env, { to, ...alertMail(due, { host, perHour, max, domain: capped, cap: domainCap(env) }) });
      if (sent === 'refused') await registry.alertFailed(due);
    })().catch((err) => console.error('Mailing the operator failed:', err?.stack || err))
  );
}

// OPERATOR_EMAIL when it looks like an address, else null.
export function operatorEmail(env) {
  const value = typeof env.OPERATOR_EMAIL === 'string' ? env.OPERATOR_EMAIL.trim() : '';
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : null;
}

// The email to the operator, in English: counts, and the domain when due.domain says so. reason is 'signups',
// 'accounts' or null for the domain alone.
export function alertMail({ reason, domain: capped, signups, accounts }, { host, perHour, max, domain, cap }) {
  const lines = [];
  if (reason === 'signups') {
    lines.push(
      `${signups} accounts were made with an emailed code on ${host} this hour (UTC). That reaches ALERT_SIGNUPS_PER_HOUR, ${perHour}.`,
      `The server holds ${accounts} accounts${max > 0 ? ` of the ${max} MAX_ACCOUNTS allows` : ''}.`
    );
  } else if (reason === 'accounts') {
    lines.push(
      `The server on ${host} holds ${accounts} accounts. That is ${Math.floor((accounts * 100) / max)}% of MAX_ACCOUNTS, ${max}.`,
      'Once it holds MAX_ACCOUNTS, every sign-up gets "This server has no room for new accounts".'
    );
  }
  if (capped && domain) {
    lines.push(
      `The addresses at ${domain} made ${cap} accounts with an emailed code on ${host} today, which DOMAIN_SIGNUPS_PER_DAY allows. Until midnight UTC, nobody else there can make one.`,
      `If ${domain} is a mail provider whose users each have their own mailbox, add it to SIGNUP_DOMAINS_EXEMPT. Domains that reach the limit later today are named in the Worker's log only.`
    );
  }
  if (reason) {
    lines.push(
      'If these are people you expect, raise the limits. If not, lower DOMAIN_SIGNUPS_PER_DAY or EMAIL_CODES_PER_HOUR, set EXPIRE_UNUSED_DAYS, or switch SIGNUPS to "invite" for a while.'
    );
  }
  lines.push(
    'README.md, "Limits on verified sign-ups", has the details. The server sends at most one email a day about the counts, and one naming a domain, to OPERATOR_EMAIL.'
  );
  return {
    subject: `Rukoo account server on ${host}: sign-ups need a look`,
    text: `${lines.join('\n\n')}\n`,
    html: `<!doctype html><html lang="en"><body>${lines.map((line) => `<p>${escape(line)}</p>`).join('')}</body></html>`
  };
}
