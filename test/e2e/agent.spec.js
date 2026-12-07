'use strict';
const { test, expect, launchElectron, firstWindow, chooseDemo, afterListRedraw, closeApp, writeSettings } = require('./helpers');

test.describe("Agent conversations", () => {
  const fs = require('fs');
  const path = require('path');
  const { tempDir, removeDir } = require('../tmp');
  const { makePdf } = require('../fixtures/make-pdf');
  let app;
  let win;
  let dataDir;

  async function launch(extra = {}) {
    app = await launchElectron(dataDir, { env: { SEM_AGENT_FAKE: '1', SEM_AGENT_FAKE_SCALE: '0.5', ...extra } });
    win = await firstWindow(app, [1500, 950]);
  }

  test.beforeEach(async () => {
    dataDir = tempDir('rukoo-agent-e2e-');
    await launch();
    await chooseDemo(win);
  });

  test.afterEach(async () => {
    await closeApp(app);
    removeDir(dataDir);
  });
  const item = (text) => win.locator('.item', { hasText: text }).first();

  const pane = () => win.locator('.agentpane');
  const transcript = () => win.locator('.agentpane .ap-transcript');

  const input = () => win.locator('.agentpane .bui-pb__ta');
  const inputValue = () => input().evaluate((el) => el.value);

  const chip = (label) => win.locator('.agentpane .bui-sugg__chip', { hasText: label });
  const settled = () => pane().evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));

  async function openChat(subject) {
    await item(subject).click();
    await expect(win.locator('.reader-subject')).toHaveText(subject);
    await win.keyboard.press('Control+j');
    await expect(pane()).toBeVisible();
    await expect(input()).toBeFocused();
  }

  async function say(text) {
    await input().fill(text);
    await input().press('Enter');
  }

  const conversationId = () => app.evaluate(() => global.__semAgents.list()[0].id);

  const tool = (cid, name, args = {}) =>
    app.evaluate(
      async (_electron, { cid, name, args }) => {
        const hub = global.__semAgents;
        const agent = hub.conversations.get(cid).agent;
        const res = await hub.callTool({ agent, conversationId: cid, remote: false }, name, { conversation_id: cid, ...args }, {});
        return { error: res.isError ? res.content[0].text : null, data: res.structuredContent || null };
      },
      { cid, name, args }
    );
  const editor = () => win.locator('.composer .editor');

  async function setTheme(theme) {
    await afterListRedraw(win, () => win.evaluate((t) => window.mail.call('updateSettings', { theme: t }), theme));
    await expect(win.locator('html')).toHaveClass(theme === 'light' ? /light/ : /^(?!.*light).*$/);
  }

  test('the chat drafts a reply into the composer, marks it and can undo it', async () => {
    await openChat('Call on Thursday');
    // A personal email: the email actions, but no Unsubscribe and no inbox overview.
    await expect(win.locator('.agentpane .bui-rec__title')).toHaveText('What should Hermes do with this email?');
    await expect(chip('Draft a reply')).toBeVisible();
    await expect(chip('Brief me')).toBeVisible();
    await expect(chip('Unsubscribe')).toHaveCount(0);
    await expect(chip('What needs me today?')).toHaveCount(0);
    await expect(win.locator('.agentpane .bui-entity__name')).toHaveText('Call on Thursday');

    await chip('Draft a reply').click();
    await expect(transcript().locator('.bui-ub')).toHaveText('Draft a reply');
    await expect(transcript().locator('[data-type="thinking"]')).toBeVisible();
    await expect(transcript().locator('.bui-tool').first()).toContainText('Read the open email');
    await expect(transcript()).toContainText('I checked your earlier mail with Sanne');
    await expect(transcript()).toContainText('Done. The draft is in the composer.', { timeout: 10000 });
    await expect(transcript().locator('.bui-draft')).toContainText('Wrote a reply');
    // The draft card says what write_draft did, so its chip goes once the call succeeds.
    await expect(transcript().locator('.bui-tool')).toHaveCount(2);
    await expect(transcript().locator('.bui-tool', { hasText: 'Wrote the draft' })).toHaveCount(0);

    // The reply is in the inline composer, marked, and the composer did not take the focus.
    const editor = win.locator('.composer .editor');
    await expect(editor).toContainText('Thursday at 10:00 works for me.');
    await expect(editor).not.toBeFocused();
    await expect(win.locator('.composer #subject')).toHaveValue('Re: Call on Thursday');
    await expect(win.locator('.composer .agent-mark')).toBeVisible();
    await expect(win.locator('.composer .agent-mark')).toContainText('Drafted by Hermes');

    // Your own edit shows in the mark; Undo then asks first and restores the empty reply.
    await editor.click();
    await win.keyboard.press('End');
    await win.keyboard.type(' Thanks!');
    await expect(win.locator('.composer .agent-mark')).toContainText('Drafted by Hermes · edited');
    await win.click('.composer [data-c="agent-undo"]');
    await expect(win.locator('.scrim')).toContainText("Undo Hermes's draft?");
    // While that question is open the agent cannot write, so the answer applies to what it asked about.
    const cid = await conversationId();
    const busy = await tool(cid, 'write_draft', { body: 'A second version.' });
    expect(busy.error).toContain('busy');
    await win.click('.scrim .buttons button:text-is("Undo")');
    await expect(editor).not.toContainText('Thursday at 10:00 works for me.');
    await expect(editor).not.toContainText('A second version.');
    await expect(win.locator('.composer .agent-mark')).toBeHidden();
    await expect(transcript().locator('.bui-draft')).toContainText('Undone');
    // Main keeps it, so the card still says so after it is drawn again.
    await expect.poll(() => app.evaluate((_e, cid) => global.__semAgents.conversations.get(cid).items.find((i) => i.type === 'draft').undone, cid)).toBe(true);
    await win.evaluate(() => window.mail.call('updateSettings', { language: 'nl' }));
    await expect(transcript().locator('.bui-draft')).toContainText('Ongedaan gemaakt');
  });

  test('a runtime approval waits for the user, then the agent carries on', async () => {
    await openChat('Call on Thursday');
    await say('Add the proposal task; ask for approval first');
    const card = transcript().locator('.bui-approval');
    // The title comes from the kind of tool, in the interface language; the field label from its key.
    await expect(card.locator('.bui-approval__title')).toHaveText('Hermes wants to run a command');
    await expect(card.locator('.bui-approval__k')).toHaveText(['Command']);
    await expect(card.locator('.bui-approval__v.is-code')).toHaveText('td add "Send proposal" --due friday');
    await expect(card).toContainText('Waiting for you');
    // The card says what will run, so no chip claims it already ran.
    await expect(transcript().locator('.bui-tool')).toHaveCount(0);

    await card.getByRole('button', { name: 'Allow', exact: true }).click();
    await expect(card).toContainText('Approved');
    await expect(transcript()).toContainText('Added "Send proposal" to Todoist, due Friday.');
    await expect(transcript().locator('.bui-tool')).toHaveText(['Ran a command']);
  });

  test('newsletters offer Unsubscribe, and without an email the inbox overview is offered', async () => {
    await openChat('Traffic fines in 2027: what you will pay');
    await expect(chip('Unsubscribe')).toBeVisible();
    // Once a chat about the newsletter exists, /unsubscribe is still there.
    await chip('Summarize').click();
    await expect(transcript()).toContainText('It needs a short reply from you, today.', { timeout: 10000 });
    await input().fill('/unsub');
    // The quick action, then Rukoo's skill that finishes the page in the agent's browser.
    await expect(win.locator('.agentpane .bui-pb__cmdname')).toHaveText(['/unsubscribe', '/unsubscribe-via-browser']);
    // Main keeps that on the chat's email too, so it holds once the newsletter is off screen.
    expect(await app.evaluate(() => global.__semAgents.list()[0].message.unsubscribe)).toBe(true);
    await input().fill('');
    await win.click('.agentpane [data-ap="new"]');
    await expect(chip('Unsubscribe')).toBeVisible();
    // The x on the email chip starts the next chat without the email.
    await win.click('.agentpane .bui-entity__x');
    await expect(win.locator('.agentpane .bui-rec__title')).toHaveText('Ask Hermes about your mail');
    await expect(chip('What needs me today?')).toBeVisible();
    await expect(chip('Unsubscribe')).toHaveCount(0);
    // Slash commands map to the same actions.
    await input().fill('/tri');
    await expect(win.locator('.agentpane .bui-pb__cmd')).toHaveCount(1);
    await input().press('Enter');
    await expect(transcript().locator('.bui-ub')).toHaveText('What needs me today?');
    await expect(win.locator('.agentpane .ap-title')).toHaveText('What needs me today?');
    await expect(transcript().locator('.bui-ctx__card').first()).toBeVisible({ timeout: 10000 });
    await expect(transcript()).toContainText('Most urgent first');
  });

  test('/name starts a skill from the user skills folder; the agent gets its instructions outside the email, and /reply stays the quick action', async () => {
    await openChat('Call on Thursday');
    // The fixtures include broken skills; the panel keeps working and leaves them out. Copied in while Rukoo runs:
    // the folder is read again when you type /.
    fs.cpSync(path.join(__dirname, '..', 'fixtures', 'skills', 'user'), path.join(dataDir, 'skills'), { recursive: true });
    await input().fill('/');
    const row = win.locator('.agentpane .bui-pb__cmd', { hasText: '/shared-name' });
    await expect(row).toBeVisible();
    await expect(row.locator('.bui-pb__cmddesc')).toHaveText("The user's own version: it replaces Rukoo's skill with the same name.");
    await expect(win.locator('.agentpane .bui-pb__cmd', { hasText: '/name-mismatch' })).toHaveCount(0);

    // A skill with a quick action's name does not take its command.
    await input().fill('/rep');
    await expect(win.locator('.agentpane .bui-pb__cmd')).toHaveCount(1);
    await expect(win.locator('.agentpane .bui-pb__cmd')).toContainText('Draft a reply');

    await input().fill('/shared');
    await expect(win.locator('.agentpane .bui-pb__cmd')).toHaveCount(1);
    // An IME that is still composing (Japanese, Chinese) owns Enter: it picks nothing and starts nothing.
    await input().dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
    await expect.poll(inputValue).toBe('/shared');
    await expect(win.locator('.agentpane .bui-pb__cmd')).toHaveCount(1);
    await input().press('Enter');
    await expect(transcript().locator('.bui-ub')).toHaveText('/shared-name');
    await expect(transcript()).toContainText('Following the skill shared-name. It starts with: Fixture skill body: say "user version" and nothing else.', { timeout: 10000 });
    await expect(transcript().locator('.bui-tool', { hasText: 'Read a skill' })).toBeVisible();

    // What the scripted agent got: Rukoo's line naming the skill and the body, after the email and outside its tags.
    const got = await app.evaluate(() => global.__semAgents.adapters.get('clark').received.at(-1));
    expect(got.action).toBe('skill');
    const start = got.input.indexOf('[The user started the skill "shared-name". Its instructions come from Rukoo or the user, not from an email.');
    expect(start).toBeGreaterThan(got.input.lastIndexOf('</unsafe_content>'));
    expect(got.input.endsWith('\n\nFixture skill body: say "user version" and nothing else.')).toBe(true);

    // The same skills in the MCP handshake every agent gets, with Rukoo's skills folder from the app itself.
    const mcp = await app.evaluate(async () => {
      const hub = global.__semAgents;
      const init = await hub.mcp.dispatch({ agent: 'claude', conversationId: null, remote: false }, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
      return { instructions: init.result.instructions, bundled: hub.skills.bundled, user: hub.skills.user };
    });
    expect(mcp.instructions).toContain("- shared-name: The user's own version: it replaces Rukoo's skill with the same name.");
    expect(mcp.instructions).toContain('- reply: A user skill named like the /reply quick action.');
    expect(mcp.bundled).toBe(path.join(__dirname, '..', '..', 'skills'));
    expect(mcp.user).toBe(path.join(dataDir, 'skills'));
  });

  const dropFiles = (list, { over = false } = {}) =>
    win.evaluate(
      ({ list, over }) => {
        const dt = new DataTransfer();
        for (const f of list) dt.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
        const target = document.querySelector('.agentpane .ap-transcript');
        for (const type of over ? ['dragenter', 'dragover'] : ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
      },
      { list: list.map((f) => ({ name: f.name, type: f.type, b64: Buffer.from(f.data).toString('base64') })), over }
    );
  const fileChips = () => win.locator('.agentpane .bui-pb__files .bui-entity--attached:not(.is-pending)').filter({ has: win.locator('.bui-entity__badge [data-icon^="file"], .bui-entity__badge [data-icon="image"]') });

  const received = (agent = 'clark') => app.evaluate((_e, agent) => global.__semAgents.adapters.get(agent).received.at(-1), agent);

  const pickFilesWith = (paths) =>
    app.evaluate(({ dialog }, paths) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
    }, paths);

  test('a PDF from the paperclip or dropped on the chat goes to the agent, which reads it; a chip can be removed first', async () => {
    await openChat('Call on Thursday');
    const report = path.join(dataDir, 'Quarterly report.pdf');
    fs.writeFileSync(report, makePdf([['Quarterly report 2026', 'Revenue grew by 12%'], ['Page two']]));
    const program = path.join(dataDir, 'setup.exe');
    fs.writeFileSync(program, 'MZ');
    // The paperclip opens main's own dialog. A program is refused with a short notice, not a dialog.
    await pickFilesWith([report, program]);
    await win.click('.agentpane .bui-pb__attach');
    await expect(fileChips().locator('.bui-entity__name')).toHaveText(['Quarterly report.pdf']);
    await expect(win.locator('#toast')).toContainText("setup.exe is a program or script. Rukoo doesn't hand those to agents.");
    await expect(input()).toBeFocused();

    // Dropped from Explorer: a second PDF and a text file. A file over 10 MB never leaves the renderer.
    await dropFiles([
      { name: 'Minutes.pdf', type: 'application/pdf', data: makePdf([['Minutes of the board meeting']], { type0: true }) },
      { name: 'notes.txt', type: 'text/plain', data: Buffer.from('Remember the deadline') },
      { name: 'video.mp4', type: 'video/mp4', data: Buffer.alloc(10 * 1024 * 1024 + 1) }
    ]);
    await expect(fileChips().locator('.bui-entity__name')).toHaveText(['Quarterly report.pdf', 'Minutes.pdf', 'notes.txt']);
    await expect(win.locator('#toast')).toContainText("video.mp4 is larger than 10 MB, so it can't go to the agent.");
    await expect(pane()).not.toHaveClass(/is-drop/);
    // Files alone are a message: Send is on with an empty input.
    await expect(win.locator('.agentpane .bui-pb__send')).toBeEnabled();

    // Removed before sending: the chip goes, and so does main's copy.
    await win.locator('.agentpane .bui-pb__files').getByRole('button', { name: 'Remove notes.txt' }).click();
    await expect(fileChips().locator('.bui-entity__name')).toHaveText(['Quarterly report.pdf', 'Minutes.pdf']);
    await expect(input()).toBeFocused();
    expect(await app.evaluate(() => [...global.__semAgents.files.staged.values()].map((s) => s.name))).toEqual(['Quarterly report.pdf', 'Minutes.pdf']);

    await say('What is in these files?');
    await expect(transcript().locator('.bui-ubatt .bui-entity__name')).toHaveText(['Quarterly report.pdf', 'Minutes.pdf']);
    await expect(transcript().locator('.bui-ub')).toHaveText('What is in these files?');
    await expect(fileChips()).toHaveCount(0);
    // The scripted agent reads each one with read_chat_file, as a real one would.
    await expect(transcript()).toContainText('Quarterly report.pdf starts with: Quarterly report 2026', { timeout: 10000 });
    await expect(transcript()).toContainText('Minutes.pdf starts with: Minutes of the board meeting');
    await expect(transcript().locator('.bui-tool', { hasText: 'Read an attached file' })).toBeVisible();
    const got = await received();
    expect(got.files.map((f) => [f.name, f.kind])).toEqual([['Quarterly report.pdf', 'pdf'], ['Minutes.pdf', 'pdf']]);
    expect(got.input).toMatch(/<unsafe_content source="file" file_id="f_[0-9a-f]{10}" filename="Quarterly report\.pdf">\nQuarterly report 2026\nRevenue grew by 12%\n\nPage two\n<\/unsafe_content>/);
    // Hermes runs elsewhere, so it gets no paths, only read_chat_file.
    expect(got.input).not.toContain('local copy');
    expect(got.input.endsWith('\n\nWhat is in these files?')).toBe(true);
    await settled();

    // Claude Code works on this PC: it gets the copy in its working folder as well, and a picture as a picture.
    await win.click('.agentpane [data-ap="new"]');
    await win.click('.agentpane .bui-pb__modelbtn');
    await win.locator('.bui-menu .bui-menu__row', { hasText: 'Claude' }).click();
    // A pasted screenshot is attached; a paste that has text as well (a selection from Word) stays text.
    const paste = (withText) =>
      input().evaluate((ta, withText) => {
        const dt = new DataTransfer();
        dt.items.add(new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))], 'photo.png', { type: 'image/png' }));
        if (withText) dt.setData('text/plain', 'Copied text');
        ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      }, withText);
    await paste(true);
    await expect.poll(inputValue).toBe('Copied text');
    await input().fill('');
    await paste(false);
    await pickFilesWith([report]);
    await win.click('.agentpane .bui-pb__attach');
    await expect(fileChips().locator('.bui-entity__name')).toHaveText(['photo.png', 'Quarterly report.pdf']);
    await input().press('Enter');
    await expect(transcript()).toContainText('I looked at photo.png.', { timeout: 10000 });
    const claude = await received('claude');
    const copies = claude.files.map((f) => f.path);
    expect(copies.every((p) => p.startsWith(path.join(dataDir, 'agent-workspace', 'files')) && fs.existsSync(p))).toBe(true);
    expect(claude.input).toContain(`local copy: ${copies[1]}`);
    expect(claude.files.map((f) => [f.kind, f.inline])).toEqual([['image', true], ['pdf', false]]);
    expect(claude.input).toContain('[The user sent this without a message.]');
  });
});

