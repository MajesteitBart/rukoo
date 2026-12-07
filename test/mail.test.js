'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { tempDir } = require('./tmp');
const { Engine } = require('../src/main/engine');

async function freshEngine(limits) {
  const dir = tempDir('rukoo-mail-');
  const engine = new Engine({ dataDir: dir, limits }).init();
  const acc = await engine.addAccount({ type: 'demo' });
  await engine.syncAccount(acc.id);
  return { dir, engine, acc };
}

describe("Mailbox state and drafts", () => {

  test('demo account syncs folders and inbox', async () => {
    const { engine, acc } = await freshEngine();
    const state = engine.state();
    assert.equal(state.accounts.length, 1);
    assert.ok(state.accounts[0].folders.some((f) => f.role === 'inbox' && f.name === 'Inbox'));
    const inbox = engine.listMessages({ scope: acc.id, view: 'inbox' });
    assert.ok(inbox.length >= 10);
    assert.equal(inbox[0].from.name, 'ANWB Newsletter');
    // Uids grow with the date, as on a server, and mail with the same time lists the last to arrive first.
    const uids = inbox.map((m) => m.uid);
    assert.deepEqual(uids, [...uids].sort((a, b) => b - a));
    const same = ['Your password has changed', 'Your sign-in details have been updated', 'How to change your My Vandebron password', 'Failed sign-in attempt on your My Vandebron account'];
    assert.deepEqual(inbox.filter((m) => same.includes(m.subject)).map((m) => m.subject), same);
    assert.deepEqual(engine.listMessages({ scope: acc.id, view: 'inbox', sort: 'date-asc' }).map((m) => m.uid), [...uids].reverse());
    assert.ok(inbox[0].preview.length > 0, 'preview is filled');
    const counts = engine.counts(acc.id);
    assert.equal(counts.views.inbox, inbox.filter((m) => m.unread).length);
    assert.equal(counts.views.drafts, 3);
    assert.equal(counts.views.sent, 3);
    assert.equal(counts.views.trash, 1);
    await engine.close();
  });

  const smallEngine = () => freshEngine({ inbox: 6, default: 2, batch: 6, extra: 8 });

  test('Load older widens a folder window by a batch, keeps it over syncs and restarts, and stops at its limit', async () => {
    const { engine, acc, dir } = await smallEngine();
    const inbox = { scope: acc.id, view: 'inbox' };
    const subjects = (e = engine) => e.listMessages(inbox).map((m) => m.subject);
    assert.equal(subjects().length, 6);
    assert.ok(!subjects().includes('Call on Thursday'));
    assert.equal(engine.olderCount(inbox), 10);
    // The unified inbox counts it too. Views that pick mail from folders don't widen anything: Unread and VIPs would
    // say more is on the server than they could show.
    assert.equal(engine.olderCount({ scope: 'all', view: 'inbox' }), 10);
    assert.equal(engine.olderCount({ scope: 'all', view: 'unread' }), 0);
    assert.equal(engine.olderCount({ scope: acc.id, view: 'vip' }), 0);
    assert.equal(engine.olderCount({ scope: acc.id, view: 'sent' }), 1);
    assert.equal(engine.olderCount({ scope: acc.id, view: 'starred' }), 0);
    assert.equal(engine.olderCount({ scope: acc.id, view: 'everything' }), 0);
    // A search can reach older mail wherever there is some: Inbox has 10 more, Sent and Drafts 1 each, Trash none.
    assert.deepEqual(engine.olderState(inbox), { more: 10, server: 10 });
    assert.deepEqual(engine.olderState({ scope: 'all', view: 'everything' }), { more: 0, server: 12 });
    assert.deepEqual(engine.olderState({ scope: acc.id, view: 'trash' }), { more: 0, server: 0 });
    assert.deepEqual(engine.olderState({ scope: 'all', view: 'saved' }), { more: 0, server: 0 });
    const before = engine.counts(acc.id);
    assert.equal(before.olderUnread, 2, 'Call on Thursday and the Google notice are unread below the window');

    await engine.loadOlder(inbox);
    assert.equal(subjects().length, 12);
    assert.ok(subjects().includes('Call on Thursday'));
    assert.equal(engine.olderCount(inbox), 4);
    // The unread mail it brought in moved from the server's count to the list's, without counting twice.
    const after = engine.counts(acc.id);
    assert.equal(after.olderUnread, 0);
    assert.equal(after.views.inbox, before.views.inbox);

    await engine.syncAccount(acc.id);
    assert.equal(subjects().length, 12, 'a sync keeps the wider window');
    await engine.close();
    const reopened = new Engine({ dataDir: dir, limits: engine.limits }).init();
    assert.equal(subjects(reopened).length, 12, 'and so does a restart');
    await reopened.syncAccount(acc.id);
    assert.equal(subjects(reopened).length, 12);

    // Up to the most it may add; past that only a search reaches.
    await reopened.loadOlder(inbox);
    assert.equal(subjects(reopened).length, 14);
    assert.equal(reopened.olderCount(inbox), 0);
    await reopened.loadOlder(inbox);
    assert.equal(subjects(reopened).length, 14);
    await reopened.close();
  });

  test('a search finds older mail on the server in the folder, the account and all accounts, and lists it with the rest', async () => {
    const { engine, acc } = await smallEngine();
    const found = (opts) =>
      engine
        .listMessages({ scope: acc.id, ...opts })
        .map((m) => `${m.folder}: ${m.subject}${m.older ? ' (older)' : ''}`)
        .sort();
    assert.deepEqual(found({ view: 'inbox', query: 'parcel' }), []);
    assert.deepEqual(await engine.searchServer({ scope: acc.id, view: 'inbox', query: ' Parcel ' }), { more: 0, errors: [], remaining: 0 });
    assert.deepEqual(found({ view: 'inbox', query: 'parcel' }), ['INBOX: Your parcel is on its way (older)']);
    // It shows for that search only, not in the list or under another search.
    assert.deepEqual(found({ view: 'inbox', query: 'bol' }), []);
    assert.ok(!found({ view: 'inbox' }).some((s) => s.includes('parcel')));

    // The folder itself, as the sidebar opens it.
    await engine.searchServer({ scope: acc.id, view: 'folder', folder: 'INBOX', query: 'travel summary' });
    assert.deepEqual(found({ view: 'folder', folder: 'INBOX', query: 'travel summary' }), ['INBOX: Your travel summary for September (older)']);

    // The account: every synced folder. The sender, the recipients and Cc count, as in the cached results.
    await engine.searchServer({ scope: acc.id, view: 'everything', query: 'joris' });
    assert.deepEqual(found({ view: 'everything', query: 'joris' }), ['INBOX: Call on Thursday (older)', 'INBOX: Re: Dinner on Saturday (older)', 'Sent: Dinner on Saturday']);
    await engine.searchServer({ scope: acc.id, view: 'everything', query: 'contract' });
    assert.deepEqual(found({ view: 'everything', query: 'contract' }), [
      'INBOX: Here is another copy of your contract',
      'INBOX: Here is another copy of your contract',
      'Sent: Question about my contract (older)'
    ]);

    // All accounts.
    await engine.searchServer({ scope: 'all', view: 'everything', query: 'tax administration' });
    assert.deepEqual(
      engine.listMessages({ scope: 'all', view: 'everything', query: 'tax administration' }).map((m) => m.subject),
      ['You have a new message']
    );

    // Unread asks the server for unread mail only.
    await engine.searchServer({ scope: acc.id, view: 'unread', query: 'vandebron' });
    assert.ok(!found({ view: 'unread', query: 'vandebron' }).some((s) => s.includes('(older)')), 'its older Vandebron mail is read');
    await engine.searchServer({ scope: acc.id, view: 'unread', query: 'thursday' });
    assert.deepEqual(found({ view: 'unread', query: 'thursday' }), ['INBOX: Call on Thursday (older)']);
    await engine.close();
  });
});

