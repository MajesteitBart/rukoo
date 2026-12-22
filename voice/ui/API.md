# Rukoo Voice UI: commands and events

The pill (`pill.html`) and Settings (`settings.html`) are plain HTML, CSS and JavaScript modules in this folder, with no bundler. They talk to the Rust app (`voice/crates/voice-app`) only through the Tauri commands and events below. The app implements exactly this list. A change to a name or a payload changes this file, the page that uses it and `mock/`, in the same pull request.

## How the pages call the app

- `tauri.conf.json` sets `app.withGlobalTauri: true`. The pages use `window.__TAURI__.core.invoke(command, args)` and `window.__TAURI__.event.listen(name, handler)`; `lib/bridge.js` wraps both.
- `frontendDist` is this folder. The pages load `i18n/en.json` and `i18n/nl.json` with `fetch`, so the asset protocol must serve `.json`. Nothing is fetched from the network; Inter is bundled in `fonts/`. `dev/` and `mock/` are development tools and may be left out of the bundle.
- Arguments are camelCase objects. Tauri maps a top-level argument name to the Rust parameter of the same name in snake_case, so `invoke('pill_ack', { seq })` calls `fn pill_ack(seq: u64)`. Where a command takes one struct, the page passes it under one name (`layout`, `save`, `request`, `preview`), and the Rust parameter has that name. Structs use `#[serde(rename_all = "camelCase")]`.
- A command that fails returns `Err(CommandError)`, which rejects the page's promise with `{ "code": "<code>", "message": "<English text>" }`. The pages show their own text for a known `code` and put `message` behind Error details. Codes: `invalid_value`, `same_key`, `dev_mode`, `need_endpoint_model`, `not_found`, `not_removable`, `busy`, `config`, `auth`, `network`, `timeout`, `provider`, `failed`, and for bucket sync `needs_test`, `endpoint`, `bucket`, `clock`, `permission`, `no_secret`, `key`, `key_denied`, `key_in_use`, `recording_screen` and `off`.
- Both windows need `core:event:default` in their capability. App commands registered with `invoke_handler` are allowed for every window unless the app defines command permissions; if it does, allow the `pill_*` commands for the `pill` window and the `settings_*` commands for the `settings` window only.
- Suggested CSP for both windows: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' ipc: http://ipc.localhost`. The pages set custom properties in `style` attributes, hence `'unsafe-inline'` for styles only.

