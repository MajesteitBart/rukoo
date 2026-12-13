'use strict';

// Script the ImapFlow calls made by an inbox sync; record flags-only and full fetches.
function folder(messages) {
  const asked = [];
  const inSet = (range) => {
    const out = new Set();
    for (const part of String(range).split(',')) {
      const [a, b = a] = part.split(':').map(Number);
      for (let n = a; n <= b; n++) out.add(n);
    }
    return out;
  };
  const fields = (text, names) =>
    String(text || '')
      .split(/\r\n(?![ \t])/)
      .filter((line) => names.includes(line.slice(0, line.indexOf(':')).trim().toLowerCase()))
      .map((line) => `${line}\r\n`)
      .join('');
  const client = {
    usable: true,
    mailbox: { exists: messages.length, uidValidity: 9 },
    getMailboxLock: async () => ({ release() {} }),
    async *fetch(range, query, opts = {}) {
      asked.push({ range, query: Object.keys(query).filter((k) => k !== 'uid'), byUid: Boolean(opts.uid), ...(query.headers ? { headers: query.headers } : {}) });
      let list;
      if (opts.uid) {
        const uids = inSet(range);
        list = messages.filter((m) => uids.has(m.uid));
      } else {
        const start = Number(String(range).split(':')[0]);
        list = messages.slice(start - 1);
      }
      for (const m of list) {
        const row = { uid: m.uid };
        if (query.flags) row.flags = new Set(m.flags);
        if (query.envelope) row.envelope = { subject: m.subject, messageId: `<${m.uid}@x>`, from: [{ name: '', address: 'a@x' }], to: [], cc: [], replyTo: [], date: 'date' in m ? m.date : new Date(2026, 9, m.uid) };
        if (query.bodyStructure) row.bodyStructure = { type: 'text/plain', part: '1', size: 10, encoding: '7bit' };
        if (query.internalDate) row.internalDate = 'internalDate' in m ? m.internalDate : new Date(2026, 9, m.uid);
        if (query.size) row.size = 100 + m.uid;
        if (query.bodyParts) row.bodyParts = new Map([['1', Buffer.from(`preview of ${m.uid}`)]]);
        if (query.headers) row.headers = Buffer.from(fields(m.headers, query.headers));
        yield row;
      }
    }
  };
  return { client, asked };
}

module.exports = { folder };