describe("Message moves and undo", () => {

  const inbox = (engine, acc) => engine.listMessages({ scope: acc.id, view: 'inbox' });

  test('a delete can be undone and the message keeps its flags', async () => {
    const { engine, acc } = await freshEngine();
    const target = inbox(engine, acc).find((m) => m.subject === 'Sign in to Bencompare');
    await engine.setFlags(target.id, { starred: true });
    assert.equal(await engine.remove(target.id), 'trash');
    assert.ok(engine.canUndo(target.id));
    assert.ok(!inbox(engine, acc).some((m) => m.subject === target.subject));

    const newMail = [];
    engine.on('new-mail', (list) => newMail.push(...list));
    const restoredId = await engine.undoMove(target.id);
    const back = inbox(engine, acc).find((m) => m.id === restoredId);
    assert.ok(back, 'message is back in the inbox');
    assert.equal(back.starred, true);
    await engine.syncAccount(acc.id);
    assert.equal(inbox(engine, acc).filter((m) => m.subject === target.subject).length, 1);
    assert.ok(!engine.listMessages({ scope: acc.id, view: 'trash' }).some((m) => m.subject === target.subject));
    assert.equal(newMail.length, 0, 'a restored message is not reported as new mail');
    await assert.rejects(engine.undoMove(target.id), /no longer be undone/);
    await engine.close();
  });

  test('archive moves to the archive folder and can be undone', async () => {
    const { engine, acc } = await freshEngine();
    assert.equal(engine.state().accounts[0].archive, 'Archive');
    const target = inbox(engine, acc)[0];
    await engine.archive(target.id);
    await engine.syncAccount(acc.id);
    assert.ok(engine.listMessages({ scope: acc.id, view: 'archive' }).some((m) => m.subject === target.subject));
    await engine.undoMove(target.id);
    await engine.syncAccount(acc.id);
    assert.ok(inbox(engine, acc).some((m) => m.subject === target.subject));
    assert.ok(!engine.listMessages({ scope: acc.id, view: 'archive' }).some((m) => m.subject === target.subject));
    await engine.close();
  });

  test('undo refuses a mailbox whose uids were reassigned and moves nothing', async () => {
    const { engine, acc } = await freshEngine();
    const target = inbox(engine, acc).find((m) => m.subject === 'Sign in to Bencompare');
    await engine.remove(target.id);
    // The server rebuilt Prullenbak: same uids, different messages.
    const demo = engine.session(engine.account(acc.id));
    demo.box('Trash').uidValidity = '99';
    demo.persist();
    const before = inbox(engine, acc).length;
    await assert.rejects(engine.undoMove(target.id), /rebuilt/);
    await engine.syncAccount(acc.id);
    assert.equal(inbox(engine, acc).length, before);
    assert.ok(engine.listMessages({ scope: acc.id, view: 'trash' }).some((m) => m.subject === target.subject));
    assert.ok(!engine.canUndo(target.id));
    await engine.close();
  });
});

