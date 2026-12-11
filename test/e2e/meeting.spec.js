'use strict';
const { test, expect, launchElectron, chooseDemo, setTheme, closeApp, firstWindow } = require('./helpers');

test.describe("Recording, transcripts and playback", () => {
  const fs = require('fs');
  const path = require('path');
  const zlib = require('zlib');
  const { startVoiceServer } = require('../fixtures/voice-server');

  const CAN_HIDE = process.platform === 'win32' || process.platform === 'darwin';
  let app;
  let win;
  let dataDir;
  let voice;

  async function launch(size = [1500, 950]) {
    // Media links live 4 s instead of 5 minutes, so a test sees one expire.
    app = await launchElectron(dataDir, {
      env: { SEM_AGENT_FAKE: '1', SEM_AGENT_FAKE_SCALE: '0.5', SEM_MEDIA_LINK_TTL_MS: '4000', RUKOO_VOICE_BRIDGE: undefined }
    });
    win = await app.firstWindow();
    await expect.poll(() => app.evaluate(() => Boolean(global.__semVoice))).toBe(true);
    await setSize(...size);
  }

  const setSize = (w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h]);
  const connected = () => app.evaluate(() => global.__semVoice.connected);

  const isProtected = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isContentProtected()));
  const askedProtection = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => (typeof w.__askedProtection === 'boolean' ? w.__askedProtection : null)));

  const watchProtection = () =>
    app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) {
        const set = w.setContentProtection.bind(w);
        w.setContentProtection = (on) => {
          w.__askedProtection = on;
          return set(on);
        };
      }
    });

  const CRC = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });

  function crc32(buf) {
    let c = 0xffffffff;
    for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function png(width, height, paint) {
    const stride = width * 3 + 1;
    const raw = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) raw.set(paint(x, y), y * stride + 1 + x * 3);
    const chunk = (type, data) => {
      const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
      const out = Buffer.alloc(body.length + 8);
      out.writeUInt32BE(data.length, 0);
      body.copy(out, 4);
      out.writeUInt32BE(crc32(body), body.length + 4);
      return out;
    };
    const head = Buffer.alloc(13);
    head.writeUInt32BE(width, 0);
    head.writeUInt32BE(height, 4);
    head[8] = 8;
    head[9] = 2;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
  }

  function slide([r, g, b], bars) {
    const inside = (x, y, x0, y0, x1, y1) => x >= x0 && x < x1 && y >= y0 && y < y1;
    return png(480, 270, (x, y) => {
      if (y < 48) return [r, g, b];
      if (inside(x, y, 32, 78, 290, 90) || inside(x, y, 32, 108, 250, 120) || inside(x, y, 32, 138, 270, 150)) return [96, 102, 116];
      for (let i = 0; i < bars.length; i++) if (inside(x, y, 320 + i * 34, 230 - bars[i], 344 + i * 34, 230)) return [r, g, b];
      if (inside(x, y, 312, 230, 456, 232)) return [190, 194, 204];
      return [250, 250, 252];
    });
  }

  const SLIDES = [slide([52, 92, 196], [40, 70, 110, 150]), slide([24, 140, 104], [120, 90, 60, 100]), slide([196, 98, 40], [60, 140, 80, 120])];

  function voiceHandlers(v) {
    v.handlers['screen.get'] = function (args) {
      const started = this.events.find((e) => e.event === 'meeting.started' && e.meeting === args.meeting)?.data;
      const mode = this.events.filter((e) => e.event === 'mark' && e.meeting === args.meeting && e.data.kind === 'screen_mode').at(-1)?.data.label || started?.screen || 'off';
      return { screen: mode, state: mode === 'off' ? 'off' : 'recording', frames: mode !== 'off', video: mode === 'video', monitor: 'demo', monitors: [{ id: 'demo', name: 'Demo monitor', width: 1920, height: 1080, primary: true }] };
    };
    v.handlers['screen.set'] = function (args) {
      const at = this.events.filter((e) => e.meeting === args.meeting).reduce((at, e) => Math.max(at, e.data.at || e.data.end || 0), 0) + 1000;
      this.append('mark', args.meeting, { id: `screen-mode-${at}`, kind: 'screen_mode', at, until: null, track: 'screen', detail: 'user', label: args.screen });
      return { screen: args.screen };
    };
    v.handlers['meeting.pause'] = function (args) {
      if (this.status.recording !== args.meeting) return { error: { code: 'not_recording', message: 'Not recording.' } };
      this.append('meeting.state', args.meeting, { state: 'paused', at: 5000 });
      return {};
    };
    v.handlers['meeting.resume'] = function (args) {
      if (this.status.recording !== args.meeting) return { error: { code: 'not_recording', message: 'Not recording.' } };
      this.append('meeting.state', args.meeting, { state: 'recording', at: 6000 });
      return {};
    };
    // The frame at or before at, as Voice answers frame.get, with a demo slide for its image.
    v.handlers['frame.get'] = function (args) {
      const frames = this.events.filter((e) => e.event === 'frame' && e.meeting === args.meeting).map((e) => e.data);
      const f = frames.filter((x) => x.at <= args.at).sort((a, b) => b.at - a.at)[0];
      if (!f) return { error: { code: 'not_found', message: 'No frame at or before that time.' } };
      const n = frames.sort((a, b) => a.at - b.at).indexOf(f);
      return { frame: f, image: { type: 'image/png', data: SLIDES[n % SLIDES.length] } };
    };
  }

  test.beforeEach(async ({ profile }) => {
    dataDir = profile;
    voice = await startVoiceServer({ file: path.join(dataDir, 'voice-bridge.json') });
    voiceHandlers(voice);
    voice.writeDiscovery();
    await launch();
    await chooseDemo(win);
    await expect.poll(connected, { timeout: 10000 }).toBe(true);
  });

  test.afterEach(async () => {
    await closeApp(app);
    await voice.close();
  });
  const pid = (track, start) => `${track}-${String(start).padStart(9, '0')}`;

  const MIC = { id: 'mic', track: 'mic', label: 'You' };
  const CALL_1 = { id: 'call-1', track: 'call', label: 'Speaker 1' };

  function voiceStarts({ title = '', startedAt = Date.now(), context = null, screen = 'off', speakers = [MIC, CALL_1] } = {}) {
    const id = voice.meetingId();
    voice.append('meeting.started', id, { title, startedAt, tracks: ['mic', 'call'], screen, startedBy: 'voice', context });
    voice.append('meeting.state', id, { state: 'recording', at: 0 });
    // A status keeps the fields it had, the speaker labelling among them, as Voice's does.
    voice.append('status', null, { ...voice.status, recording: id, dictating: false });
    for (const s of speakers) voice.append('speaker', id, s);
    return id;
  }

  function say(id, track, start, text, { push = true, ...more } = {}) {
    return voice.append('passage', id, { id: pid(track, start), track, speaker: track === 'mic' ? 'mic' : 'call-1', start, end: start + 3000, text, revision: 1, dictation: false, language: 'en', ...more }, { push });
  }

  function standupAt(now = new Date()) {
    const d = new Date(now);
    d.setHours(9, 30, 0, 0);
    const weekday = (x) => x.getDay() >= 1 && x.getDay() <= 5;
    if (!(weekday(d) && now.getHours() < 15)) {
      do d.setDate(d.getDate() + 1);
      while (!weekday(d));
    }
    return d.getTime();
  }

  const view = () => win.locator('.meeting');
  const rows = () => win.locator('.meeting .mt-transcript .mt-passage');

  const menu = () => win.locator('.menu');
  const indicator = () => win.locator('.titlebar [data-meeting-indicator]');

  async function openMeetings() {
    await win.keyboard.press('Control+3');
    await expect(view()).toBeVisible();
    await expect(win.locator('[data-mode="meeting"]')).toHaveAttribute('aria-selected', 'true');
  }

  async function setLanguage(language) {
    await win.evaluate((l) => window.mail.call('updateSettings', { language: l }), language);
    await expect(win.locator('html')).toHaveAttribute('lang', language);
    await expect(win.locator('.mode-rail [data-mode="mail"] .mode-label')).toHaveText(language === 'nl' ? 'E-mail' : 'Mail');
  }

  for (const screen of ['frames', 'video']) {
    test('a ' + screen + ' recording shows the screen at the matching transcript time', async () => {
      const id = voiceStarts({ title: 'Roadmap', screen });
      say(id, 'call', 1000, 'Here is the launch date.');
      voice.append('frame', id, { id: 'f-000004000', at: 4000, width: 1920, height: 1080, text: 'Roadmap\nLaunch in September' });
      await openMeetings();
      await expect(rows()).toContainText('Here is the launch date.');
      const frame = view().locator('.mt-frame[data-id="f-000004000"]');
      await expect(frame.locator('.mt-shot img')).toHaveAttribute('src', /^data:image\/png;base64,/);
      await frame.locator('.mt-frame-toggle').click();
      await expect(frame.locator('.mt-frame-full')).toHaveText('Launch in September');
      expect(voice.commands.some(c => c.command === 'frame.get' && c.args.at === 4000)).toBe(true);
    });
  }

  test('typed note lines and formatted link labels survive saving, view changes and restart', async () => {
    test.setTimeout(120000);
    const id = voiceStarts({ title: 'Notes preservation' });
    say(id, 'call', 1000, 'Please keep each decision on its own line.');
    await openMeetings();
    const notes = () => view().locator('.mt-notes-input');
    await notes().fill('First decision');
    await notes().press('End');
    await notes().press('Enter');
    await win.keyboard.type('Second decision');
    await notes().blur();
    await expect(view().locator('.mt-notes-status')).toHaveText('Saved');
    await expect.poll(() => app.evaluate((_e, id) => global.__semVoice.get(id).notes.text, id)).toBe('First decision\nSecond decision');
    await notes().evaluate((el) => {
      el.insertAdjacentHTML('beforeend', '<div><a href="https://example.com"><code>plan</code> * [review]</a></div><div><u>Keep * and [brackets]</u></div>');
      el.dispatchEvent(new InputEvent('input', { bubbles: true }));
    });
    await expect(view().locator('.mt-notes-status')).toHaveText('Saved');
    const stored = await app.evaluate((_e, id) => global.__semVoice.get(id).notes.text, id);
    for (const language of ['en', 'nl']) for (const theme of ['dark', 'light']) {
      await setLanguage(language);
      await setTheme(win, theme);
      await expect(notes().locator('a')).toHaveText('plan * [review]');
      await expect(notes().locator('a code')).toHaveText('plan');
      await expect(notes().locator('u')).toHaveText('Keep * and [brackets]');
    }
    await closeApp(app);
    await launch();
    await expect(view().locator('.mt-title')).toHaveText('Notes preservation');
    expect(await notes().innerText()).toContain('First decision\nSecond decision');
    await expect(notes().locator('a')).toHaveText('plan * [review]');
    await expect(notes().locator('u')).toHaveText('Keep * and [brackets]');
    expect(await app.evaluate((_e, id) => global.__semVoice.get(id).notes.text, id)).toBe(stored);
  });

  test('records the Stand-up from its card: Rukoo hides first, the transcript streams in, and Stop ends it', async () => {
    // The card offers recording from 15 minutes before an event until it ends, so the window's clock is set to five
    // minutes before the Stand-up. Voice's clock follows it, so the meeting's own clock reads right.
    const standup = standupAt();
    const offset = standup - 5 * 60 * 1000 - Date.now();
    await win.clock.install({ time: new Date(standup - 5 * 60 * 1000) });
    voice.handlers['meeting.start'] = function (args) {
      const id = this.meetingId();
      this.append('meeting.started', id, { title: args.title || '', startedAt: Date.now() + offset, tracks: ['mic', 'call'], screen: 'off', startedBy: 'rukoo', context: args.context || null });
      this.append('meeting.state', id, { state: 'recording', at: 0 });
      this.append('status', null, { recording: id, dictating: false });
      return { meeting: id };
    };
    voice.handlers['meeting.stop'] = function (args) {
      if (this.status.recording !== args.meeting) return { error: { code: 'not_recording', message: 'Not recording.' } };
      this.append('meeting.state', args.meeting, { state: 'processing', at: 15000, endedAt: Date.now() + offset, reason: 'rukoo' });
      this.append('status', null, { recording: null, dictating: false });
      return {};
    };
    // Every window's protection, at the moment Rukoo sends meeting.start.
    await app.evaluate(({ BrowserWindow }) => {
      const v = global.__semVoice;
      const command = v.bridge.command.bind(v.bridge);
      global.__protectedAtStart = null;
      v.bridge.command = (name, args) => {
        if (name === 'meeting.start') global.__protectedAtStart = BrowserWindow.getAllWindows().map((w) => w.isContentProtected());
        return command(name, args);
      };
    });
    await watchProtection();

    await win.keyboard.press('Control+2');
    await win.locator('[data-cal-view="day"]').click();
    await win.locator('[data-cal="today"]').click();
    await win.locator('.calendar [data-ev]', { hasText: 'Stand-up' }).first().click();
    const card = win.locator('.cal-pop');
    await expect(card.locator('h2')).toHaveText('Stand-up');
    await expect(card.locator('[data-pop="record"]')).toHaveText('Record with Rukoo Voice');

    await card.locator('[data-pop="record"]').click();

    // The meeting opens in its own mode, with the event linked and the guests to name the call after.
    await expect(win.locator('[data-mode="meeting"]')).toHaveAttribute('aria-selected', 'true');
    await expect(view().locator('.mt-title')).toHaveText('Stand-up');
    await expect(view().locator('.mt-state')).toHaveText('Recording');
    await expect(view().locator('.mt-event-title')).toHaveText('Stand-up');
    const start = voice.commands.find((c) => c.command === 'meeting.start');
    expect(start.args.title).toBe('Stand-up');
    expect(start.args.context.calendarEvent).toMatch(/standup/);
    if (CAN_HIDE) {
      expect(await app.evaluate(() => global.__protectedAtStart)).toEqual([true]);
      expect(await isProtected()).toEqual([true]);
      await expect(view().locator('.mt-hidden')).toBeVisible();
    }
    await expect(indicator()).toBeVisible();
    await expect(indicator().locator('.rec-time')).toHaveText(/^\d:\d\d$/);
    // The clock is in the tooltip as well, for the smallest title bar, which leaves it out of the button.
    await expect(indicator()).toHaveAttribute('title', /\n\d:\d\d(\n|$)/);
    const id = start && voice.status.recording;

    // Passages arrive while Voice records, in time order, with the voice's name once per stretch.
    voice.append('speaker', id, { id: 'mic', track: 'mic', label: 'You' });
    voice.append('speaker', id, { id: 'call-1', track: 'call', label: 'Speaker 1' });
    say(id, 'call', 2000, 'Morning all. Quick round: what did everyone do yesterday?');
    await expect(rows()).toHaveCount(1);
    await expect(rows().first().locator('.mt-name')).toHaveText('Speaker 1');
    say(id, 'mic', 6000, 'I finished the pricing page and sent it to Joris.');
    say(id, 'call', 10000, 'Thanks. Joris, can you review it before lunch?');
    say(id, 'call', 13500, 'Sure, I will have comments by twelve.');
    await expect(rows()).toHaveCount(4);
    await expect(rows().nth(1).locator('.mt-name')).toHaveText('You');
    await expect(rows().nth(3)).toHaveClass(/cont/);
    // A later revision replaces the passage in place.
    say(id, 'call', 2000, 'Morning, all. Quick round: what did everyone do yesterday?', { revision: 2 });
    await expect(rows().first().locator('.mt-text')).toHaveText('Morning, all. Quick round: what did everyone do yesterday?');
    await expect(rows()).toHaveCount(4);
    await expect(view().locator('.mt-live')).toHaveText('Listening…');

    // The indicator shows in Mail too, and brings the meeting back.
    await win.keyboard.press('Control+1');
    await expect(view()).toBeHidden();
    await expect(indicator()).toBeVisible();
    await indicator().click();
    await expect(view().locator('.mt-title')).toHaveText('Stand-up');

    // Pause and Resume, then Stop in two steps.
    await view().locator('[data-mt="pause"]').click();
    await expect(view().locator('.mt-state')).toHaveText('Paused');
    await expect(indicator()).toHaveClass(/is-paused/);
    await view().locator('[data-mt="resume"]').click();
    await expect(view().locator('.mt-state')).toHaveText('Recording');
    await view().locator('[data-mt="stop"]').click();
    await expect(view().locator('[data-mt="stop"]')).toHaveText('Stop recording?');
    expect(voice.commands.some((c) => c.command === 'meeting.stop')).toBe(false);
    await view().locator('[data-mt="stop"]').click();
    await expect(view().locator('.mt-state')).toHaveText('Finishing the transcript');
    expect(voice.commands.find((c) => c.command === 'meeting.stop').args.meeting).toBe(id);
    await expect(indicator()).toBeHidden();
    // Rukoo asks every window to show in recordings again. A Mac may keep the window hidden anyway: on macOS 27.2.1
    // isContentProtected() still returned true after the stop (#327), and Rukoo Voice leaves Rukoo out of its
    // recordings on a Mac whatever the setting (#329). So on a Mac the test checks what Rukoo asked; on Windows, what
    // the window took.
    if (process.platform === 'darwin') await expect.poll(askedProtection).toEqual([false]);
    else if (CAN_HIDE) await expect.poll(isProtected).toEqual([false]);
    voice.append('meeting.state', id, { state: 'done', at: 16000, endedAt: Date.now() + offset });
    await expect(view().locator('.mt-state')).toHaveCount(0);
    await expect(view().locator('[data-mt="stop"]')).toHaveCount(0);
  });

  test('records with a screen choice from the Stand-up card, and the header says what Voice records of the screen', async () => {
    const standup = standupAt();
    await win.clock.install({ time: new Date(standup - 5 * 60 * 1000) });
    // Every window's protection, at the moment Rukoo sends meeting.start.
    await app.evaluate(({ BrowserWindow }) => {
      const v = global.__semVoice;
      const command = v.bridge.command.bind(v.bridge);
      global.__protectedAtStart = null;
      v.bridge.command = (name, args, opts) => {
        if (name === 'meeting.start') global.__protectedAtStart = BrowserWindow.getAllWindows().map((w) => w.isContentProtected());
        return command(name, args, opts);
      };
    });
    await win.keyboard.press('Control+2');
    await win.locator('[data-cal-view="day"]').click();
    await win.locator('[data-cal="today"]').click();
    await win.locator('.calendar [data-ev]', { hasText: 'Stand-up' }).first().click();
    const card = win.locator('.cal-pop');
    await expect(card.locator('[data-pop="record"]')).toHaveText('Record with Rukoo Voice');
    await card.locator('[data-pop="record-menu"]').click();
    // Voice didn't say what its own setting is, so the first choice names no mode.
    await expect(menu().locator('.menu-heading')).toHaveText('Choose what to record');
    await expect(menu().locator('button')).toHaveText(["Voice's default", 'Audio only', 'Audio and screen frames', 'Audio and screen video']);
    await expect(card).toBeVisible();

    await menu().locator('button', { hasText: 'Audio and screen frames' }).click();
    await expect(card).toBeHidden();

    await expect(win.locator('[data-mode="meeting"]')).toHaveAttribute('aria-selected', 'true');
    await expect(view().locator('.mt-title')).toHaveText('Stand-up');
    const start = voice.commands.find((c) => c.command === 'meeting.start');
    expect(start.args.screen).toBe('frames');
    expect(start.args.context.calendarEvent).toMatch(/standup/);
    if (CAN_HIDE) expect(await app.evaluate(() => global.__protectedAtStart)).toEqual([true]);
    await expect(view().locator('.mt-screen')).toHaveText('Screen: frames');
    await expect(view().locator('[data-mt="screen"]')).toBeVisible();
    // Hidden from capture, Rukoo can't show in the frames.
    await expect(view().locator('.mt-visible')).toHaveCount(0);
  });

  test('lines that arrive while Calendar is open show when the meeting view comes back', async () => {
    const id = voiceStarts({ title: 'Planning' });
    await openMeetings();
    await expect(view().locator('.mt-title')).toHaveText('Planning');
    say(id, 'call', 2000, 'Shall we go through the roadmap?');
    await expect(rows()).toHaveCount(1);

    await win.keyboard.press('Control+2');
    await expect(view()).toBeHidden();
    say(id, 'mic', 6000, 'Yes, the export comes first.');
    say(id, 'call', 10000, 'Then billing in March.');
    voice.append('meeting.state', id, { state: 'processing', at: 14000, endedAt: Date.now(), reason: 'user' });
    voice.append('status', null, { recording: null, dictating: false });
    await expect(indicator()).toBeHidden();
    await expect.poll(() => app.evaluate((_, id) => {
      const v = global.__semVoice;
      const m = v.store.meeting(id);
      return Boolean(m && m.passages.length === 3 && m.meeting.state === 'processing' && !v.deltaTimer);
    }, id)).toBe(true);
    await win.evaluate(() => window.mail.call('voiceState'));

    await win.keyboard.press('Control+3');
    await expect(rows()).toHaveCount(3);
    await expect(rows().nth(1).locator('.mt-text')).toHaveText('Yes, the export comes first.');
    await expect(rows().nth(2).locator('.mt-text')).toHaveText('Then billing in March.');
    await expect(view().locator('.mt-live')).toHaveText('Rukoo Voice is finishing the transcript…');

    say(id, 'mic', 13000, 'Agreed.');
    await expect(rows()).toHaveCount(4);
    await expect(rows().nth(3).locator('.mt-text')).toHaveText('Agreed.');

    await win.keyboard.press('Control+2');
    await expect(view()).toBeHidden();
    say(id, 'call', 16000, 'Sending the recap now.');
    const desktop = 'b'.repeat(32);
    voice.append('meeting.data', id, { writer: 'a'.repeat(32), data: { v: 1, device: desktop, name: 'Desktop', fields: { notes: { v: 'Follow up Friday.', at: Date.now() + 1000, by: desktop, base: 0 } } } });
    await expect.poll(() => app.evaluate((_, id) => {
      const v = global.__semVoice;
      const m = v.store.meeting(id);
      return Boolean(m && m.passages.length === 5 && m.notes?.text === 'Follow up Friday.' && !v.deltaTimer);
    }, id)).toBe(true);
    await win.evaluate(() => window.mail.call('voiceState'));
    await win.evaluate(() => window.mail.call('voiceState'));
    await win.keyboard.press('Control+3');
    await expect(rows()).toHaveCount(5);
    await expect(rows().nth(4).locator('.mt-text')).toHaveText('Sending the recap now.');
    await expect(view().locator('.mt-notes-input')).toHaveText('Follow up Friday.');
  });

  test('a failed transcript is transcribed again from the header or the sidebar menu, and Voice says when it cannot', async () => {
    const id = voiceStarts({ title: 'Model mix-up' });
    say(id, 'call', 1000, 'Shall we look at the roadmap first?');
    const reason = 'API error 400: Invalid model: voxtral-small-latest';
    voice.append('meeting.state', id, { state: 'failed', at: 5000, endedAt: Date.now(), reason });
    voice.append('status', null, { recording: null, dictating: false });
    await openMeetings();
    const state = () => view().locator('.mt-head .mt-state');
    const retry = () => view().locator('[data-mt="retry"]');
    await expect(state()).toHaveText('Transcript incomplete');
    await expect(state()).toHaveAttribute('title', reason);
    await expect(retry()).toHaveText('Transcribe again');
    for (const theme of ['dark', 'light']) {
      for (const language of ['en', 'nl']) {
        await setTheme(win, theme);
        await setLanguage(language);
        if (language === 'nl') await expect(retry()).toHaveText('Opnieuw uitschrijven');
      }
    }
    await setLanguage('en');
    await setTheme(win, 'dark');
    await setSize(760, 900);
    await expect(retry()).toBeVisible();
    await setSize(1500, 950);

    const refusals = [
      [{ code: 'unknown_command', message: 'meeting.retry' }, 'Update Rukoo Voice to transcribe a meeting again.'],
      [{ code: 'not_available', message: 'gone', reason: 'audio' }, "The audio of this meeting is no longer on this computer, so Rukoo Voice can't transcribe it again."],
      [{ code: 'not_available', message: 'consent', reason: 'settings' }, "Rukoo Voice can't transcribe now. Check Meetings › Transcription in Rukoo Voice's Settings."],
      [{ code: 'busy', message: 'diarizing', meeting: id }, "Rukoo Voice is still busy with this meeting, for example identifying its speakers. Transcribe it again once that's done."]
    ];
    for (const [error, text] of refusals) {
      voice.handlers['meeting.retry'] = () => ({ error });
      await retry().click();
      await expect(win.locator('#toast')).toHaveText(text);
      await expect(state()).toHaveText('Transcript incomplete');
    }
    delete voice.handlers['meeting.retry'];
    await retry().click();
    await expect(state()).toHaveText('Finishing the transcript');
    await expect(retry()).toHaveCount(0);
    await expect(state()).toHaveCount(0);
    expect(voice.commands.filter((c) => c.command === 'meeting.retry').map((c) => c.args)).toEqual(Array(5).fill({ meeting: id }));

    const other = voiceStarts({ title: 'Second try' });
    voice.append('meeting.state', other, { state: 'failed', at: 3000, endedAt: Date.now(), reason });
    voice.append('status', null, { recording: null, dictating: false });
    await win.locator('.sidebar [data-mt-open]', { hasText: 'Model mix-up' }).click({ button: 'right' });
    await expect(menu().getByText('Transcribe again')).toHaveCount(0);
    await win.keyboard.press('Escape');
    await closeApp(app);
    await launch();
    await expect.poll(connected).toBe(true);
    await openMeetings();
    await win.locator('.sidebar [data-mt-open]', { hasText: 'Second try' }).click();
    await expect(state()).toHaveText('Transcript incomplete');
    await win.locator('.sidebar [data-mt-open]', { hasText: 'Second try' }).click({ button: 'right' });
    await menu().getByText('Transcribe again', { exact: true }).click();
    await expect(state()).toHaveText('Finishing the transcript');
    await expect(state()).toHaveCount(0);
  });

  if (process.platform === 'darwin') test('a silent call mark says where to switch System Audio Recording back on', async () => {
    const id = voiceStarts({ title: 'Silent call' });
    say(id, 'mic', 500, 'Can you hear me?');
    voice.append('mark', id, { id: 'silent-call-30', kind: 'silent', at: 30, until: null, track: 'call', detail: null, label: null });
    await openMeetings();
    await expect(view().locator('.mt-mark.is-silent .mt-line')).toHaveText(
      'Call audio: no sound from here while another app had its audio output open. If people were talking, macOS may not have let Rukoo Voice record it: check that Rukoo Voice is switched on under System Settings › Privacy & Security › Screen & System Audio Recording › System Audio Recording Only.'
    );
    await expect(view().locator('.mt-mark.is-silent svg')).toHaveCount(1);

    await setLanguage('nl');
    await setTheme(win, 'dark');
    await expect(view().locator('.mt-mark.is-silent .mt-line')).toHaveText(/^Gespreksaudio: vanaf hier geen geluid/);
  });

  test('folding the sidebar leaves one rail and Expand or the Meet tab brings the meetings back, header menu omits rename, and speaker actions match people scale', async () => {
    const id = voiceStarts({ title: 'Design review', tracks: ['mic', 'call'] });
    say(id, 'mic', 1000, 'Let us check the layout.');
    say(id, 'call', 2000, 'Looks much cleaner.');
    voice.append('meeting.state', id, { state: 'done', at: 5000, endedAt: Date.now() });
    const olderAt = new Date(2025, 6, 9, 9, 0, 0, 0).getTime();
    const olderId = voiceStarts({ title: 'July archive', startedAt: olderAt });
    voice.append('meeting.state', olderId, { state: 'done', at: 5000, endedAt: olderAt + 60000 });
    voice.append('status', null, { recording: null, dictating: false, diarization: { provider: 'nemotron', model: 'nemotron-3-diarization', ready: true } });
    await openMeetings();

    await expect(view().locator('[data-mt="rename"]')).toBeVisible();
    await view().locator('[data-mt="more"]').click();
    await expect(menu().getByText('Rename meeting')).toHaveCount(0);
    await expect(menu().getByText('Delete meeting')).toBeVisible();
    await win.keyboard.press('Escape');

    await win.locator('.sidebar [data-mt-open]', { hasText: 'Design review' }).click({ button: 'right' });
    await expect(menu().getByText('Rename meeting')).toBeVisible();
    await win.keyboard.press('Escape');

    const sizes = await win.evaluate(() => {
      const style = (sel) => getComputedStyle(document.querySelector(sel));
      return {
        personName: parseFloat(style('.mt-person-name').fontSize),
        personSub: parseFloat(style('.mt-person-sub').fontSize),
        personLh: style('.mt-person-text').lineHeight,
        actionLabel: parseFloat(style('.mt-callrow .mt-split-label').fontSize),
        actionHint: parseFloat(style('.mt-callrow .mt-split-hint').fontSize),
        actionLh: style('.mt-callrow .mt-split-text').lineHeight
      };
    });
    expect(sizes.actionLabel).toBe(sizes.personName);
    expect(sizes.actionHint).toBe(sizes.personSub);
    expect(sizes.actionLh).toBe(sizes.personLh);

    // Folding the sidebar leaves the nav card's rail: the meetings go with the sidebar, while the sections and Expand
    // stay, and the workspace card starts 8px after the nav card.
    const side = win.locator('.sidebar');
    const expand = win.locator('.mode-rail [data-action="collapse"]');
    await expect(side.locator('.sidebar-title')).toHaveText('Meet');
    await expect(expand).toHaveCount(0);
    await side.locator('.sidebar-head [data-action="collapse"]').click();
    await expect(win.locator('.shell')).toHaveClass(/collapsed/);
    await expect(side).toBeHidden();
    await expect(win.locator('.mt-record-btn')).toBeHidden();
    await expect(win.locator('.mode-rail [data-mode="meeting"]')).toHaveAttribute('aria-selected', 'true');
    await expect(expand).toBeVisible();
    const nav = win.locator('.nav-shell');
    await expect.poll(async () => Math.round((await nav.boundingBox()).width)).toBe(60);
    const railBox = await nav.boundingBox();
    expect(Math.round((await win.locator('.workspace').boundingBox()).x)).toBe(Math.round(railBox.x + railBox.width + 8));
    // No meeting icons remain to point at, so no meeting popover.
    await win.mouse.move(railBox.x + railBox.width + 20, 300);
    await expect(win.locator('.mt-rail-pop')).toBeHidden();

    // Expand brings the meetings back, and so does the Meet tab once the sidebar is folded again.
    await expand.click();
    await expect(side).toBeVisible();
    await expect(win.locator('.shell')).not.toHaveClass(/collapsed/);
    await expect(side.locator('.mt-nav[data-mt-open]', { hasText: 'Design review' })).toBeVisible();
    await expect(side.locator('.mt-record-btn span')).toHaveText('Record a meeting');
    await side.locator('.sidebar-head [data-action="collapse"]').click();
    await expect(side).toBeHidden();
    await win.locator('.mode-rail [data-mode="meeting"]').click();
    await expect(side).toBeVisible();
    await expect(side.locator('.mt-nav[data-mt-open="' + olderId + '"]')).toBeVisible();
  });
});

