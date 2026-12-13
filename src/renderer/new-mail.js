// New mail in the main window (app.js onNewMail). No DOM and no imports, so the node tests can load it.
// mails from main.js showMailNotices; listed: the ids in the list on screen, stacked ones included.
export function splitNewMail(mails, listed) {
  const here = [];
  const elsewhere = [];
  for (const m of mails) (listed.has(m.id) ? here : elsewhere).push(m);
  return { here, elsewhere };
}
export function addToToast(before, mails) {
  const ids = new Set(before.map((m) => m.id));
  const out = [...before];
  for (const m of mails) { if (!ids.has(m.id)) out.push(m); ids.add(m.id); }
  return out;
}
export function newMailTab(mails, categories) {
  const list = categories && categories.enabled && Array.isArray(categories.categories) ? categories.categories : [];
  if (!list.length) return null;
  const known = new Map(list.map((c) => [c.id, c]));
  const counts = new Map();
  let inbox = 0;
  for (const m of mails) {
    const c = known.get(m.category);
    if (!c || c.inbox !== false) inbox++;
    if (c) counts.set(c.id, (counts.get(c.id) || 0) + 1);
  }
  let tab = null;
  let most = inbox;
  for (const c of list) { const n = counts.get(c.id) || 0; if (n > most) [tab, most] = [c.id, n]; }
  return tab;
}
export function newMailToastFor(mails, categories, t) {
  if (mails.length === 1) {
    const [m] = mails;
    const sender = m.from || t('mailbox.message.unknownSender');
    return { message: m.subject ? t('mailbox.newMail.fromSubject', { sender, subject: m.subject }) : t('mailbox.newMail.from', { sender }), open: m.id, tab: null };
  }
  const tab = newMailTab(mails, categories);
  const category = tab && mails.every((m) => m.category === tab) ? categories.categories.find((c) => c.id === tab) : null;
  const count = mails.length;
  return { message: category ? t('mailbox.newMail.countIn', { count, category: category.name }) : t('mailbox.newMail.count', { count }), open: null, tab };
}