describe("IMAP synchronisation and UID safety", () => {
  const { t } = require('../src/i18n');
  const { ImapAccount } = require('../src/main/imap');

  function session(client = { usable: true }) {
    const s = new ImapAccount({ email: 'me@example.com', imap: {}, smtp: {} }, 'secret');
    s.connects = 0;
    s.connect = async (conn = s.main) => {
      if (!conn.client || !conn.client.usable) {
        conn.client = typeof client === 'function' ? client(conn === s.reader ? 'reader' : 'main') : client;
        s.connects++;
      }
      return conn.client;
    };
    return s;
  }

  const { folder } = require('./fixtures/imap-server');

  const stored = (uid, subject) => ({ uid, messageId: `<${uid}@x>`, inReplyTo: null, subject, from: { name: '', address: 'a@x' }, to: [], cc: [], replyTo: [], date: 1, preview: `kept ${uid}`, hasAttachments: false, size: 1, unread: true, starred: false, answered: false, references: [] });

  const REFERENCES = { query: ['headers'], byUid: true, headers: ['references'] };

  test('a sync fetches only the flags of messages the cache has, and the rest only for new ones', async () => {
    const { client, asked } = folder([
      { uid: 3, subject: 'old', flags: ['\\Seen'] },
      { uid: 4, subject: 'old too', flags: ['\\Flagged'] },
      { uid: 5, subject: 'new', flags: [] }
    ]);
    const s = session(client);
    const known = new Map([
      [3, stored(3, 'cached subject')],
      [4, stored(4, 'cached subject 4')]
    ]);
    const res = await s.syncFolder('INBOX', { limit: 10, known, uidValidity: '9', background: true });
    assert.deepEqual(asked[0], { range: '1:*', query: ['flags'], byUid: false });
    assert.deepEqual(asked[1], { range: '5', query: ['envelope', 'bodyStructure', 'internalDate', 'size'], byUid: true });
    assert.deepEqual(asked.slice(2), [{ range: '5', query: ['bodyParts'], byUid: true }, { range: '5', ...REFERENCES }], 'and a preview and the References for the new one');
    const byUid = new Map(res.messages.map((m) => [m.uid, m]));
    assert.deepEqual([...byUid.keys()], [3, 4, 5]);
    assert.equal(byUid.get(3).subject, 'cached subject');
    assert.equal(byUid.get(3).preview, 'kept 3');
    assert.equal(byUid.get(3).unread, false, 'the flags come from the server');
    assert.equal(byUid.get(4).starred, true);
    assert.equal(byUid.get(5).subject, 'new');
    assert.equal(byUid.get(5).size, 105);
    assert.equal(byUid.get(5).unread, true);
  });

  test('after a UIDVALIDITY change a sync uses nothing of the cache', async () => {
    const { client, asked } = folder([{ uid: 3, subject: 'reassigned', flags: [] }]);
    const s = session(client);
    const res = await s.syncFolder('INBOX', { limit: 10, known: new Map([[3, stored(3, 'stale')]]), uidValidity: '8' });
    assert.equal(asked[1].range, '3');
    assert.equal(res.messages[0].subject, 'reassigned');
  });

  function mover({ caps = ['IMAP4rev1', 'MOVE', 'UIDPLUS'], enabled = [], move = null, present = null, states = [['9', 40], ['9', 40]], extra = [] } = {}) {
    const log = [];
    const here = new Set(present || [5]);
    const client = {
      usable: true,
      capabilities: new Map(caps.map((c) => [c, true])),
      enabled: new Set(enabled),
      mailbox: null,
      getMailboxLock: async (path) => {
        client.mailbox = { path, uidValidity: path === 'Archive' ? 9n : 3n };
        log.push(`lock ${path}`);
        return { release: () => log.push(`release ${path}`) };
      },
      status: async (path) => {
        log.push(`STATUS ${path}`);
        const next = states.shift();
        if (next instanceof Error) throw next;
        return next == null ? { path } : { path, uidValidity: BigInt(next[0]), uidNext: next[1] };
      },
      messageMove: async (set, destination) => {
        log.push(`MOVE ${set} ${destination}`);
        return typeof move === 'function' ? move(Number(set)) : move;
      },
      fetchAll: async (set) => {
        log.push(`FETCH ${set}`);
        const asked = new Set(set.split(',').flatMap((p) => {
          const [a, b = a] = p.split(':').map(Number);
          return Array.from({ length: b - a + 1 }, (_, i) => a + i);
        }));
        return [...extra, ...[...here].filter((u) => asked.has(u)).map((uid) => ({ uid, flags: new Set() }))];
      }
    };
    // gone(uid): another app expunged the email.
    return { log, client, s: session(client), gone: (uid = 5) => here.delete(uid) };
  }

  const copyUid = (uid, to, validity = 9n) => ({ path: 'INBOX', destination: 'Archive', uidValidity: validity, uidMap: new Map([[uid, to]]) });

  test('a MOVE the server turns down throws refused once Rukoo has read back that nothing changed', async () => {
    let m = mover({ move: copyUid(5, 40) });
    assert.deepEqual(await m.s.move('INBOX', 5, 'Archive'), { uid: 40, uidValidity: '9' });
    assert.deepEqual(m.log, ['lock INBOX', 'STATUS Archive', 'MOVE 5 Archive', 'release INBOX']);

    // imapflow answers false for a NO. The email is still in Inbox by its UID, and Archive has the UIDVALIDITY and
    // UIDNEXT it had before: nothing changed.
    m = mover({ move: false });
    await assert.rejects(m.s.move('INBOX', 5, 'Archive'), { message: t('errors.move.refused'), refused: true });
    assert.deepEqual(m.log, ['lock INBOX', 'STATUS Archive', 'MOVE 5 Archive', 'STATUS Archive', 'FETCH 5', 'release INBOX']);

    // A throw from messageMove is checked the same way.
    m = mover({
      move: () => {
        throw new Error('Command failed');
      }
    });
    await assert.rejects(m.s.move('INBOX', 5, 'Archive'), { message: t('errors.move.refused'), refused: true });

    // Inbox was rebuilt on the server since the cache read it: nothing is sent, and the error says why.
    m = mover({ move: copyUid(5, 40) });
    await assert.rejects(m.s.move('INBOX', 5, 'Archive', { expectUidValidity: '2' }), { code: 'UIDVALIDITY', unsent: true, message: t('errors.folder.rebuilt') });
    assert.deepEqual(m.log, ['lock INBOX', 'release INBOX']);
  });

  test('a failed delete whose folder got a new UIDVALIDITY before the read back is unknown, never refused', async () => {
    const log = [];
    const client = {
      usable: true,
      capabilities: new Map([['IMAP4rev1', true], ['UIDPLUS', true]]),
      enabled: new Set(),
      mailbox: null,
      getMailboxLock: async (path) => {
        client.mailbox = { path, uidValidity: 3n, permanentFlags: new Set(['\\*']) };
        return { release: () => {} };
      },
      exec: async (command) => {
        log.push(command);
        if (command === 'UID EXPUNGE') throw Object.assign(new Error('NO'), { responseStatus: 'NO' });
        return { response: { attributes: [] }, next: () => {} };
      },
      fetchAll: async (set) => {
        log.push(`FETCH ${set}`);
        client.mailbox.uidValidity = 4n;
        return [{ uid: 7, flags: new Set(['\\Deleted']) }];
      }
    };
    const err = await session(client).deleteForever('Trash', 7).catch((e) => e);
    assert.deepEqual(log, ['UID STORE', 'UID EXPUNGE', 'FETCH 7']);
    assert.ok(err.unknown && !err.refused, err.message);
  });
});