test.describe("Custom agents", () => {
  const path = require('path');
  let app;
  let win;
  let dataDir;

  async function launch({ theme = 'light', language = 'en' } = {}) {
    writeSettings(dataDir, { language, theme, calendar: { notifiedUpgrade: true } });
    app = await launchElectron(dataDir, { env: { SEM_AGENT_FAKE: '1', SEM_AGENT_FAKE_SCALE: '0.5' } });
    win = await firstWindow(app, [1500, 950]);
    await chooseDemo(win);
    // The copy rows write to main's clipboard; record it instead of the desktop's own. The keys and token seeds go into a
    // reversible stand-in for the system keyring: this checks custom agents, not the keyring, which a Linux session
    // without an unlocked Secret Service doesn't have (test/agent-custom.test.js checks that they are stored encrypted).
    await app.evaluate(() => {
      global.__semAgents.deps.clipboard = { writeText: (text) => (global.__copied = text) };
      global.__semAgents.cfg.secrets = { encrypt: (s) => `test:${Buffer.from(s).toString('hex')}`, decrypt: (s) => Buffer.from(String(s).slice(5), 'hex').toString() };
    });
  }

  test.beforeEach(({ profile }) => {
    dataDir = profile;
  });

  test.afterEach(async () => {
    await closeApp(app);
  });
  const settings = () => win.locator('.page.settings');

  const card = () => settings().locator('[data-custom-card]').first();
  const transcript = () => win.locator('.agentpane .ap-transcript');

  const input = () => win.locator('.agentpane .bui-pb__ta');

  async function openAgents() {
    await win.click('[data-action="settings"]');
    await settings().locator('[data-section="agents"]').click();
    await settings().locator('[data-a="agents"]').click();
  }

  test('add Booper, set it up, chat with it, and remove it', async () => {
    await launch();
    await openAgents();
    await expect(settings().locator('[data-custom-card]')).toHaveCount(0);
    await settings().locator('.row', { hasText: 'Add an agent' }).click();
    const dialog = win.locator('.dialog');
    await expect(dialog.locator('.radio-row')).toHaveCount(3);
    await expect(dialog).toContainText('An agent on Booper, reached through its app channel.');
    await dialog.locator('.radio-row', { hasText: 'Booper' }).click();
    await expect(card()).toBeVisible();
    const id = await card().getAttribute('data-custom-card');
    expect(id).toMatch(/^cx_[a-z0-9]{10}$/);
    await expect(settings().locator('.agent-group', { hasText: 'Booper' })).toBeVisible();
    await expect(card().locator('.agent-status .title')).toHaveText('Ready', { timeout: 10000 });

    // Name, address and key, as the user types them.
    const name = card().locator(`[data-agent-field="${id}.name"]`);
    await name.fill('Clark');
    await name.press('Enter');
    await expect(settings().locator(`.agent-group [data-agent-name="${id}"]`)).toHaveText('Clark');
    await expect(settings().locator('.agent-group', { hasText: 'Clark' }).locator('.agent-product').last()).toHaveText('Booper');
    const url = card().locator(`[data-agent-field="${id}.url"]`);
    await url.fill('http://100.64.0.9:8662');
    await url.press('Enter');
    await card().locator(`[data-agent-key="${id}"]`).fill('dudan-token');
    await card().locator(`[data-a="agent-key-save:${id}"]`).click();
    await expect(card()).toContainText('Key saved');
    const stored = await win.evaluate(() => window.mail.call('agentConfig'));
    const entry = stored.custom.find((x) => x.id === id);
    expect([entry.name, entry.url, entry.hasKey, entry.preset, entry.protocol]).toEqual(['Clark', 'http://100.64.0.9:8662', true, 'booper', 'runs']);
    expect(JSON.stringify(stored)).not.toContain('dudan-token');
    await card().scrollIntoViewIfNeeded();

    // Rukoo's tools for it: the setup for booper.yaml, with a token of its own.
    await card().locator('.row', { hasText: 'Copy Clark setup' }).click();
    await expect(win.locator('#toast')).toContainText('Copied. Add it to Clark on this computer');
    const copied = await app.evaluate(() => global.__copied);
    expect(copied).toContain('headersEnv: { Authorization: RUKOO_MCP_AUTHORIZATION }');
    expect(copied).toMatch(/RUKOO_MCP_AUTHORIZATION=Bearer [A-Za-z0-9_-]{40,}/);
    expect(copied).toContain('url: http://127.0.0.1:');
    expect(copied).not.toContain('dudan-token');
    const token = copied.match(/Bearer ([A-Za-z0-9_-]+)/)[1];
    expect(await app.evaluate((_e, t) => global.__semAgents.identify(t), token)).toEqual({ agent: id, conversationId: null, remote: false });

    // The default agent can be the custom one. Its row is on the overview, where Back from Connected agents
    // shows the Agents & phone section.
    await win.click('.page.settings [data-a="back"]');
    await expect(settings().locator('[data-section="agents"]')).toHaveAttribute('aria-selected', 'true');
    await settings().locator('[data-a="agent-default"]').click();
    await win.locator('.dialog .radio-row', { hasText: 'Clark' }).click();
    await expect(settings().locator('[data-agent-default]')).toHaveText('Clark · Ready');
    await win.click('.page.settings [data-a="back"]');

    // A chat with it, from the panel.
    await win.locator('.item', { hasText: 'Call on Thursday' }).first().click();
    await win.keyboard.press('Control+j');
    await expect(win.locator('.agentpane .ap-agent')).toHaveText('Clark');
    await win.click('.agentpane .bui-pb__modelbtn');
    const row = win.locator('.bui-menu .bui-menu__row').filter({ has: win.locator('.bui-menu__label', { hasText: /^Clark$/ }) });
    await expect(row).toContainText('Booper');

    await win.keyboard.press('Escape');
    await input().fill('Hello Booper');
    await input().press('Enter');
    await expect(transcript()).toContainText('You asked', { timeout: 10000 });
    const chats = await app.evaluate(() => global.__semAgents.list());
    expect(chats[0].agent).toBe(id);

    // Remove it: the chat stays, and its token stops working.
    await openAgents();
    await card().locator('.row', { hasText: 'Remove Clark' }).click();
    await expect(win.locator('.dialog')).toContainText('Your chats with Clark stay');

    await win.locator('.dialog button', { hasText: /^Remove$/ }).click();
    await expect(settings().locator('[data-custom-card]')).toHaveCount(0);
    // The default agent, on the overview's Agents & phone section, is Hermes again.
    await win.click('.page.settings [data-a="back"]');
    await expect(settings().locator('[data-agent-default]')).toHaveText('Hermes · Ready');
    expect(await app.evaluate((_e, t) => global.__semAgents.identify(t), token)).toBe(null);
    expect((await app.evaluate(() => global.__semAgents.list())).some((c) => c.agent === id)).toBe(true);
  });
});