Outside Tauri, or with `?mock` in the URL, `mock/pill.js` and `mock/settings.js` answer instead. [Mock pages](#mock-pages) lists the URLs.

---

## The pill

Window `pill`, `pill.html`, 384 × 100 logical pixels, transparent and click-through (pill-settings-design.md 3.2). The pill draws itself 24 px from the window's top, centred, at most 320 px wide and 36 px tall. The page renders snapshots and does nothing else: the Rust state machine decides the phase, the holds and when to hide.

### Event `pill://snapshot`

One complete state per change, never a patch. The page ignores a snapshot whose `seq` isn't newer than the last one it applied, and one that fails its shape check.

```json
{
  "seq": 418,
  "visible": true,
  "phase": "meeting",
  "activity": "dictate",
  "notice": null,
  "words": null,
  "meeting": {
    "state": "recording",
    "atMs": 724000,
    "screen": "frames",
    "screenSwitch": true,
    "compact": false,
    "confirmStop": false,
    "stopEnabled": true,
    "rukooConnected": true
  },
  "edge": "bottom",
  "theme": "dark",
  "locale": "en",
  "dev": false
}
```

| Field | Type | Meaning |
|---|---|---|
| `seq` | integer | +1 per snapshot. The page acks it with `pill_ack` after painting it. |
| `visible` | bool | `false` plays the exit (140 ms) and renders nothing. The app hides the window 180 ms after a hidden snapshot, unless a newer visible one came. |
| `phase` | string | `hidden`, `arming`, `listening`, `transcribing`, `rewriting`, `inserted`, `rewrote`, `nothingHeard`, `warning`, `error`, `meeting` |
| `activity` | string | `dictate` or `rewrite`. While listening, `rewrite` shows "Say the edit". |
| `notice` | object or null | `{ "key": "<catalog key>", "args": {} }`, from the table below. An unknown key is ignored; in the `error` phase it shows "Try again". |
| `words` | integer or null | Words inserted, with `phase: "inserted"`. |
| `meeting` | object or null | Present while a meeting records, is paused or has just ended. |
| `meeting.state` | string | `recording`, `paused`, `processing` (shows "Saving"), `done` (not shown) or `failed` |
| `meeting.atMs` | integer | Meeting time when the app sent the snapshot. The page adds the time since it received the snapshot and ticks every second, also while paused, because the meeting clock keeps running (PROTOCOL.md). Resend every 60 s to correct drift. |
| `meeting.screen` | string | `off`, `frames` or `video`: what the meeting records of the screen. Optional: an app from before screen recording leaves it out. |
| `meeting.screenSwitch` | bool, optional | Draw the screen button left of Stop while live screen controls are available, including when the current mode is Off or there is only one monitor. Missing means `false`. |
| `meeting.compact` | bool | Hide the label and show the time only. The app sets it 4000 ms after the last meeting change, never while paused or while a notice shows. |
| `meeting.confirmStop` | bool | The stop button shows "Stop?" after the first click. The app clears it after 3000 ms. |
| `meeting.stopEnabled` | bool | Draw the stop button. `false` during a dictation in a meeting and in `processing` and `failed`. |
| `meeting.rukooConnected` | bool | Not drawn in 0.1. |
| `edge` | string | `bottom` or `top`: the direction of the entry animation. |
| `theme` | string | `light` or `dark`, resolved from Settings. System follows Windows or macOS; on macOS a state with the new theme arrives when the system changes while Voice runs. |
| `locale` | string | `en` or `nl`, resolved from Settings. |
| `dev` | bool, optional | Shows a small "Dev" tag, so a development pill can't be mistaken for the installed one. Send `true` when `RUKOO_VOICE_DATA_DIR` is set. |

What the page shows:

| `phase` | `notice.key` | Shows |
|---|---|---|
| `arming` | | grey rippling bars, "Starting" |
| `listening` | none | orange bars following `pill://level`, "Listening" or "Say the edit" |
| `listening` | `pill.noAudio` | breathing bars, "No audio detected" |
| `warning` | `pill.selectTextBox` | info icon, "Select a text box" |
| `transcribing` | none or `pill.loadingModel` | static waveform, "Transcribing" or "Loading model" |
| `rewriting` | | static waveform, "Rewriting" |
| `inserted` | | green check, "Inserted {words} words" |
| `rewrote` | | green check, "Rewrote the selection" |
| `nothingHeard` | | no icon, "Nothing heard" |
| `error` | `pill.error.offline`, `.noKey`, `.auth`, `.timeout`, `.mic`, `.model`, `.modelMissing`, `.blocked`, `.accessibility`, `.selectText`, `.selectionTooLong`, `.generic` | red x on a red tint, the short error. The full text goes to a tray notification. |
| `meeting`, `recording` | none | orange dot, "Recording" (or nothing when `compact`), time, the monitor button when `screenSwitch`, stop button |
| `meeting`, `recording` or `paused` | `pill.micLost`, `pill.micBack` | microphone icon in orange or green, the notice, time, stop button |
| `meeting`, `recording` or `paused` | `pill.videoDropped.disk`, `pill.videoDropped.encoder`, `pill.videoDropped.device`, `pill.framesDropped.disk`, `pill.screenFailed`, `pill.screenPermission` | screen icon in orange, the notice: the video, or the whole screen recording, stopped, macOS doesn't let Voice record the screen, or the user stopped it from macOS' screen sharing control; the audio goes on. The app holds each for 4000 ms, and `pill.screenPermission` for 15 000 ms when the meeting never recorded a screen. |
| `meeting`, `recording` or `paused` | `pill.screenPermission`, `pill.screenStopped` | screen icon in orange: macOS doesn't let Voice record the screen, or the user stopped it from macOS' screen sharing control, in a meeting that had recorded the screen. It stands for the rest of the meeting, until the screen records again or the meeting ends, and comes after `pill.callSilent` and before `pill.micLost` when those apply; a passing notice shows over it for its own time. `meeting.screen` is `off` with no screen button while it shows. The app sends `app.notify.screenPermission` or `app.notify.screenStopped` once. |
| `meeting`, `recording` or `paused` | `pill.callSilent` | info icon in orange, "No sound from the call": the call track recorded only exact silence while another app played sound, so macOS may not let Voice record system audio; the recording goes on. It stands while the call is silent, until the call has sound or the meeting ends, and comes before `pill.micLost` when both apply; a passing notice shows over it for its own time. The app sends `app.notify.callSilent` once. |
| `meeting`, `recording` or `paused` | `pill.screenMoved` with `args.name` | screen icon in grey, "Screen: {name}": Voice records another monitor now. The app holds it for 2200 ms. |
| `meeting`, `paused` | | pause glyph, "Paused", grey time, stop button |
| `meeting`, `processing` | | static grey waveform, "Saving" |
| `meeting`, `failed` | `pill.meetingFailed` | red x on a red tint, "Couldn't save the meeting" |

`ProviderError` kinds map to error notices like this: `auth` → `pill.error.auth`, `network` → `pill.error.offline`, `timeout` → `pill.error.timeout`, `config` for a missing key → `pill.error.noKey`, `local_missing_model` → `pill.error.modelMissing`, anything else → `pill.error.generic`. A missing key's notification names the provider and the one place to add it, such as "No Mistral API key set. Add it in Settings > API keys.". For an endpoint outside the provider's own hosts (`providers.keyHosts`), such as a proxy, it names that server and the feature's form instead: "No API key set for proxy.example.com. Add it in Settings > Transcription.". The next time Settings opens or comes forward without a page of its own, from the tray or by opening Voice again, it goes to that page, `keys` or the feature's form; an open window gets `settings://page`. A provider that answers with a redirect gets an error, `provider`, that names where it pointed: Voice never follows a redirect on a provider request, because the request carries the key. The notification itself has no click action: a click on a Windows balloon goes to the tray icon's own window, and a macOS notification needs a notification center delegate, which Voice doesn't have. Decision 7's `SendInput` shortfall → `pill.error.blocked`, and macOS's missing Accessibility grant, which stops both typing and reading the selection, → `pill.error.accessibility`.

### Event `pill://level`

`{ "level": 0.42 }`, a number from 0 to 1 after Ownkey's level pipeline (pill-settings-design.md 1.9). At most every 20 ms, only while `phase` is `listening`. It stays out of the snapshot so a level tick never re-renders the pill.

### Event `pill://pointer`

`{ "hover": true, "pressed": false, "target": "stop" }`, from a native button window: hover on `WM_MOUSEMOVE`, pressed between `WM_LBUTTONDOWN` and `WM_LBUTTONUP`, both false on `WM_MOUSELEAVE`. `target` is `stop` for the stop window or `screen` for the monitor window; without it the page takes `stop`. The page only colours the button `target` names; Rust handles the click, and a click on the screen window opens the native mode and monitor menu (`EngineApi::pill_screen_clicked`).

### Command `pill_snapshot`

`invoke('pill_snapshot')` → the current snapshot. The page reads it on load, on focus, and when the page becomes visible. Between reads it receives `pill://snapshot` events and applies newer sequence numbers.

### Command `pill_ack`

`invoke('pill_ack', { seq })` → nothing. Called two animation frames after the page applied snapshot `seq`, so the frame with it was painted. The app's watchdog nudges the window when no ack arrives within 500 ms of a show and rebuilds it after 2 s (pill-settings-design.md 3.2, step 5).

### Command `pill_layout`

`invoke('pill_layout', { layout })` → nothing. Where the pill, the stop button and the monitor button are, so the app can put its native windows exactly over the buttons.

```json
{ "seq": 418, "pill": { "x": 80, "y": 24, "width": 225, "height": 36 }, "button": { "x": 273, "y": 28, "width": 28, "height": 28 }, "screenButton": { "x": 241, "y": 28, "width": 28, "height": 28 } }
```

- Rectangles are in CSS pixels from the window's top left, rounded outwards to whole pixels. At the page's 100% zoom a CSS pixel is a logical pixel; multiply by the monitor's scale for physical pixels.
- `button` is `null` when no stop button is drawn: no meeting, `stopEnabled` false, the pill hidden or leaving. Hide the stop window then.
- `screenButton` is `null` when no monitor button is drawn: `screenSwitch` false or missing, no meeting that records or is paused, the pill hidden or leaving. Hide the monitor window then. An app from before the monitor button ignores it.
- `pill` is `null` while nothing is drawn.
- `seq` is the snapshot the layout was measured for. On Windows the app ignores a layout whose `seq` is older than the newest snapshot that has a stop button. On macOS a layout replaces the one the app holds unless it is older than that one; it is not compared with the newest snapshot, which the app can have and the page not yet: the page only sends a layout when the rectangles change, so a refused layout would leave the native panels where the pill no longer draws its buttons.
- The page reports after every change: a new snapshot, the end of the entry animation, every frame of a width transition (the label sliding to 0 when the pill compacts, the button widening to "Stop?") and when Inter finishes loading. It never sends the same layout twice in a row.

### Strings the app reads from the catalogs

The app has text of its own and reads it from `i18n/en.json` (the `message` field) and `i18n/nl.json`, in the language Settings resolves:

- `pill.stopButton`: the title of the native stop window, which screen readers announce.
- `app.pill.screenOff`, `app.pill.screenFrames`, `app.pill.screenVideo`, `app.pill.screenMonitor`: labels in the pill's native screen menu. It offers Off, Frames, Video and the available monitors. Opening it calls `EngineApi::pill_screen_clicked`; selecting calls `pill_screen_set` with the meeting id so a stale menu cannot change the next meeting.
- `pill.screenButton`: the title of the native monitor window, which screen readers announce.
- `settings.title`: the Settings window's title.
- `settings.model.folder`, `settings.storage.folder`: the title of the folder picker that `settings_choose_folder` opens for `models` and `recordings`. `settings.rolling.folder` titles the picker for the screen history's folder.
- `app.tray.tooltip`, `app.tray.tooltipRecording`, `app.tray.settings`, `app.tray.startMeeting`, `app.tray.pauseMeeting`, `app.tray.resumeMeeting`, `app.tray.stopMeeting`, `app.tray.quit`: the tray.
- `app.notify.dictationFailed`, `app.notify.rewriteFailed`, `app.notify.noTextBox`, `app.notify.meeting`, `app.notify.settings`, `app.notify.welcome`, `app.notify.sync`: the titles of the engine's tray notifications (`Notification.title_key`). The body comes from the engine as it is, unless the notification has a `body_key`: then the app shows that catalog string in the user's language, and the engine's body is the English fallback. `app.notify.screenPermission` is the body, under the title `app.notify.meeting`, when macOS doesn't let Voice record the screen: Screen Recording is off at the start of a meeting or is switched off during it. `app.notify.screenStopped` is the body, under the same title, when the user stopped the screen recording from macOS' screen sharing control. `app.notify.callSilent` is the body, under the same title, when the call track has recorded only exact silence while another app played sound, once per meeting.

`app.notify.sync`, "Bucket sync", goes out once a day while uploads have failed for more than a day, with the body "Voice couldn't upload to your bucket for a day. Your audio stays on this computer until it can, as long as 10 GB stay free." When held media had to go because less than 10 GiB were free, the body is "The disk was almost full, so Voice removed meeting media that hadn't reached your bucket yet. Settings > Storage lists how much.", or, with an unreadable upload queue, "The disk was almost full, so Voice removed meeting media it couldn't check against your bucket." The engine writes these bodies as it writes the other meeting notifications.

`test/voice-ui-i18n.test.js` checks that every key in this list exists in both catalogs.

---

## Settings

Window `settings`, `settings.html`, 760 × 680, minimum 480 × 480, native decorations. The app sets the window's background to the theme's `--bg` (`#0f1013` dark, `#eef0f3` light) before the page loads, so it doesn't flash white.

The page can open at a page or a group: `settings.html?page=<page>`, where `<page>` is `keys`, `transcription`, `dictionary`, `fillers`, `rewriting`, `meetingTranscription`, `speakers`, `storage`, `rukoo` or `import`, or one of the top page's groups `status`, `dictation`, `meetings`, `general`, `permissions`, `about`. The app can use it to open Settings at the import after the first start.

### Event `settings://page`

`{ "page": "keys" }`, a page or group from the list above. The app sends it to an open Settings window that it brings forward for a page, such as API keys after a dictation without a key. The page goes there as if the user opened it, so Back returns to where they were; an unknown page changes nothing.

### Command `settings_state`

`invoke('settings_state')` → `SettingsState`, the whole state. The page calls it on load, and on macOS again when its window gains the focus, for the permissions, which change in System Settings without the app.

### Event `settings://state`

A whole `SettingsState` with a higher `seq`, sent whenever anything in it changes: a saved setting, a model's download progress (at most 10 per second), the bridge status, the update check, the Ownkey import, a resolved theme or language. The page redraws only the cards whose content changed, so text the user is typing is never reset.

### `SettingsState`

```json
{
  "seq": 57,
  "version": "0.1.0",
  "devMode": false,
  "platform": "windows",
  "features": { "screen": true, "speakers": true, "sync": true },
  "theme": "dark",
  "locale": "en",
  "config": {
    "rolling": { "onLaunch": false, "keep": "hours24" },
    "dictation": { "hotkey": "right alt", "rewriteHotkey": "right ctrl", "pasteMode": true, "readyChime": false, "startAtLogin": true },
    "transcription": { "provider": "orukeet", "endpoint": "", "model": "orukeet-onnx-int8", "language": "auto", "keySaved": false, "ownKey": false },
    "local": { "modelFolder": "", "idleMinutes": 20 },
    "dictionary": { "vocabulary": ["Rukoo"], "corrections": [{ "from": "rocco", "to": "Rukoo" }] },
    "fillers": { "enabled": true, "languages": ["en", "nl"], "custom": "" },
    "rewriting": { "provider": "mistral", "endpoint": "https://api.mistral.ai/v1/chat/completions", "model": "mistral-small-latest", "keySaved": true, "ownKey": false, "auto": false, "tone": "auto", "formatting": true, "instructions": "" },
    "meetings": {
      "provider": "orukeet", "endpoint": "", "model": "orukeet-onnx-int8", "keySaved": false, "ownKey": false, "consent": null, "retention": "days7", "stopKey": "off", "screen": "frames", "liveSpeakers": true, "speakersGpu": false,
      "diarizationProvider": "pyannote", "diarizationEndpoint": "https://api.pyannote.ai/v1", "diarizationModel": "precision-3", "diarizationKeySaved": true,
      "diarizationConsent": { "provider": "pyannote", "host": "api.pyannote.ai", "mode": "stream" }
    },
    "ui": { "language": "system", "theme": "system", "pillEdge": "bottom", "hidePillFromCapture": true },
    "updates": { "check": false },
    "apiKeys": { "openai": { "saved": false }, "anthropic": { "saved": false }, "google": { "saved": false }, "mistral": { "saved": true }, "ollama": { "saved": false }, "openrouter": { "saved": false } },
    "storage": { "sync": { "enabled": false, "service": "upcloud", "endpoint": "", "region": "", "bucket": "", "prefix": "", "accessKeyId": "", "retention": "keep", "cache": "gb5", "secretSaved": false, "tested": false, "secret": "" } }
  },
  "providers": {
    "audio": [
      { "id": "openai", "endpoints": ["https://api.openai.com/v1/audio/transcriptions"], "streamingPrefix": null, "defaultModel": null },
      { "id": "mistral", "endpoints": ["https://api.mistral.ai/v1/audio/transcriptions"], "streamingPrefix": "voxtral-mini-transcribe-realtime", "defaultModel": "voxtral-mini-latest" }
    ],
    "rewrite": [{ "id": "openai", "endpoints": ["https://api.openai.com/v1/responses", "https://api.openai.com/v1/chat/completions"], "defaultModel": null }],
    "diarization": [
      { "id": "nemotron", "local": true, "endpoint": "", "models": [], "defaultModel": "", "liveModel": null },
      { "id": "pyannote", "local": false, "endpoint": "https://api.pyannote.ai/v1", "models": ["precision-3", "precision-2", "community-1"], "defaultModel": "precision-3", "liveModel": "live-1" }
    ],
    "keys": ["openai", "anthropic", "google", "mistral", "ollama", "openrouter"],
    "keyHosts": { "openai": ["api.openai.com"], "anthropic": ["api.anthropic.com"], "google": ["generativelanguage.googleapis.com"], "mistral": ["api.mistral.ai"], "ollama": ["ollama.com"], "openrouter": ["openrouter.ai"] }
  },
  "dictation": { "status": "ready", "firstSetup": false },
  "rukoo": { "state": "connected", "clientVersion": "2.2.0", "protocol": 1, "port": 49821, "discoveryPath": "C:\\Users\\…\\Rukoo Voice\\bridge.json", "behind": 0 },
  "models": { "orukeet": "ModelState", "nemotron": "ModelState" },
  "speakers": "SpeakersState",
  "storage": { "folder": "C:\\Users\\…\\Rukoo Voice\\meetings", "usedBytes": 2400000000, "freeBytes": 182000000000, "cacheBytes": 1300000000 },
  "screen": { "available": true, "hardwareEncoder": "NVIDIA H.264 Encoder MFT", "ocr": ["nl-NL"], "monitors": 2 },
  "updates": { "state": "idle", "version": null },
  "ownkey": "OwnkeyState",
  "sync": {
    "available": true,
    "state": "off",
    "waiting": 0,
    "waitingBytes": 0,
    "oldestWaiting": null,
    "lastUpload": null,
    "lastError": null,
    "failingSince": null,
    "lost": 0,
    "screenRecording": false,
    "key": { "exists": false, "id": null, "exported": false },
    "restore": { "state": "idle", "available": 0, "done": 0, "total": 0, "error": null },
    "otherKeys": 0,
    "pull": { "at": null, "running": false, "error": null }
  }
}
```

| Field | Meaning |
|---|---|
| `seq` | +1 per state, and the app sends states in `seq` order, each built after its number was given. The page drops a state that isn't newer than the one it has. |
| `version` | Voice's version, shown under About. |
| `devMode` | `RUKOO_VOICE_DATA_DIR` is set. The page disables Start at login and the import button, with a note, and key lists say development copies use F13 and F14, except on a Mac, where they start on Right Option and Right Command like an installed copy. |
| `platform` | `windows`, `macos` or `linux`. |
| `permissions` | On macOS, the state of each privacy permission Voice reads: `{ "microphone", "systemAudio", "inputMonitoring", "accessibility", "screenRecording" }`, each `granted`, `denied`, `notAsked` (macOS hasn't asked yet, not an error) or `unknown` (no way to tell; System Audio Recording before a tap can be checked). `systemAudio` has no preflight call, so it shows what the last meeting's call track showed while Voice runs: `granted` once it recorded sound, else `unknown`: a call of only exact silence is a hint, not proof, so it doesn't make the row `denied`. Only the macOS state has the key; Windows and Linux states leave it out, and Settings shows no permission rows there. `null` in a pushed state built while Settings is closed. The engine reads them when the page asks (`settings_state`) or while the Settings window exists, so starting Voice doesn't make macOS list it in System Settings before anyone opens Settings. Settings asks again when its window gains focus after the user changed something in System Settings. |
| `callSound` | macOS only, like `permissions`. What the last meeting's call track showed while Voice runs: `heard` once it recorded sound, `silent` when it held only exact silence for a minute while another app had its audio output open (a hint: the permission may be off, or nobody talked), `null` before either. In every macOS state, also one built while Settings is closed. The System Audio Recording row then says to check the switch. |
| `features` | Which features' Settings this Voice shows: `screen`, `speakers` and `sync`. A feature not in this Voice is `false`. |
| `theme`, `locale` | `ui.theme` and `ui.language` resolved: `light` or `dark`, `en` or `nl`. The page follows these, never the raw setting. |
| `config` | Every setting, see below. API keys appear only as `keySaved`, `ownKey` and `apiKeys.<provider>.saved` flags, and the bucket secret only as `storage.sync.secretSaved`; `storage.sync.secret` is always `""`. |
| `providers` | Voice-core's provider registry in Ownkey's order (ownkey-providers.md 2): `audio` is OpenAI, Google, Mistral, Custom, Orukeet; `rewrite` is OpenAI, Anthropic, Google, Mistral, Ollama, OpenRouter, Custom. `endpoints` are the presets, the first is the default. The page translates the labels of `custom` and `orukeet` and shows the brand names for the rest. |
| `providers.diarization` | The speaker diarization providers, Nemotron first: `nemotron` runs on this computer (`local`, no endpoint, models or key); `pyannote` is pyannoteAI's cloud service, with `endpoint` its default (`https://api.pyannote.ai/v1`), `models` the post-meeting models it offers (`precision-3`, `precision-2`, `community-1`), `defaultModel` the recommended one, and `liveModel` the model its live stream runs (`live-1`), which Settings only names. The page translates the two labels, "Nemotron (on this computer)" and "pyannoteAI (cloud)", and shows the model ids as product names (Precision-3). |
| `providers.keys` | The providers whose API key is entered once, on the API keys page (`settings.html?page=keys`), and sent by every feature that uses the provider at one of its own hosts: OpenAI, Anthropic, Google, Mistral, Ollama and OpenRouter. A custom server isn't one provider, so its key stays in each form; Orukeet needs none. pyannoteAI isn't one of them: its key belongs to speaker diarization alone and stays in that form (`diarizationKeySaved`). |
| `providers.keyHosts` | Per provider in `providers.keys`, the hosts its key may go to: the HTTPS hosts of its preset endpoints, such as `api.mistral.ai`, and for Ollama only `ollama.com`. A request carries the provider's key only over HTTPS to one of these, on the default port and without user info in the URL. A form pointed at any other server, such as Ollama on this computer or a proxy in front of OpenAI, keeps a key of its own for that server, entered in the form. |
| `providers.audio[].defaultModel`, `providers.rewrite[].defaultModel` | The model a form fills in when the user picks the provider, and the model the API keys page's one-click fix saves: Mistral's `voxtral-mini-latest` and `mistral-small-latest`, Voice's own defaults. `null` for the other providers, whose model the user picks. |
| `providers.audio[].streamingPrefix` | For Mistral, `voxtral-mini-transcribe-realtime`: a meeting model whose name starts with it streams the meeting instead of sending recorded windows, so its consent is a `stream` agreement. `null` for the other providers, which never stream. The name still marks a realtime model for every provider: `settings_save_provider` refuses it for dictation and rewriting whichever provider lists it, as an OpenAI-compatible proxy in front of Mistral can, and those two forms don't offer it. |
| `dictation.status` | `ready`, `loadingModel`, `modelMissing`, `noKey` or `noMic`: the status on the top page. With `noKey` the row opens API keys, or the Transcription form when the key belongs to a proxy or another server. |
| `dictation.firstSetup` | A first setup: dictation is still on its first-run default, Orukeet, nobody chose its provider (`audio_provider_chosen` in `config.json`, set by saving the Transcription form or by the Ownkey import), and no API key is saved for any provider or form. Only then does the API keys page offer, ticked, to use a provider for dictation with its first key. |
| `rukoo.state` | `connected`, `notRunning`, `rukooOutdated` or `voiceOutdated` (from `unsupported_protocol`, PROTOCOL.md Versioning), `refused` (a client sent a wrong token). A refusal shows until a client connects again. |
| `rukoo.clientVersion`, `rukoo.protocol` | From the connected client's `hello`, or `null`. |
| `rukoo.port` | The bridge's port on 127.0.0.1, or `null` before it listens. |
| `rukoo.discoveryPath` | The discovery file's full path (PROTOCOL.md, Where the file is). |
| `rukoo.behind` | The event log's head minus the last event the connected client has (its hello's `after`, then what the bridge sent it), or `null`. |
| `models` | A `ModelState` for `orukeet` and one for `nemotron`, the speaker label model. |
| `speakers` | A `SpeakersState`, below: whether new meetings get speaker labels, and why not. |
| `storage` | The recordings folder, the bytes meetings use and the free bytes on its drive, and `cacheBytes`, the bytes of audio, frames and video that came back from the bucket and count against `storage.sync.cache`: not the media of meetings the user keeps on this computer in Rukoo (PROTOCOL.md, `media.keep`). In 0.1 the folder is `meetings` in Voice's data folder and can't be moved. On macOS the free space is a `statvfs` reading of that drive's available bytes, the same number the recording floors and bucket sync compare against, in the decimal units `bytes()` shows. |
| `screen` | What this computer can record of the screen, from the screen process's probe, or `null` until it answered. `available`: the screen program is there and this computer can capture the screen: Windows 10 2004 or later on Windows, and always on macOS, where `permissions.screenRecording` says whether Voice has the permission; `false` disables Screen recording. `hardwareEncoder`: the hardware H.264 encoder's name, or `null` when there is none and Video records frames only. `ocr`: the languages the system's text recognition reads, Windows' OCR on Windows and Vision on macOS, such as `nl-NL`; an empty list means frames are saved without their text. `monitors`: how many monitors there are. The page shows a note under Screen recording for each limit. |
| `updates.state` | `idle`, `checking`, `available` (with `version`), `upToDate` or `failed`. |
| `ownkey` | An `OwnkeyState`, below. |
| `sync.available` | Bucket sync works here: Windows or macOS, with the sync store open. The Storage page shows the sync card only then. When the store didn't open (locked, damaged or from a newer Voice) and `storage.sync.enabled` is on, `state` is `paused`, `lastError` says why, and the page shows only the switch, with a line that nothing uploads and that retention keeps the audio while the switch is on, so the user can turn it off. |
| `sync.state` | `off`; `idle`, everything is in the bucket; `uploading`; `live`, a meeting records and its audio and frames go up as they close; `retrying`, the bucket can't be reached and Voice tries again; `failing`, the bucket refused (see `lastError`) and nothing uploads until the settings change, Test connection passes or 15 minutes pass; `key`, Voice can't open its encryption key or the bucket secret, and nothing uploads until the user acts: `lastError.code` `key` for a key that is missing, damaged or from another user (the way out is the recovery code), `key_denied` on macOS for one the keychain refused (the user chose Deny, or macOS couldn't ask), whose way out is `settings_sync_key({ action: "retry" })` and Always Allow, or a restart; `unlocking`, macOS only, Voice waits for the keychain to open the key or the secret, usually for the answer to the keychain dialog, and then goes on to another state; `paused`, the switch is on but a connection field or the secret changed since the last passed Test connection, so nothing uploads or comes back from the bucket until a test passes, and retention keeps holding what hasn't uploaded. |
| `sync.waiting`, `waitingBytes`, `oldestWaiting` | Files waiting to upload, their size, and when the oldest was queued (epoch ms or `null`). |
| `sync.lastUpload` | When the last file reached the bucket, or `null`. |
| `sync.lastError` | `{ "at", "code", "message" }` of the last failure, `null` after a success. `code` is one of the Test connection codes; `message` is English, for Error details. |
| `sync.failingSince` | When uploads started failing without a success since, or `null`. |
| `sync.lost` | Files Voice removed from this computer before they reached the bucket, because the disk was almost full (under 10 GiB free). |
| `sync.screenRecording` | A meeting or screen replay records the screen now. The page closes the key dialogs when it turns true. |
| `sync.key` | `exists`: Voice has an encryption key, and on macOS could open it the last time it read it (`false` there while `lastError` is a `key` or `key_denied` for the key itself); `id`: its first 8 hex characters, to tell keys apart; `exported`: the user said they saved it. Never the key. |
| `sync.restore` | `state`: `idle`, `listing`, `available`, `restoring`, `done` or `failed`; `available`: meetings in the bucket that aren't on this computer and didn't come by themselves: they didn't finish on their computer, or a pull couldn't bring them; `done` and `total` while restoring; `error`: English text after a failure. |
| `sync.pull` | Meetings from the user's other computers. Every 5 minutes, when sync starts and when Rukoo opens its meetings (`sync.pull` on the bridge), Voice reads the bucket's indexes: a finished meeting that isn't here comes in as text, newer text of a meeting that is here replaces the old, and a meeting another computer deleted is deleted here. `at`: when the last look finished, or `null`; `running`; `error`: English text when the last look stopped, `null` after one that finished. |
| `sync.otherKeys` | How many other encryption keys have meetings in this bucket, from the last Test connection. |

`config`, by the key `settings_set` takes for each field:

| Key | Values | Default | From Ownkey's |
|---|---|---|---|
| `dictation.hotkey` | `right alt`, `right ctrl`, `right shift`, `f13`, `f14`, `f15`, `pause`, `scroll lock` on Windows; `right alt`, `right command`, `right shift` on macOS | `right alt` on Windows; Right Option (stored as `right alt`) on macOS; `f13` in dev mode | `hotkey` |
| `dictation.rewriteHotkey` | `off` or a key above | `right ctrl` on Windows; `right command` on macOS; `f14` in dev mode | `rewrite_hotkey` |
| `dictation.pasteMode` | bool | `true` | `paste_mode` |
| `rolling.onLaunch` | bool, Windows only | `false` | new |
| `rolling.keep` | `hour1`, `hours8`, `hours24`, `days7`, Windows only: how long the screen history keeps a screenshot | `hours24` | new |
| `dictation.readyChime` | bool | `false` | `ready_chime` |
| `dictation.startAtLogin` | bool; `dev_mode` error in dev mode | `true` for an installed copy | the Run key |
| `ui.pillEdge` | `bottom`, `top`: where the pill appears | `bottom` | new |
| `ui.hidePillFromCapture` | bool: excludes the pill and its stop window from screen capture | `true` | new |
| `transcription.*` | read-only here; saved with `settings_save_provider` | Orukeet | `audio_*`, `language` |
| `local.modelFolder` | a path, or `""` for automatic: Ownkey's folder first, then Voice's own | `""` | `local_model_directory` |
| `local.idleMinutes` | integer 0 to 1440; 0 never unloads | `20` | `local_model_idle_timeout_minutes` |
| `dictionary.vocabulary` | the whole list of words | `[]` | `vocabulary` |
| `dictionary.corrections` | the whole list of `{ "from", "to" }` | `[]` | `corrections` |
| `fillers.enabled` | bool | `true` | `remove_fillers` |
| `fillers.languages` | subset of `en`, `nl`, `de`, `fr`, `es`; an empty list stays empty | `["en", "nl"]` | `filler_languages` |
| `fillers.custom` | comma-separated words | `""` | `custom_fillers` |
| `rewriting.provider`, `endpoint`, `model`, `keySaved`, `ownKey` | read-only here; saved with `settings_save_provider` | Mistral | `rewrite_*` |
| `rewriting.auto` | bool | `false` | `auto_rewrite` |
| `rewriting.tone` | `auto`, `professional`, `casual`, `friendly`, `concise` | `auto` | `rewrite_tone` |
| `rewriting.formatting` | bool | `true` | `rewrite_formatting` |
| `rewriting.instructions` | string | `""` | `rewrite_custom_instructions` |
| `meetings.provider`, `endpoint`, `model`, `keySaved`, `ownKey`, `consent` | read-only here; saved with `settings_save_provider` | Orukeet | `meetings_audio_*` |
| `meetings.retention` | `days7`, `keep`, `after_transcription` | `days7` | `meetings_retention` |
| `meetings.stopKey` | `off` or a key | `off` | new |
| `meetings.screen` | `off`, `frames`, `video`: what a new meeting records of the screen when Rukoo doesn't choose for it. Voice tells Rukoo in `status.screenDefault` (PROTOCOL.md). | `off` | new |
| `meetings.speakersGpu` | bool, stored as `meetings_speakers_gpu`. Request GPU acceleration for new local speaker workers. Windows uses the verified Vulkan folder when available. A missing Vulkan loader retries on CPU, and a GPU inference failure switches subsequent streams to CPU. | `false` | Voice only |
| `meetings.liveSpeakers` | bool, default `true`, stored as `meetings_live_speakers`: speaker labels while meetings started from then on record, from the meeting model when it has diarization built in, else from the diarization provider. Off, a finished meeting is still diarized when the user starts it in Rukoo. With pyannoteAI it also decides which agreement the cloud audio needs (`speakers.consent`) | `true` | new; Ownkey's `meetings_auto_speakers` ("label after Stop") is kept but not read |
| `meetings.diarizationProvider`, `diarizationEndpoint`, `diarizationModel`, `diarizationKeySaved`, `diarizationConsent` | read-only here; saved with `settings_save_provider` (`target: "diarization"`), the key removed with `settings_remove_key` | Nemotron | Voice only, stored as `meetings_diarization_*` |
| `ui.language` | `system`, `en`, `nl` | `system` | new |
| `ui.theme` | `system`, `light`, `dark` | `system` | new |
| `updates.check` | bool | `false` | new |
| `apiKeys.<provider>.saved` | read-only here; saved with `settings_save_key`, removed with `settings_remove_key` | `false` | new, `api_keys` |

The three key settings take the same keys, and `settings_set` refuses a key the platform doesn't offer with `invalid_value`. On a Mac those are the keys every Mac keyboard has, a MacBook's included, named as the keyboard prints them: Right Option (`right alt`), Right Command (`right command`) and Right Shift. Right Control and F13 to F15 exist only on extended and PC keyboards, and Pause and Scroll Lock not at all, so the macOS picker leaves them out; Windows has no Right Command. An existing `config.json` is never rewritten: on a Mac, a stored key the picker leaves out, from Windows or from an earlier Voice, still loads and shows in the picker as the current choice under its own name until another key is chosen. Right Control and F13 to F15 keep working on a keyboard that has them. Windows loads only its own keys, as before.

Settings shows the rewrite key twice, as one setting: under Dictation, next to the dictation key, and on the Rewriting page under Voice edits. Both rows show `dictation.rewriteHotkey` and open the same picker.

Bucket sync, saved in `config.json` under `storage_sync`:

| Key | Values | Default | `config.json` |
|---|---|---|---|
| `storage.sync.enabled` | bool; `true` is refused with `needs_test` unless the current fields and secret passed Test connection. Only the user turns it off | `false` | `storage_sync.enabled` |
| `storage.sync.service` | `upcloud`, `r2`, `other` | `upcloud` | `storage_sync.service` |
| `storage.sync.endpoint` | `https://…`, or `http://` to this computer for tests; `""` | `""` | `storage_sync.endpoint` |
| `storage.sync.region`, `bucket`, `prefix`, `accessKeyId` | string | `""` | `storage_sync.<field>` |
| `storage.sync.retention` | `keep`, `days365`, `days90`: how long the bucket keeps a meeting's media | `keep` | `storage_sync.retention` |
| `storage.sync.cache` | `gb2`, `gb5`, `gb20`: how much of this computer the media fetched back from the bucket may use, in GB of 10⁹ bytes. Past it, Voice removes what was used longest ago, after each fetch and at each retention sweep; never media used in the last 10 minutes, media that isn't in the bucket or media of a meeting the user keeps on this computer | `gb5` | `storage_sync.cache` |
| `storage.sync.secret` | refused with `invalid_value`; use `settings_sync_save_secret` | | never stored here |

Changing `service`, `endpoint`, `region`, `bucket`, `prefix` or `accessKeyId`, or saving or removing the secret, clears the passed test. The switch stays where the user put it: while it is on, `sync.state` is `paused` and nothing uploads until Test connection passes again, then uploads go on by themselves. Retention keeps holding media that hasn't uploaded meanwhile, so repairing a failing bucket never costs that media; only turning the switch off lets it go. Once a test passes for another endpoint, bucket or folder, everything still on this computer uploads again, `waiting` counts it, and retention holds its media until the new bucket has it. `secretSaved` and `tested` are read-only.

`meetings.retention` applies to meetings started from then on, as in Ownkey: each meeting keeps the choice it started with in its `meeting.json`, so changing it, or importing Ownkey's, never removes older meetings' audio. Meetings from before Voice stored it follow the current choice.

The provider objects carry `provider`, `endpoint`, `model`, `keySaved` and `ownKey`. `keySaved` says the feature has a key to send. `ownKey` says it sends a different key for its provider than the one on the API keys page, at one of the provider's own hosts: a key it had before keys were shared, or one an older Voice changed later. It keeps that key until the user switches it with "Use the key above" (`settings_remove_key` with the feature); saving or removing the provider's key doesn't touch it. A feature at the provider's own host with no key while the provider has one, which an older Voice left, stays without one until switched the same way. `transcription` adds `language` (`auto`, `en`, `nl`, `de`, `fr`, `es`, `it`, `pt`, `pl`, `ja`, `zh`). `meetings` adds `consent`: `{ "provider": "mistral", "host": "api.mistral.ai", "mode": "windows" }` or `null`. `mode` is `windows` for a model that gets recorded windows and `stream` for a realtime model (`providers.audio[].streamingPrefix`); one doesn't cover the other, so changing between them asks again. An agreement without `mode`, saved before streaming existed, is `windows`.

`meetings` also carries the speaker diarization provider, which labels the speakers when the meeting model has no diarization of its own, and diarizes finished meetings when the user starts it in Rukoo:

| Field | Meaning |
|---|---|
| `diarizationProvider` | `nemotron` (the default, on this computer) or `pyannote` (pyannoteAI's cloud service). |
| `diarizationEndpoint` | `""` for Nemotron; for pyannoteAI its API's base URL, `https://api.pyannote.ai/v1` by default: `https://`, or `http://` only to `localhost`, `127.0.0.1` or `::1`. |
| `diarizationModel` | `""` for Nemotron; for pyannoteAI the post-meeting model, one of `providers.diarization[].models`, `precision-3` by default. Live streaming always runs pyannoteAI's `live-1`. |
| `diarizationKeySaved` | A pyannoteAI API key is saved. The key never reaches the page. |
| `diarizationConsent` | `{ "provider": "pyannote", "host": "api.pyannote.ai", "mode": "stream" }`, `mode` `batch` or `stream`, or `null`. A `batch` agreement covers uploads of finished meetings the user diarizes; a `stream` agreement covers those and the call audio pyannoteAI gets as a stream while a meeting records. Another host asks again, and so does turning live labels on with only a `batch` agreement. Nemotron and a pyannoteAI endpoint on this computer need none. |

Meeting transcription has no "Same as dictation" choice. Decision 10 makes it Orukeet (the default) or a cloud provider with consent per provider and host, and a "same" choice would move meeting audio to the cloud whenever someone changed the dictation provider. The import resolves Ownkey's `same` to the provider it pointed at.

API keys are one per provider (see `voice/README.md`). `config.json` keeps them in `api_keys`, `{ "<provider>": "<key>" }`, and keeps writing the key each feature sends into Ownkey's `audio_api_key`, `rewrite_api_key` and `meetings_audio_api_key`, so a Voice from before `api_keys` reads a working config and keeps `api_keys` as an unknown key. A config without `api_keys` is migrated once, when it loads: a provider takes the first feature's key for it, in the order dictation, rewriting, meetings, and a feature on that provider without a key gets it. Only features at one of the provider's own hosts (`providers.keyHosts`) take part; a key for another server stays that form's. A feature that held a different key keeps it as its own key (`ownKey`), so the migration never loses a key and every feature keeps working. Once `api_keys` is in the file, loading fills in nothing, so a key an older Voice removed stays removed. Saving or removing a provider's key on the API keys page changes the features that send that key, or have none while the provider has none; own keys stay. A key never picks a provider: each feature keeps the provider it has, and meeting audio still needs its consent.

`ModelState`:

```json
{
  "id": "orukeet", "name": "Orukeet", "sizeBytes": 487000000,
  "stage": "installed", "percent": null,
  "location": "ownkey", "path": "C:\\Users\\…\\Ownkey\\models\\orukeet-onnx-int8",
  "removable": false, "active": "loaded", "error": null
}
```

| Field | Meaning |
|---|---|
| `stage` | `missing`, `downloading`, `verifying`, `extracting`, `installed`, `failed` (the download or its check failed), `unavailable` (installed, but the runtime can't use it) |
| `percent` | 0 to 100 during a stage that knows it, else `null` |
| `location` | `ownkey` (Ownkey's shared folder), `voice` (Voice's own `models/`), `folder` (the folder chosen in Settings), or `null` while the files aren't there |
| `removable` | `true` only for files in Voice's own `models/`. Never for Ownkey's folder (decision 13); the page says "Shared with Ownkey. Remove it in Ownkey." instead. |
| `active` | When this model is the chosen provider: `unloaded`, `loading`, `loaded` or `error`; otherwise `null` |
| `error` | The last download or load error in English, or `null`. The page cuts it at 180 characters and shows all of it behind Error details. |

`OwnkeyState`:

```json
{
  "running": false, "keys": ["right alt", "right ctrl"],
  "configFound": true, "configPath": "%APPDATA%\\Ownkey\\config.json",
  "lastImport": 1793000000000,
  "models": [{ "id": "orukeet", "name": "Orukeet", "sizeBytes": 487000000 }],
  "report": {
    "hotkeys": { "dictation": "right alt", "rewrite": "right ctrl" },
    "transcription": { "provider": "orukeet", "model": "orukeet-onnx-int8", "keyImported": false },
    "rewriting": { "provider": "mistral", "model": "mistral-small-latest", "keyImported": true },
    "dictionary": { "words": 12, "corrections": 3 },
    "fillers": { "enabled": true, "languages": ["en", "nl"] },
    "meetings": { "provider": "orukeet", "keyImported": false, "retention": "days7", "consent": false },
    "skipped": ["summaries"]
  }
}
```

- `running`: an Ownkey process runs. Reading the process list is fine; Voice never stops it. `keys`: the dictation and rewrite keys in Ownkey's config, read-only. The top page warns when they overlap Voice's keys.
- `configPath` is shown as it is, so use the `%APPDATA%` form rather than the user's real path.
- `lastImport` is epoch ms, or `null`.
- `models` are the models found in Ownkey's model folder.
- `report` is the last import's result, or `null` before any import. Each area is `null` when Ownkey's config didn't have it. `keyImported` says a key came over; the key never reaches the page. `meetings.consent` is `true` only when Ownkey had `meetings_live_transcription_policy == "allow"` for a cloud provider (decision 10). `skipped` lists settings Voice doesn't take over: `summaries` covers `meetings_auto_summary` and `meetings_remote_policy`.

`SpeakersState`:

```json
{
  "engine": "nemotron",
  "ready": true,
  "localSupported": true,
  "reason": null,
  "detail": null,
  "missing": [],
  "cpu": { "avx2": true, "fma": true, "f16c": true, "bmi2": true, "neon": false, "dotprod": false, "fp16": false },
  "runtime": { "location": "voice", "commit": "97a15af", "gpu": false },
  "live": [{ "meeting": "m-20261102-101500-1a2b", "mode": "nemotron", "state": "listening", "speakers": 3, "reason": null, "workerPid": 4242 }],
  "builtIn": false,
  "postMeetingEngine": "nemotron",
  "postMeetingReady": true,
  "postMeetingReason": null,
  "consent": { "state": "not_needed", "mode": null, "host": null },
  "batchConsent": { "state": "not_needed", "mode": null, "host": null }
}
```

| Field | Meaning |
|---|---|
| `engine` | Who labels new meetings while they record: `mistral` when the meeting model is a realtime model (it labels in the same stream it transcribes), else the diarization provider, `nemotron` on this computer or `pyannote` in pyannoteAI's cloud. Nemotron and pyannoteAI never stand in for Mistral or the other way round. |
| `builtIn` | The saved meeting provider and model have speaker diarization built in: Mistral with a model that starts with `providers.audio[].streamingPrefix`. The page works the same out from the Meeting transcription form while it is edited, so its callout follows the model before Save. |
| `ready` | New meetings get speaker labels while they record. Otherwise the whole call is one speaker, `call-1`, until a finished meeting is diarized. |
| `localSupported` | `true` when this computer's platform, processor and published runtime support local Nemotron processing, independent of the live switch or the provider chosen. |
| `reason` | Why not, or `null`: `off` (the switch), `platform` (not Windows on x86-64 or macOS on Apple Silicon), `cpu` (the processor lacks AVX2, FMA, F16C or BMI2 on Windows, NEON, dot-product or FP16 arithmetic on macOS), `runtime` (no NeMo runtime verifies for this platform), `notPublished` (this platform's runtime isn't published yet, so there is nothing to install), `runtimeFailed` (a speaker worker failed to load since Voice started; it tries again after a restart), `model` (the Nemotron model isn't there), `modelDamaged` (the model failed its check since Voice started), `key` (the stream can't start without its key: for `mistral` a Mistral API key, and the page points to API keys; for `pyannote` the pyannoteAI key, which the page asks for in the speaker diarization form; it comes before `consent`), `consent` (for `mistral` no `stream` agreement for its provider and host; for `pyannote` no `stream` agreement for pyannoteAI's host, also when a `batch` agreement exists), `config` (`pyannote` only: the saved endpoint or model isn't valid). With `pyannote` the reasons are `off`, `key`, `config` and `consent`, in that order after `off`. |
| `detail` | The English error behind `runtimeFailed` and `modelDamaged`, for Error details, whether `reason` or `postMeetingReason` has it; else `null`. |
| `postMeetingEngine` | The diarizer Rukoo's "Identify speakers" and "Diarize again" would use now (`speakers.diarize`, PROTOCOL.md): `config.meetings.diarizationProvider`, `nemotron` or `pyannote`. |
| `postMeetingReady` | That diarizer can run: Nemotron runs on this computer, or pyannoteAI has a key, a valid endpoint and model, and a `batch` or `stream` agreement. The same value as `status.diarization.ready` on the bridge. |
| `postMeetingReason` | Why not, or `null`: for Nemotron `platform`, `cpu`, `runtime`, `notPublished`, `runtimeFailed`, `model` or `modelDamaged`; for pyannoteAI `key`, `config` or `consent`. Never `off`: the live switch doesn't stop diarization the user starts. |
| `consent` | What pyannoteAI's audio needs now, live-aware: `state` `not_needed` (Nemotron, or a pyannoteAI endpoint on this computer), `granted` or `required`; `mode` `stream` while `liveSpeakers` is on and the meeting model has no diarization of its own, else `batch`, and `null` when not needed; `host` the endpoint's host, or `null`. The page asks with the text for that mode. |
| `batchConsent` | The same for uploads of finished meetings alone: `mode` `batch` or `null`. A `stream` agreement grants it too. |
| `missing` | With `cpu`, the missing features in lower case, such as `["bmi2"]` or `["dotprod"]`; else `[]`. |
| `cpu` | This processor's features. Windows reports the x86-64 build's four (`avx2`, `fma`, `f16c`, `bmi2`) and macOS the arm64 build's three (`neon`, `dotprod`, `fp16`); the features of the other platform are `false`. |
| `runtime` | The NeMo runtime Nemotron would use, while it can run: `location` `voice` (Voice's own copy: next to the exe, or in its bundle's `Contents/Resources` on macOS), `ownkey` (Ownkey's copy, read only, Windows only) or `dev` (`RUKOO_VOICE_NEMO_DIR` in a development copy), `commit`, the NeMo-Speech.cpp commit's first seven characters, and `gpu`, whether the runtime includes a GPU backend library. On Windows this includes a verified `nemo_speech_vulkan\` alongside the CPU folder. The worker reports actual GPU initialization in its `load` reply and in `--self-test --gpu`. `null` otherwise. |
| `live` | One entry per meeting that is transcribing: `mode` `nemotron`, `mistral`, `pyannote` or `off`; `state` `off`, `starting`, `matching`, `listening`, `catchingUp`, `restarting`, `finished` or `failed`; `speakers`, the voices labelled so far; `reason`, the code a meeting in mode `off` labels without (the codes above, `stream`, `noCall` for a meeting that records no call track, or `upgrade` for a meeting that a Voice without speaker labels started); `workerPid`, the worker's process id in a development copy, else `null`. `failed` means labels stopped for that meeting while its recording and transcription go on. |

A meeting keeps the labels it started with: a change of the switch, the model, the meeting provider or the diarization provider applies to the next meeting. A finished meeting is diarized with the provider saved when the user starts it.

Settings shows speaker diarization right under the Meeting transcription form, and the same on the Speaker labels page (`?page=speakers`) with a row back to Meeting transcription. A meeting model with diarization built in gets a "Built-in speaker diarization" callout with the live switch, then a "Post-meeting diarization" card for the provider; any other model gets "No built-in speaker diarization" and the provider's card with the live switch. The same answer also shows right under the Meeting transcription form's Model field, where it follows the model as it is typed. Under the provider choice, a line says where each operation sends audio whenever any audio leaves the computer, such as "Transcription stays on this computer. Speaker labels stream call audio to pyannoteAI.", so Orukeet's and Nemotron's local promises cover only their own operation. Back from either page asks "Discard changes" or "Keep editing" when the diarization form holds changes Save hasn't applied. The top page's Speaker labels row shows who labels new meetings (Mistral Realtime, Nemotron or pyannoteAI), Unavailable with the reason, "Manual · <provider>" while the switch is off and `postMeetingReady` is true, or Off.

### Command `settings_rolling`

Windows Settings calls `invoke('settings_rolling', { action })` with `start`, `stop`, `save` or `clear`. Save makes a folder of the last five minutes and returns its name, also while recording is off or paused; the others return an empty string. Clear removes every screenshot of the history, and recording goes on if it was on. In the state, `rolling.on` is the switch and `rolling.state` what happens now: `off`, `waiting`, `recording` or `disk` (too little free space). `rolling.meeting` says a meeting pauses it: the switch can then only go off. `rolling.bytes` is what the history takes, `rolling.folder` where it goes and `rolling.clips` whether that folder is there to open. The folder, `rolling.keep` and `rolling.onLaunch` persist; stopping leaves them unchanged. `busy` means a conflicting operation, `protection` means a connected app didn't confirm window protection, `rolling_failed` means capture or deleting failed, `save_failed` means the folder could not be written, `no_video` means the folder is there without its video, and `nothing_recorded` means the last five minutes hold nothing.

### Command `settings_set`

`invoke('settings_set', { key, value })` → nothing. Saves one value from the table above, applies it at once and emits `settings://state`. A key change updates the keys sampled by the hotkey poller; `ui.language` and `ui.theme` re-resolve the language and theme for Settings and the pill at once; `ui.pillEdge` and `ui.hidePillFromCapture` take effect at the pill's next show; `startAtLogin` writes or removes the Run value.

Errors: `same_key` when the key is already the dictation, rewrite or stop key (the page greys those out, the app checks again), `dev_mode` for `startAtLogin` in dev mode, `invalid_value` for a value outside the table.

`meetings.liveSpeakers` and `meetings.speakersGpu` save at once from the diarization card, as other switches do. Turning `meetings.liveSpeakers` on with pyannoteAI and only a `batch` agreement saves it, and `speakers.reason` stays `consent` until the user agrees again: the page then shows the streaming checkbox empty with a line that the agreement covered uploads only. One exception: while the diarization form has a provider chosen and not saved, or a pyannoteAI endpoint on another host, the live switch doesn't go through `settings_set`. The page stages it with the form, shows the staged value, the agreement for it and "Not saved", and Save sends it as `liveSpeakers` with `settings_save_provider` (`target: "diarization"`), so the switch never applies to the saved provider while the form shows another, such as streaming to a saved pyannoteAI while Nemotron is chosen. No diarization setting other than these two goes through `settings_set`, and the pyannoteAI key never does.

### Command `settings_save_provider`

`invoke('settings_save_provider', { save })` → nothing, once saved. One provider form, checked and saved as a whole, like Ownkey's Save.

```json
{ "target": "meetings", "provider": "mistral", "endpoint": "https://api.mistral.ai/v1/audio/transcriptions", "model": "voxtral-mini-latest", "apiKey": null, "consent": true }
```

| Field | Meaning |
|---|---|
| `target` | `transcription`, `rewriting`, `meetings` or `diarization` |
| `provider` | An id from `providers.audio` (transcription, meetings), `providers.rewrite` (rewriting) or `providers.diarization` (diarization) |
| `endpoint`, `model` | Trimmed. For `orukeet`: `""` and `orukeet-onnx-int8`. |
| `apiKey` | For `diarization`, see below. At one of the provider's own hosts (`providers.keyHosts`): `null` or `""` sends that provider's key from the API keys page, or, while the form keeps its provider and server, the key it sends now, an own key included; a string becomes that provider's key, as `settings_save_key` saves it, and this form sends it. The page sends `null`. At any other server, a custom one included: `null` keeps the saved key, `""` saves none, a string replaces it, and the key belongs to that server. A key is never carried to another provider or server: when the provider or the endpoint's scheme, host or port differs from the saved one, `null` means the provider's key at its own host, or none. |
| `language` | `transcription` only; `auto` for Orukeet. |
| `consent` | `meetings` only. `true` saves `consent: { provider, host, mode }` with the host of `endpoint` and the mode of `model`; `false` clears it. |

The app repeats Ownkey's checks (ownkey-dictation.md 13.8) and rejects with `need_endpoint_model` when a cloud provider lacks an endpoint or a model. A realtime model is for meetings only: `transcription` and `rewriting` reject a model whose name starts with a `streamingPrefix`, from any provider, with `invalid_value`, "Realtime models work for meeting transcription only." For `transcription` with Orukeet it loads and checks the model before it commits, so a broken model never becomes active; the page shows "Loading Orukeet" until the promise settles. A failure keeps the old settings and rejects with the reason in `message`.

The speaker diarization form saves with `target: "diarization"`:

```json
{ "target": "diarization", "provider": "pyannote", "endpoint": "https://api.pyannote.ai/v1", "model": "precision-3", "apiKey": null, "consent": true, "liveSpeakers": null }
```

- `liveSpeakers`: `true` or `false` saves `meetings.liveSpeakers` with the provider, in the same commit and before the app works out which agreement `consent: true` stores, so `liveSpeakers: false` with `consent: true` stores a `batch` agreement and `true` a `stream` one (unless the meeting model has diarization built in). `null`, or no `liveSpeakers`, keeps the saved switch. The page sends a value only when it staged the switch with an unsaved provider (see `settings_set`), else `null`. A rejected save changes nothing, the switch included.
- `nemotron`: the page sends `endpoint: ""`, `model: ""`, `apiKey: ""` and `consent: false`. The app ignores endpoint, model and key and saves them empty, which removes a saved pyannoteAI key; `consent: false` clears `diarizationConsent`. The page says so above Save when a key is saved.
- `pyannote`: `endpoint` is trimmed, a trailing `/` dropped, and `""` means the default; it must be `https://`, or `http://` to `localhost`, `127.0.0.1` or `::1`. `model` must be one of `providers.diarization[].models`. `apiKey`: `null` keeps the saved key, but only while the provider and the endpoint's host stay the same, else no key is saved, as for the other targets; `""` saves none; a string replaces it. `consent: true` stores the agreement the saved settings need, `{ "provider": "pyannote", "host", "mode" }` with `mode` `stream` when `liveSpeakers` is on and the meeting model has no diarization of its own, else `batch`, unless the stored agreement covers that already (a `stream` agreement covers `batch`), which then stays; `false` clears it; `null`, or no `consent`, keeps the stored agreement while the provider and the endpoint's host stay the same, as for `apiKey`, and clears it otherwise. The page sends `true` or `false` only when the user changed the checkbox, and `null` otherwise, also for an endpoint on this computer, which needs no agreement: a Save of the model or the key never takes back an agreement for uploads while live labels ask for a streaming one. An empty `model` means `precision-3`.
- Errors: `invalid_value` with an English `message` for an unknown provider, an endpoint that isn't `https://` (or loopback `http://`) or a model pyannoteAI doesn't offer. The page shows "Couldn't save" and the message behind Error details, and keeps the form as typed.

The pyannoteAI disclosure says what goes where: with `mode` `stream` the call audio as a stream while a meeting records and the call and microphone audio of the meetings the user diarizes, with `batch` only the latter; never the transcript, notes or agent chats; and pyannoteAI's retention: uploaded files deleted after 48 hours and job results after 24 hours, live streams not stored and processed in the EEA, audio never used to train models. Its checkbox reads "Stream call audio during meetings and upload recordings I choose to diarize to pyannoteAI at {host}" for `stream`, and "Upload recordings I choose to diarize to pyannoteAI at {host}" for `batch`.

Consent for meeting transcription: the page shows the disclosure and its checkbox when the provider isn't Orukeet and the endpoint's host isn't `localhost`, `127.0.0.1`, `::1` or `0.0.0.0`, which is Ownkey's rule for when to ask. For a realtime model the disclosure says the meeting streams and that clips of up to 15 s per voice go out after a reconnect, and the checkbox reads "Stream meeting audio to …". The app uses the same rule to decide whether a meeting's transcription may start: valid consent names the saved provider, the host of the saved endpoint and the model's mode. Without it, the meeting records and its transcription, and with a realtime model its labels, wait.

### Command `settings_save_key`

`invoke('settings_save_key', { provider, key })` → nothing. Saves a provider's API key from the API keys page: `provider` is an id from `providers.keys`. The features at the provider's own hosts that sent its previous key, or had none while it had none, send the new one from then on; a feature with its own key, or one at another server, keeps what it sends. The key never comes back to the page; `apiKeys.<provider>.saved` and those features' `keySaved` turn `true`. On a first setup (`dictation.firstSetup`) with Orukeet's model missing, when the provider has a `defaultModel` for dictation, the page offers under the key field, ticked, to switch dictation to it. After the key is saved it checks again that dictation is still on Orukeet without the model, then calls `settings_save_provider`. An established profile gets no offer; it keeps the "Use Mistral" button under the feature. Rejects with `invalid_value` for a provider outside `providers.keys`, an empty key, one over 1,024 characters or one with a line break, and with `failed` when `config.json` can't be saved. It doesn't check the key with the provider; a wrong key fails the next request with `auth`.

### Command `settings_remove_key`

`invoke('settings_remove_key', { target })` → nothing, at once.

- A provider id from `providers.keys` removes that provider's key, and the features that sent it send none. A feature with its own key keeps it. The API keys page asks first while a feature sends the key.
- `transcription`, `rewriting` or `meetings` drops the key that feature sends: a custom server's key goes, and a feature with an own key from before sends its provider's key from the API keys page from then on.
- `diarization` deletes the speaker diarization form's key: the pyannoteAI key for `diarization` (`meetings_diarization_api_key`), which isn't on the API keys page. That form has its own Save, so the page names that button "Remove saved key" and first confirms that the key goes at once and cloud speaker labels stop until a new key is added. Without its key pyannoteAI's `speakers.reason` and `postMeetingReason` become `key`.
- `sync` removes the bucket's secret. That pauses uploads until Test connection passes again; the switch stays on.

### Command `settings_test_diarization`

`invoke('settings_test_diarization', { endpoint, apiKey })` → `{ "ok": true }`. Two arguments, as `settings_sync_key` takes them: `fn settings_test_diarization(endpoint: String, api_key: Option<String>)`. Runs pyannoteAI's key check (`GET {endpoint}/test` with the key, `PyannoteConfig::test_connection`) without saving anything.

- `endpoint`: the form's endpoint, trimmed; `""` means `https://api.pyannote.ai/v1`. The same rule as Save: `https://`, or `http://` to this computer.
- `apiKey`: the typed key, or `null` for the saved key. The saved key is used only when the saved provider is pyannoteAI and the endpoint's host is the saved one; otherwise the command rejects with `config`, "Enter the API key to test."
- Rejects like `settings_list_models`: `auth` (401 or 403: the key is wrong or revoked), `network`, `timeout`, `provider` (another refusal, such as 402 "pyannoteAI subscription or credits required." or a rate limit) or `config` (an endpoint that isn't valid, or no key), with an English `message` that never contains the key.

The page enables Test connection once a key is typed or a saved key applies, shows "Testing…", then "pyannoteAI accepts this key" or its own text for the code with the message behind Error details, and drops a result whose endpoint or typed key changed meanwhile.

### Command `settings_list_models`

`invoke('settings_list_models', { request })` → `["mistral-small-latest", …]`, sorted, without duplicates (ownkey-providers.md 6).

`request` is `{ "target", "provider", "endpoint", "apiKey" }`. `apiKey: null` uses the key `target` sends when `provider` and the endpoint's server are its saved ones, else the provider's key from the API keys page when `endpoint` is one of its own hosts, else none, so a model list never takes a key to an unsaved endpoint it doesn't belong to. Rejects with `auth`, `network`, `timeout`, `provider` or `config`. The page drops a result that arrives after the user changed the provider, endpoint or key.

### Command `settings_model`

`invoke('settings_model', { model, action })` → nothing; progress arrives through `settings://state`.

- `model`: `orukeet` or `nemotron`.
- `action`: `download` (Orukeet into the chosen model folder or Voice's own `models/`, Nemotron into Voice's own `models/`), `cancel`, `remove`. `remove` rejects with `not_removable` unless the model's `removable` is true, and for `nemotron` with `busy`, "A meeting is labelling speakers with this model.", while a `speakers.live` entry in mode `nemotron` isn't `finished`, `failed` or `off`.

### Command `settings_choose_folder`

`invoke('settings_choose_folder', { purpose })` → the chosen path, or `null` when the user cancelled. Opens the system's folder picker and saves the choice itself. On Windows, `clips` sets the folder of the screen history, also while it records. For models, `models` sets `local.modelFolder` (Ownkey's dialog title was "Choose model download or existing model folder"). `recordings` comes later than 0.1: Voice 0.1 keeps meetings in its data folder (`storage.folder`) and rejects it with `invalid_value`, so Settings > Storage offers Open folder there, not Browse.

### Command `settings_open_folder`

`invoke('settings_open_folder', { folder })` → nothing. Opens Explorer at `logs`, `bridge` (the discovery file's folder), `recordings`, `clips` or `models`.

### Command `settings_open_link`

`invoke('settings_open_link', { link })` → nothing. Opens a fixed address in the browser. The page never sends a URL; the app keeps the table: `orukeet` → `https://huggingface.co/oruk/orukeet`, `nemotron` → `https://huggingface.co/nvidia/Nemotron-3-Diarization`.

### Command `settings_open_permission`

`invoke('settings_open_permission', { permission })` → nothing. Only the macOS build has this command: it opens that permission's pane in System Settings. `permission` is an id from `permissions`. The page names a permission, never a URL; the app keeps one table. Checked on macOS 27:

| `permission` | System Settings pane |
|---|---|
| `microphone` | `x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone` |
| `systemAudio` | `x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture` |
| `inputMonitoring` | `x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent` |
| `accessibility` | `x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility` |
| `screenRecording` | `x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture` |

The system audio permission shares the Screen & System Audio Recording pane, whose "System Audio Recording Only" section covers it; Apple lists no separate pane. The pane names here and in Settings are macOS 27's; macOS 26 and earlier called three of them "Accessibility", "Screen Recording" and "System Audio Recording". Rejects with `invalid_value` for an id outside the table. For `screenRecording` the app first asks macOS for the permission with `CGRequestScreenCaptureAccess`, at most once per app run and only while Voice doesn't have it: macOS lists an app under Screen & System Audio Recording only once it asked, so this puts Voice there, switched off, and shows the system's prompt once. The app asks the same way when a meeting with the screen on starts without the grant, and never at startup.

### Command `settings_clean_preview`

`invoke('settings_clean_preview', { preview })` → the cleaned text. `preview` is `{ "text", "enabled", "languages", "custom" }`. The app runs `voice_core::cleanup` with those values without saving them, so the Filler words preview shows the real cleanup.

### Command `settings_check_updates`

`invoke('settings_check_updates')` → the new `updates` object, `{ "state", "version" }`. Checks now, also when `updates.check` is off, because the user asked. Reads only `voice-v` tags.

### Command `settings_new_token`

`invoke('settings_new_token')` → nothing. Makes a new bridge token, rewrites the discovery file and closes the connected clients, which reconnect with the new file (PROTOCOL.md, Connecting).

### Command `settings_import_ownkey`

`invoke('settings_import_ownkey')` → the new `report`. Reads `%APPDATA%\Ownkey\config.json` and never writes to Ownkey's folders. Rejects with `dev_mode` in dev mode, where the import runs only with `--import-ownkey <copy>`, and with `not_found` when Ownkey's config is missing. The page asks before it imports over an earlier import.

### Command `settings_sync_test`

`invoke('settings_sync_test')` → `{ "otherKeys": 0 }` when Voice can write, read, list and delete in the bucket of `config.storage.sync` with the saved secret, and start and abort a multipart upload. It marks the fields as tested. Rejects with `endpoint`, `network`, `auth`, `bucket`, `clock`, `permission`, `no_secret` or `failed`, with an English `message` for Error details.

### Command `settings_sync_save_secret`

`invoke('settings_sync_save_secret', { secret })` → nothing. Keeps the bucket's secret access key with the platform's protector, DPAPI on Windows and the login keychain on macOS, readable only by this user and never in `config.json`, and pauses uploads until Test connection passes again; the switch stays on. Rejects with `invalid_value` for an empty secret or one over 1,024 characters, `failed` when the protector can't save it or `config.json` can't be saved. The passed test leaves `config.json` before the secret changes, so a failed save keeps the secret that was tested. `settings_remove_key({ target: "sync" })` removes it. The page calls it when the secret's field loses focus and keeps no copy.

### Command `settings_sync_key`

`invoke('settings_sync_key', { action, code })`:

- `show` → `{ "code": "RKV1-…", "id": "0f1e2d3c" }`. Makes the key when there is none. Rejects with `recording_screen` while a meeting records the screen, with `key` when Voice can't open its encryption key on this computer, for instance after a Windows password reset or with the login keychain item gone, and with `key_denied` when macOS's keychain refused Voice the item (the key is fine; the page asks the user to allow Voice). Waits while macOS shows the keychain dialog.
- `saved` → nothing: the user saved the code; `sync.key.exported` becomes `true`. Rejects with `key` when there is no key, or Voice can't open it.
- `import` with `code` → `{ "id" }`: this computer uses that key from now on. Rejects with `invalid_value` for a code that isn't a key, `key_in_use` once this computer uploaded meetings with its own key, `key_denied` while macOS's keychain refuses Voice its current key (that key still opens once allowed, so it isn't replaced unchecked), and `recording_screen` while a meeting records the screen.
- `retry`, macOS only → nothing, at once: Voice reads its key and the bucket secret again on the sync worker's thread and tries the bucket again. The page's Try again after `key_denied`; `sync.state` is `unlocking` while macOS asks, then `idle` (or another state), or `key` with `key_denied` again.

The page shows the code only in its dialog, with the window hidden from capture (`settings_protect`), and closes the dialog when `sync.screenRecording` turns true.

### Command `settings_sync_key_copy`

`invoke('settings_sync_key_copy')` → nothing. Puts the recovery code on the clipboard, hidden from clipboard history and cloud clipboard, and clears it after 60 seconds if it is still there. Rejects with `key` when Voice can't open its encryption key on this computer. The page never gets the code from this command and never uses `navigator.clipboard`.

### Command `settings_protect`

`invoke('settings_protect', { on })` → nothing. `true` hides the Settings window from screen capture and screen sharing, as the pill is hidden; `false` shows it again. The Storage page uses it while a key dialog is open. Closing the window resets it.

### Command `settings_sync_restore`

`invoke('settings_sync_restore', { action })`:

- `list` → `{ "meetings": [ { "id", "title", "startedAt", "duration" } ] }`: the meetings in the bucket that aren't on this computer. Rejects like `settings_sync_test`, or with `off` when sync is off.
- `start` → nothing. Restores those meetings' text now and their audio when it's needed; progress in `sync.restore`.

### Command `settings_close`

`invoke('settings_close')` → nothing. Escape on the top page closes the window.

---

## Mock pages

`node voice/ui/dev/serve.js` serves this folder on 127.0.0.1 and prints the address. The pages need a server: they are ES modules and load their catalogs with `fetch`, and neither works from `file://`.

| URL | Shows |
|---|---|
| `pill.html?mock=<state>&theme=light&lang=nl&backdrop=1` | One pill state; `<state>` is a key of `STATES` in `mock/pill.js`, such as `meeting-screen-button` or `meeting-frames-dropped`. `backdrop=1` draws a document behind the pill, `hit=1` outlines the stop and monitor windows from the last `pill_layout`, `edge=top`, `dev=1`. A click on the monitor button moves to the next demo monitor. |
| `pill.html?mock=dictation`, `mock=meeting`, `mock=cycle` | A dictation; a meeting with a two-step stop you can click; every state in turn |
| `dev/gallery.html?theme=dark&lang=en` | Every pill state side by side |
| `settings.html?mock=1&page=meetings&theme=dark&lang=nl` | Settings at a page or group; `page=keys` is API keys |
| `&platform=macos&permissions=granted`, `denied`, `notAsked`, `mixed` | The macOS Permissions group in that state, Mac key names, and only the keys a Mac keyboard has |
| `&scenario=fresh`, `busy`, `cloud`, `failed`, `dev`, `nokey`, `ownkey`, `cleared`, `ollama` | First start; a download with Ownkey on the same keys; cloud meeting transcription without consent; failures; a development copy; dictation and rewriting on Mistral without a key and Orukeet not downloaded; everything on Mistral with rewriting and meetings on another key each from before keys were shared; everything on Mistral with rewriting's key removed in an older Voice; rewriting on Ollama at this computer with its own key and an Ollama cloud key on API keys |
| `&features=screen` | The Settings of the features listed (`screen`, `speakers`, `sync`, comma-separated), as the engine lists them in `state.features` |
| `&noEncoder=1`, `&noOcr=1`, `&screenUnavailable=1` | Screen recording on a computer without a hardware video encoder, without an OCR language, or on a Windows that can't capture; each turns on `features.screen` |
| `&later=1` | Every feature's Settings (`features` all `true`): screen recording, speaker labels, bucket sync. Without it the mock's `features` are `false`, except those named in `&features=screen,speakers,sync` and those a scenario parameter of their own turns on. |
| `&speakers=ready`, `off`, `platform`, `cpu`, `runtime`, `notPublished`, `runtimeFailed`, `model`, `modelDamaged`, `key`, `consent`, `mistral`, `stopped` | Speaker labels in that state, with `features.speakers` on: ready with Nemotron; the switch off; each reason labels can't run; Mistral's realtime model without its key, without and with a stream agreement; a meeting whose labels stopped |
| `&meetingModel=realtime`, `batch`, `orukeet` | The meeting model, with `features.speakers` on: Mistral's realtime model with its key and stream agreement (speaker diarization built in), Mistral's `voxtral-mini-latest` with its key and agreement, or Orukeet (none built in) |
| `&diarization=nemotron`, `pyannote`, `pyannote-nokey`, `pyannote-noconsent`, `pyannote-batch` | The diarization provider, with `features.speakers` on: Nemotron; pyannoteAI with a key and the agreement its settings need; without a key; without an agreement; with an agreement for uploads only, which doesn't cover live labels. Combine with `&meetingModel=`. |
| `&diarizationTest=network`, `timeout`, `provider` | `settings_test_diarization` fails with that code. Without it, the test passes for the key `pk-ok`, which a saved key in the mock is, and fails with `auth` for any other. `window.__settingsMockDiarizationTest` does the same from a script. |
| `&sync=fresh`, `tested`, `on`, `live`, `retrying`, `failing`, `paused`, `unavailable`, `key`, `key-denied`, `unlocking`, `restore`, `restore-failed` | Bucket sync on Storage: nothing filled in; tested and still off; up to date; a meeting uploading; the bucket out of reach; the bucket refusing, with files lost; a new secret waiting for Test connection, with files waiting; the switch on while the sync store didn't open; an unreadable key; a key macOS's keychain refused, whose Try again goes through `unlocking` to up to date; waiting for the system to open the key, the keychain dialog on macOS; meetings to restore; a stopped restore. `&sync=1` is `on`. Test connection fails for the bucket `fail` and finds another key in the bucket `shared`. |

`node voice/ui/dev/screenshots.js <outDir>` saves every pill state and every Settings page in both themes and languages, a narrow window and the dialogs, through the repository's Electron, without taking focus. Keep the images out of Git; they go on the GitHub issue.

`node voice/ui/dev/check.js` runs behavior checks against the mocks the same way (`node voice/ui/dev/check.js <text>` runs the checks whose name contains the text): typed text surviving redraws, consent asked again for another provider, host or way of sending, keys never carried to another provider, a key entered once on API keys reaching every feature on its provider and never going back to the page, a key never going to another server, dictation switching with the key on a fresh install, the one-click fix and its consent dialog for meetings, own keys kept through Save and Remove, a key an older Voice removed staying removed, an open window moved to a page, speaker labels' reasons and switch, speaker diarization (the built-in callout following the meeting model as it is typed, Nemotron and pyannoteAI switched and saved, the live switch and GPU checkbox, the live switch staged with an unsaved provider and saved with it as `liveSpeakers`, pyannoteAI's agreement following the live switch, the audio route line, its key never going through `settings_set`, Test connection and the confirmed Remove saved key, Back asking before it discards changes, the Speaker labels page and row, English and Dutch), the screen row and its notes, the bucket secret never going through `settings_set`, the sync switch waiting for Test connection, the key dialogs' screen protection and clean-up, the stop and monitor buttons' layout report, the screen notices, the snapshot shape check and reduced motion. `test/voice-ui-tokens.test.js` and `test/voice-ui-i18n.test.js` run with `npm test`.