describe("Delayed sending", () => {
  const { Outbox, Handoff, savedToDrafts } = require('../src/main/outbox');

  function fakeClock() {
    let now = 1000;
    const timers = new Map();
    let next = 1;
    return {
      now: () => now,
      timers: {
        setTimeout: (fn, ms) => {
          const id = next++;
          timers.set(id, { fn, at: now + ms });
          return id;
        },
        clearTimeout: (id) => timers.delete(id)
      },
      // Moves the clock on and fires what is due, in order.
      advance(ms) {
        now += ms;
        for (const [id, t] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
          if (t.at > now) continue;
          timers.delete(id);
          t.fn();
        }
      },
      pending: () => timers.size
    };
  }

  function outbox({ failWith = null, hold = false } = {}) {
    const clock = fakeClock();
    const log = [];
    const held = [];
    const box = new Outbox({
      send: async (payload) => {
        log.push(['send', payload.subject]);
        if (hold) await new Promise((resolve) => held.push(resolve));
        if (failWith) throw new Error(failWith);
      },
      sent: (entry) => log.push(['sent', entry.payload.subject, entry.origin]),
      failed: async (entry, err) => log.push(['failed', entry.payload.subject, err.message, entry.restore]),
      timers: clock.timers,
      now: clock.now
    });
    return { box, clock, log, release: () => held.splice(0).forEach((resolve) => resolve()) };
  }

  const settle = () => new Promise((resolve) => setImmediate(resolve));

  test('the recovery journal distinguishes a send in flight from an editor that can safely resend', async () => {
    const { box, clock, release } = outbox({ hold: true });
    const first = box.queue({ payload: { subject: 'Already sending' }, restore: { html: 'first draft' }, origin: 'window', ms: 5000 });
    const next = box.queue({ payload: { subject: 'Waiting' }, restore: { html: 'second draft' }, ms: 10000 });
    clock.advance(5000);
    assert.deepEqual(box.journal(), [
      { id: first.id, state: 'sending', origin: 'window', restore: { html: 'first draft' } },
      { id: next.id, state: 'waiting', origin: 'main', restore: { html: 'second draft' } }
    ]);
    assert.deepEqual(box.undo(next.id).restore, { html: 'second draft' });
    await settle();
    release();
    await box.flush();
    assert.deepEqual(box.journal(), []);
  });

  test('an email waits for its time, then goes and runs sent()', async () => {
    const { box, clock, log } = outbox();
    const { id, until } = box.queue({ payload: { subject: 'Hi' }, restore: { html: 'x' }, origin: 'window', ms: 5000 });
    assert.equal(typeof id, 'string');
    assert.equal(until, 6000);
    assert.equal(box.size, 1);
    clock.advance(4999);
    await settle();
    assert.deepEqual(log, [], 'nothing goes before its time');
    clock.advance(1);
    await box.flush();
    assert.deepEqual(log, [['send', 'Hi'], ['sent', 'Hi', 'window']]);
    assert.equal(box.size, 0);
  });

  test('undo takes back a waiting email with what reopens its editor, and it never goes', async () => {
    const { box, clock, log } = outbox();
    const restore = { html: '<div>text</div>', state: { subject: 'Hi' } };
    const { id } = box.queue({ payload: { subject: 'Hi' }, restore, origin: 'main', ms: 5000 });
    const back = box.undo(id);
    assert.deepEqual(back, { payload: { subject: 'Hi' }, restore, origin: 'main' });
    assert.equal(box.size, 0);
    assert.equal(clock.pending(), 0, 'its timer is gone');
    clock.advance(10000);
    await box.flush();
    assert.deepEqual(log, []);
    assert.equal(box.undo(id), null, 'a second undo finds nothing');
    assert.equal(box.undo('no-such-id'), null);
  });

  function handoff() {
    const clock = fakeClock();
    const elsewhere = [];
    const box = new Handoff({ ms: 15000, elsewhere: (items) => elsewhere.push(items.map((i) => i.id)), timers: clock.timers });
    return { box, clock, elsewhere };
  }

  test('a refused email stays held after the main window lists it, until its editor is open', () => {
    const { box, clock, elsewhere } = handoff();
    box.hold({ id: 'a', restore: { html: 'a' }, error: 'Mailbox full' });
    box.hold({ id: 'b', restore: { html: 'b' }, error: 'Mailbox full' });
    // A page that is still loading asks for nothing yet; once it asks, it gets every one, oldest first.
    clock.advance(14999);
    assert.deepEqual(box.waiting(), [
      { id: 'a', restore: { html: 'a' }, error: 'Mailbox full' },
      { id: 'b', restore: { html: 'b' }, error: 'Mailbox full' }
    ]);
    assert.equal(box.size, 2, 'asking takes nothing away');
    assert.equal(box.claim('a'), true);
    assert.deepEqual(box.waiting().map((i) => i.id), ['b'], 'a claimed one is not offered again');
    assert.deepEqual(box.list().map((i) => i.id), ['a', 'b'], 'but a quit still writes it down');
    assert.equal(box.ack('a'), true);
    assert.equal(box.ack('a'), false, 'a second ack does nothing');
    assert.equal(box.ack('nobody'), false, 'nor does one for an unknown id');
    assert.deepEqual(box.list().map((i) => i.id), ['b']);
    // The claim stopped a's fallback; b, listed but not claimed, still has its own.
    clock.advance(1);
    assert.deepEqual(elsewhere, [['b']]);
    clock.advance(60000);
    assert.deepEqual(elsewhere, [['b']]);
    assert.equal(box.size, 0);
  });

  test('a refused email that went to Drafts opens again on the stored draft, with its attachments copied from there', async () => {
    const engine = new Engine({ dataDir: tempDir('sem-undo-send-') }).init();
    const acc = await engine.addAccount({ type: 'demo' });
    await engine.syncAccount(acc.id);
    const original = engine.listMessages({ scope: acc.id, view: 'inbox' }).find((m) => m.subject === 'Call on Thursday');
    const mail = { accountId: acc.id, to: ['demo@example.com'], subject: 'Fwd: Call on Thursday', html: '<p>Here is the proposal.</p>' };
    // The editor saved its forward, and copies the attachment from that draft from then on.
    const first = await engine.saveDraft({ ...mail, forwardId: original.id, forwardIndexes: [0] });
    const payload = { ...mail, forwardId: first, forwardIndexes: [0], draftId: first };
    const restore = {
      opts: { mode: 'forward', id: original.id, accountId: null },
      html: '<p>Here is the proposal.</p>',
      state: { draftId: first, forwardId: first, subject: mail.subject, attachments: [{ forwardIndex: 0, filename: 'Proposal-v3.pdf', size: 192 }] }
    };

    const second = await engine.saveDraft(payload);
    await assert.rejects(engine.forwardAttachments(payload), 'the draft the attachment came from is gone');
    const reopened = savedToDrafts(restore, second);
    assert.deepEqual(reopened, { ...restore, state: { ...restore.state, draftId: second, pendingRemap: true } });
    assert.equal(restore.state.draftId, first, 'what main held is left as it was');
    const stored = await engine.getMessage(second);
    assert.deepEqual(stored.attachments.map((a) => a.filename), ['Proposal-v3.pdf']);
    const copied = await engine.forwardAttachments({ forwardId: second, forwardIndexes: stored.attachments.map((a) => a.index) });
    assert.deepEqual(copied.map((a) => a.filename), ['Proposal-v3.pdf']);

    // A save that couldn't say which draft it stored leaves the editor nothing to copy from, which it says on Send.
    assert.deepEqual(savedToDrafts(restore, null).state, { ...restore.state, draftId: null, pendingRemap: true });
    assert.deepEqual(savedToDrafts(null, second), { state: { draftId: second, pendingRemap: true } });
    await engine.close();
  });
});