test.describe("Sharing a meeting bucket", () => {
  const fs = require('fs');
  const path = require('path');
  const { tempDir } = require('../tmp');
  const { startAccountServer } = require('../fixtures/account-server');
  const { startVoiceServer } = require('../fixtures/voice-server');
  const { AccountService } = require('../../src/main/account');

  const PASSWORD = 'a long enough password';

  const EMAIL = 'share@example.com';

  const BUCKET = {
    service: 'other',
    endpoint: 'https://s3.example.com',
    region: 'us-east-1',
    bucket: 'team-meetings',
    prefix: 'voice',
    accessKeyId: 'EXAMPLEKEYID',
    urlStyle: 'path',
    retention: 'keep',
    secret: 'example-secret-0123',
    key: 'RKV1-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE-FFFFF-GGGGG-HHHHH-JJJJJ-KKKKK-MMMMM'
  };
  const plain = { encrypt: (s) => `plain:${Buffer.from(s).toString('base64')}`, decrypt: (s) => Buffer.from(String(s).slice(6), 'base64').toString() };
  let app;
  let win;
  let dataDir;
  let server;
  let voice;
  let other;

  test.beforeEach(async ({ profile }) => {
    server = await startAccountServer();
    dataDir = profile;
    voice = await startVoiceServer({ file: path.join(dataDir, 'voice-bridge.json') });
    voice.writeDiscovery();
    app = await launchElectron(dataDir, { keyring: true, env: { RUKOO_ACCOUNT_SERVER: server.url, RUKOO_VOICE_BRIDGE: undefined } });
    win = await firstWindow(app, [1400, 950]);
    await chooseDemo(win);
    await expect.poll(() => app.evaluate(() => global.__semVoice.connected), { timeout: 10000 }).toBe(true);
    other = null;
  });

  test.afterEach(async () => {
    await closeApp(app);
    if (other) other.close();
    await voice.close();
    await server.close();
  });
  const page = () => win.locator('.page.settings');

  const pane = () => page().locator('[data-pane="meetings"]');
  const shareSwitch = () => pane().locator('[data-a="mtset-share"]');

  async function openMeetingSettings() {
    await win.click('[data-action="settings"]');
    await expect(page().locator('h1')).toHaveText('Settings');
    await page().locator('[data-section="meetings"]').click();
    await expect(page().locator('[data-section="meetings"]')).toHaveAttribute('aria-selected', 'true');
    await expect(pane()).toBeVisible();
  }

  function otherComputer() {
    other = new AccountService({ dataDir: tempDir('rukoo-share-other-'), secrets: plain, defaultServer: server.url, deviceName: 'Desk', platform: 'linux' }).init();
    return other;
  }

  const signUpHere = () => app.evaluate((_, a) => global.__semAccount.signUp(a).then(() => true), { email: EMAIL, password: PASSWORD });
  const syncHere = () => app.evaluate(() => global.__semAccount.sync().then(() => true));

  const recordHere = () => app.evaluate(() => global.__semAccount.getSealed('voicesync', 'bucket') || null);

  test('without an account the section points to Rukoo Voice; signed in, the switch shares the bucket and turning it off removes it', async () => {
    voice.syncSettings = { ...BUCKET };
    await openMeetingSettings();
    await expect(pane()).toContainText('Your other computers');
    await expect(pane()).toContainText("open Rukoo Voice's Settings > Storage there");
    await expect(shareSwitch()).toHaveCount(0);

    await signUpHere();
    await expect(shareSwitch()).toBeVisible({ timeout: 10000 });
    await expect(shareSwitch()).toHaveAttribute('aria-checked', 'false');
    expect(await recordHere()).toBe(null);

    await shareSwitch().click();
    await expect(shareSwitch()).toHaveAttribute('aria-checked', 'true');
    expect((await recordHere()).settings).toEqual(BUCKET);

    // The other computer gets it from the account; the window's state never holds the secret or the key.
    const desk = otherComputer();
    await syncHere();
    await desk.signIn({ email: EMAIL, password: PASSWORD });
    await desk.sync();
    expect(desk.getSealed('voicesync', 'bucket').settings).toEqual(BUCKET);
    const state = JSON.stringify(await win.evaluate(() => window.mail.call('voiceState')));
    expect(state).not.toContain(BUCKET.secret);
    expect(state).not.toContain(BUCKET.key);

    await shareSwitch().click();
    await expect(shareSwitch()).toHaveAttribute('aria-checked', 'false');
    expect(await recordHere()).toBe(null);
    await syncHere();
    await desk.sync();
    expect(desk.get('voicesync', 'bucket')).toBe(undefined);
  });
});