describe("Classification", () => {
  const { secrets } = require('./fixtures/account-client');
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { EventEmitter } = require('events');
  const { presetFor } = require('../src/main/categories/rules');
  const jev = require('../src/main/categories/jev');
  const { Categories } = require('../src/main/categories');
  const { AccountService } = require('../src/main/account');

  function tmpDir(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rukoo-categories-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  test('the rules place mail by what it says about itself', () => {
    const own = ['me@work.example'];
    const msg = (from, extra = {}) => ({ from, to: [{ address: 'me@work.example' }], subject: 'Hello', ...extra });
    const pick = (m, opts = {}) => presetFor(m, { own, ...opts });

    assert.deepEqual(pick(msg({ name: 'Boss', address: 'boss@corp.example' }), { vip: true }), { preset: 'needs-you', strength: 'strong' });
    assert.equal(pick(msg({ name: 'Shop', address: 'hi@shop.example' }, { signals: { campaign: true } })).preset, 'promotions');
    assert.equal(pick(msg({ name: 'Shop', address: 'hi@shop.example' }, { gmailTab: 'promotions' })).preset, 'promotions');
    assert.equal(pick(msg({ name: 'ANWB', address: 'newsletter@anwb.nl' })).preset, 'promotions');
    assert.equal(pick(msg({ name: 'Energy', address: 'hi@energy.example' }, { subject: 'Your invoice for October' })).preset, 'money');
    assert.equal(pick(msg({ name: 'Energie', address: 'hi@energie.example' }, { subject: 'Je factuur van oktober' })).preset, 'money');
    assert.deepEqual(pick(msg({ name: 'App', address: 'no-reply@app.example' })), { preset: 'updates', strength: 'strong' });
    assert.equal(pick(msg({ name: 'App', address: 'hi@app.example' }, { signals: { auto: true } })).preset, 'updates');
    assert.equal(pick(msg({ name: 'Forum', address: 'hi@forum.example' }, { gmailTab: 'forums' })).preset, 'updates');
    // A newsletter, unless the sender is someone you write to.
    assert.equal(pick(msg({ name: 'Club', address: 'board@club.example' }, { signals: { list: true } })).preset, 'promotions');
    assert.equal(pick(msg({ name: 'Club', address: 'board@club.example' }, { signals: { list: true } }), { known: true }).preset, 'needs-you');
    assert.equal(pick(msg({ name: 'Bank', address: 'service@bank.example' }, { signals: { bulk: true } })).preset, 'updates');
    // People: to you directly needs you, copied is to read.
    assert.equal(pick(msg({ name: 'Sanne de Vries', address: 'sanne@studio.example' })).preset, 'needs-you');
    assert.equal(pick({ ...msg({ name: 'Sanne de Vries', address: 'sanne@studio.example' }), to: [{ address: 'team@studio.example' }], cc: [{ address: 'me@work.example' }] }).preset, 'to-read');
    assert.equal(pick(msg({ name: 'Colleague', address: 'x@work.example' })).preset, 'needs-you');
    assert.equal(pick(msg({ name: 'Friend', address: 'friend@gmail.com' })).preset, 'needs-you');
    assert.equal(pick(msg({ name: 'Vandebron', address: 'support@vandebron.nl' })).preset, 'updates');
    assert.equal(pick(msg({ name: 'Vandebron', address: 'support@vandebron.nl' }), { known: true }).preset, 'needs-you');
  });

  function fakeEngine(messages, sent = []) {
    const engine = new EventEmitter();
    const acc = { id: 'acc1', email: 'me@work.example', aliases: [] };
    engine.accounts = [acc];
    engine.caches = new Map([
      [
        acc.id,
        {
          folders: [
            { path: 'INBOX', role: 'inbox' },
            { path: 'Sent', role: 'sent' }
          ],
          boxes: { INBOX: { messages }, Sent: { messages: sent } }
        }
      ]
    ]);
    engine.vips = new Set();
    engine.isVip = (from) => engine.vips.has(String(from && from.address).toLowerCase());
    engine.locate = (id) => ({ acc, msg: messages.find((m) => m.uid === Number(id)) });
    return { engine, acc };
  }

  function setup(t, messages, { jevImpl, sent } = {}) {
    const dir = tmpDir(t);
    const { engine, acc } = fakeEngine(messages, sent);
    const account = new AccountService({ dataDir: dir, secrets, defaultServer: '', deviceName: 'desk' }).init();
    const cats = new Categories({ engine, account, secrets, dataDir: dir, jev: jevImpl || jev }).init();
    t.after(() => {
      cats.close();
      account.close();
    });
    return { cats, account, engine, acc };
  }

  const inbox = () => [
    { uid: 1, messageId: '<1@x>', from: { name: 'Sanne de Vries', address: 'sanne@studio.example' }, to: [{ address: 'me@work.example' }], subject: 'Can you sign this?', date: 3, signals: {} },
    { uid: 2, messageId: '<2@x>', from: { name: 'Shop', address: 'news@shop.example' }, to: [{ address: 'me@work.example' }], subject: 'Sale', date: 2, signals: { list: true } },
    { uid: 3, messageId: '<3@x>', from: { name: 'App', address: 'noreply@app.example' }, to: [{ address: 'me@work.example' }], subject: 'New login', date: 1, signals: {} }
  ];

  test('a correction wins over a sender rule, which wins over the stored and the ruled category', (t) => {
    const { cats, acc, account, engine } = setup(t, inbox());
    cats.setEnabled(true);
    const [a] = engine.caches.get('acc1').boxes.INBOX.messages;
    const key = cats.key(acc, a);
    account.put('classification', key, { category: 'money', source: 'jev' }, { ifAbsent: true });
    assert.equal(cats.of(acc, a), 'money');
    account.put('sender', 'sanne@studio.example', { category: 'to-read' });
    assert.equal(cats.of(acc, a), 'to-read');
    cats.move(['1'], 'updates');
    assert.equal(cats.of(acc, a), 'updates');
    // A category that no longer exists is skipped.
    cats.removeCategory('updates');
    assert.equal(cats.of(acc, a), 'to-read');
  });

  test('sorting stores the rules result once, first write wins', async (t) => {
    const { cats, acc, account, engine } = setup(t, inbox());
    cats.setEnabled(true);
    const sorted = await cats.sort();
    assert.equal(sorted, 3);
    const [a] = engine.caches.get('acc1').boxes.INBOX.messages;
    assert.deepEqual(
      (({ category, source }) => ({ category, source }))(account.get('classification', cats.key(acc, a))),
      { category: 'needs-you', source: 'rules' }
    );
    assert.equal(await cats.sort(), 0, 'nothing left to sort');
    // Sorting again overwrites, apart from what was moved by hand.
    cats.move(['3'], 'money');
    engine.vips.add('sanne@studio.example');
    assert.equal(await cats.sortAgain(), 2);
  });
});

describe("Message bodies and names", () => {
  const util = require('../src/main/mailutil');

  test('findPreviewPart prefers text/plain and skips attachments', () => {
    const structure = {
      type: 'multipart/mixed',
      childNodes: [
        {
          part: '1',
          type: 'multipart/alternative',
          childNodes: [
            { part: '1.1', type: 'text/plain', encoding: 'quoted-printable', parameters: { charset: 'utf-8' } },
            { part: '1.2', type: 'text/html', encoding: 'base64' }
          ]
        },
        { part: '2', type: 'text/plain', disposition: 'attachment', dispositionParameters: { filename: 'notes.txt' } }
      ]
    };
    assert.equal(util.findPreviewPart(structure).part, '1.1');
    assert.equal(util.hasAttachments(structure), true);
    assert.equal(util.partKey({ type: 'text/plain' }), '1');
  });

  test('sanitizeHtml strips scripts, handlers and javascript urls', () => {
    const dirty = '<div onclick="x()">a<script>alert(1)</script><a href="javascript:alert(1)">l</a><iframe src="x"></iframe><img src=x onerror=alert(1)></div>';
    const clean = util.sanitizeHtml(dirty);
    assert.ok(!/script|onclick|onerror|javascript:|iframe/i.test(clean), clean);
    assert.ok(clean.includes('<a href="#">l</a>'));
  });
});

describe("Draft round trip and downloads", () => {
  const fs = require('fs');
  const path = require('path');
  const { RISKY, safeName } = require('../src/main/files');

  test('re-saving and sending a draft keeps its attachments, Bcc and threading', async () => {
    const { engine, acc } = await freshEngine();
    const file = path.join(tempDir('sem-att-'), 'quote.pdf');
    fs.writeFileSync(file, '%PDF-1.4 test');
    const firstId = await engine.saveDraft({
      accountId: acc.id,
      to: ['klant@example.com'],
      bcc: ['archief@example.com'],
      subject: 'Re: Quote',
      html: '<p>draft</p>',
      attachments: [{ path: file, filename: 'quote.pdf' }],
      inReplyTo: '<orig@example.com>',
      references: ['<orig@example.com>']
    });
    const draft = await engine.getMessage(firstId);
    assert.equal(draft.attachments.length, 1);
    assert.deepEqual(draft.bcc.map((a) => a.address), ['archief@example.com']);
    assert.equal(draft.inReplyTo, '<orig@example.com>');

    // What the compose window does when a reopened draft is saved again.
    const secondId = await engine.saveDraft({
      accountId: acc.id,
      to: draft.to,
      bcc: draft.bcc,
      subject: draft.subject,
      html: '<p>draft v2</p>',
      forwardId: firstId,
      forwardIndexes: draft.attachments.map((a) => a.index),
      inReplyTo: draft.inReplyTo,
      references: draft.references,
      draftId: firstId
    });
    const second = await engine.getMessage(secondId);
    assert.equal(second.attachments[0].filename, 'quote.pdf');
    assert.equal(engine.listMessages({ scope: acc.id, view: 'drafts' }).filter((m) => m.subject === 'Re: Quote').length, 1);

    await engine.send({
      accountId: acc.id,
      to: ['demo@example.com'],
      bcc: second.bcc,
      subject: second.subject,
      html: '<p>final</p>',
      forwardId: secondId,
      forwardIndexes: second.attachments.map((a) => a.index),
      inReplyTo: second.inReplyTo,
      references: second.references,
      draftId: secondId
    });
    await engine.syncAccount(acc.id);
    const received = engine.listMessages({ scope: acc.id, view: 'inbox' }).find((m) => m.subject === 'Re: Quote');
    const full = await engine.getMessage(received.id);
    assert.equal(full.attachments[0].filename, 'quote.pdf');
    assert.equal(full.inReplyTo, '<orig@example.com>');
    assert.equal(full.bcc.length, 0, 'sent mail does not reveal Bcc');
    assert.ok(!engine.listMessages({ scope: acc.id, view: 'drafts' }).some((m) => m.subject === 'Re: Quote'));
    await engine.close();
  });

  test('attachment names cannot escape the folder or hide an executable', () => {
    assert.equal(safeName('..\\..\\Startup\\x.bat'), '_.._Startup_x.bat');
    assert.ok(!safeName('../../etc/passwd').includes('/'));
    assert.ok(RISKY.test(safeName('factuur.pdf.exe')));
    assert.ok(RISKY.test(safeName('invoice‮fdp.exe')), 'right-to-left override does not hide .exe');
    assert.ok(RISKY.test(safeName('script.js.')), 'trailing dots are stripped');
    assert.ok(RISKY.test(safeName('Snelkoppeling.LNK')));
    for (const suffix of ['sh', 'bash', 'zsh', 'fish', 'ksh', 'csh', 'desktop', 'AppImage', 'run']) {
      assert.ok(RISKY.test(safeName(`invoice.pdf.${suffix}`)), `${suffix} attachments cannot open directly`);
    }
    // macOS: installers, scripts, Terminal settings (which can run a startup command) and location files.
    for (const suffix of ['dmg', 'pkg', 'mpkg', 'command', 'tool', 'terminal', 'scpt', 'scptd', 'applescript', 'workflow', 'app', 'prefPane', 'fileloc', 'inetloc', 'webloc']) {
      assert.ok(RISKY.test(safeName(`invoice.pdf.${suffix}`)), `${suffix} attachments cannot open directly`);
    }
    assert.ok(!RISKY.test(safeName('Contract-confirmation.pdf')));
    assert.equal(safeName(''), 'attachment');
  });
});

describe("Mail links", () => {
  const mailto = require('../src/main/mailto');

  const who = (list) => list.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address));

  test('recipients come from the address part and from to, cc and bcc', () => {
    const m = mailto.parse('mailto:a@example.com,b@example.com?to=c@example.com&cc=d@example.com,e@example.com&bcc=f@example.com');
    assert.deepEqual(who(m.to), ['a@example.com', 'b@example.com', 'c@example.com']);
    assert.deepEqual(who(m.cc), ['d@example.com', 'e@example.com']);
    assert.deepEqual(who(m.bcc), ['f@example.com']);
    assert.deepEqual(who(mailto.parse('mailto:?to=a@example.com&subject=Hello').to), ['a@example.com']);
  });

  test('subject and body are decoded, with a plus kept as a plus', () => {
    const m = mailto.parse('mailto:a@example.com?subject=1+1%3D2%20%E2%82%AC&body=Line%201%0D%0ALine%202');
    assert.equal(m.subject, '1+1=2 €');
    assert.equal(m.body, 'Line 1\nLine 2');
  });

  test('attachments and other fields are ignored, and so is anything that is not a mailto: link', () => {
    const m = mailto.parse('mailto:a@example.com?attach=C:%5Csecret.txt&attachment=x&in-reply-to=%3Cx@y%3E&x-other=1');
    assert.deepEqual(m, { to: [{ name: '', address: 'a@example.com' }], cc: [], bcc: [], subject: '', body: '' });
    assert.deepEqual(mailto.parse('https://example.com/?to=a@example.com'), { to: [], cc: [], bcc: [], subject: '', body: '' });
    assert.deepEqual(mailto.parse('mailto:'), { to: [], cc: [], bcc: [], subject: '', body: '' });
  });
});

describe("PDF text extraction", () => {
  const { pdfText } = require('../src/main/pdftext');
  const { makePdf } = require('./fixtures/make-pdf');

  test('pdfText reads plain, compressed, Type0 and object-stream PDFs, in page order', () => {
    const pages = [['Quarterly report 2026', 'Revenue grew (a lot) by 12%'], ['Second page: café € done']];
    const want = 'Quarterly report 2026\nRevenue grew (a lot) by 12%\n\nSecond page: café € done';
    for (const opts of [{}, { compress: false }, { type0: true }, { objectStream: true }, { type0: true, objectStream: true }]) {
      assert.deepEqual(pdfText(makePdf(pages, opts)), { text: want, pages: 2, truncated: false, partial: false, encrypted: false }, JSON.stringify(opts));
    }
    // Text past maxChars is truncated: there is more of it. Not partial: the reader read the whole PDF.
    const long = pdfText(makePdf([Array(40).fill('A line of text that repeats')]), { maxChars: 100 });
    assert.equal(long.text.length, 100);
    assert.deepEqual([long.truncated, long.partial], [true, false]);

  });
});
