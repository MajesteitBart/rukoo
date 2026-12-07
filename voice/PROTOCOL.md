# Rukoo Voice bridge protocol, version 2

Rukoo Voice records meetings and Rukoo shows them. This document is the contract between the two: how Rukoo finds Voice, how it connects, and the events and commands they exchange. Voice implements it in `voice/crates/voice-protocol` and `voice/crates/voice-bridge`, Rukoo in `src/main/voice/`. A change here needs the matching change on both sides in the same pull request, and both sides test against the same examples in [fixtures/protocol-vectors.json](fixtures/protocol-vectors.json).

Your agent never talks to Voice. It reaches a meeting through Rukoo's MCP tools.

## Encoding

- Every message is one UTF-8 JSON object in one WebSocket text frame. Field names are camelCase.
- Wall times are milliseconds since the Unix epoch, in fields ending in `At`, such as `startedAt`.
- Meeting time is milliseconds since the meeting started, as an integer, in the fields `at`, `start`, `end` and `until`. Audio and screen share this clock, so a passage and a frame with the same meeting time happened together. Pauses don't stop the clock.
- A meeting id is `m-`, the start time in UTC as `YYYYMMDD-HHMMSS`, a dash and four lowercase hex digits: `m-20261030-171203-4f2a`.
- Tokens and instance ids are base64url without padding (RFC 4648 §5).
- A peer ignores fields it doesn't know.

## Finding Voice

Voice writes a discovery file when it starts and removes it when it quits:

```json
{
  "protocol": 2,
  "minProtocol": 2,
  "port": 49821,
  "token": "q7hR0lJ3x2b8Yc5vN1mK4sT9wE6uA0dF3gH2jL5pZ8o",
  "pid": 12345,
  "instance": "Vb3kQ9m2X7pL1sR4tY8wZQ",
  "voiceVersion": "0.1.0",
  "startedAt": 1793000000000
}
```

- `port` is the WebSocket port on `127.0.0.1`. Voice never listens on another address.
- `token` is 32 random bytes, made fresh every time Voice starts.
- `instance` is 16 random bytes, made once per Voice data folder. It changes only when the data folder is new, which also restarts the sequence numbers.
- `pid` is Voice's process id. Rukoo may use it to tell a stale file from a running Voice, but it decides by connecting.

Only the user's account can read the file. On Windows it lives in the user's profile and Voice gives it an access list that grants only that user. On macOS and Linux it has mode `0600` in a folder with mode `0700`. Voice writes it to a temporary name and renames it into place, so Rukoo never reads half a file.

### Where the file is

Both apps work out the same path.

1. If `RUKOO_VOICE_BRIDGE` is set, it is the full path of the file. Both apps use it.
2. Otherwise Voice uses `bridge.json` in its data folder: `RUKOO_VOICE_DATA_DIR` when set, otherwise the default folder: `%LOCALAPPDATA%\Rukoo Voice` on Windows, `~/Library/Application Support/Rukoo Voice` on macOS and `$XDG_STATE_HOME/rukoo-voice` on Linux, where `XDG_STATE_HOME` defaults to `~/.local/state`.
3. Otherwise Rukoo uses `voice-bridge.json` in its profile when `SEM_DATA_DIR` is set, and `bridge.json` in Voice's default folder when it isn't. Rukoo doesn't read `RUKOO_VOICE_DATA_DIR`.

An empty variable counts as unset. A Voice started with `RUKOO_VOICE_DATA_DIR` and a Rukoo started with `SEM_DATA_DIR` never find the installed apps. To pair two development copies, give both the same `RUKOO_VOICE_BRIDGE`.

## Connecting

Rukoo opens `ws://127.0.0.1:<port>/bridge` and sends `hello` as its first message, within 5 seconds. Voice refuses the upgrade with HTTP 403 when the request carries an `Origin` header, whatever its value. Any web page in a browser can try to open a socket on `127.0.0.1`, and a browser sends `Origin` with every WebSocket request, `null` from a sandboxed frame or a local file among them. Rukoo connects from its main process, which sends no `Origin`.

At most 16 connections wait for their upgrade or `hello` at a time. A new connection closes the oldest of them, so connections that never say `hello` can't keep Rukoo out: Rukoo sends `hello` as soon as the upgrade is done.

```json
{ "type": "hello", "protocol": 2, "token": "…", "client": "rukoo", "clientVersion": "2.2.0", "pid": 4821, "hideWindows": true, "instance": "Vb3kQ9m2X7pL1sR4tY8wZQ", "after": 1041 }
```

- `protocol` is the highest version Rukoo speaks that is also within the file's `minProtocol` to `protocol`.
- `pid` is Rukoo's process id: the process that owns its windows. It is optional, and it is not the discovery file's `pid`, which is Voice's. Rukoo sends it on macOS, and Voice on macOS passes it to its screen process, which can leave that process's windows out of the recording because the system can filter by application there. Without a `pid`, as on Windows, Voice relies on Rukoo hiding its own windows.
- `hideWindows` says what to do with the windows of that `pid`. It is optional, and Rukoo sends it with the `pid`: `true` while "Hide Rukoo from screen recordings during a meeting" is on in Rukoo's Settings › Meetings & Voice, `false` when the user turned it off. Left out, as an older Rukoo does, it counts as `true`. `windows.hide` changes it while the connection lasts.
- A Mac Voice always leaves its own windows out. It also leaves Rukoo's app out by its bundle id, unless a connected Rukoo with that `pid` sent `hideWindows` `false`, so a Rukoo that isn't connected yet, or is starting again, stays out of the recording. A process that one connection hides and another shows stays out. A development Rukoo runs from Electron, whose bundle id says nothing, so only its `pid` keeps it out.
- `instance` and `after` are the instance and the last sequence number Rukoo saw. On its first connection Rukoo sends `null` and `0`.

Voice compares the token in constant time and answers with `welcome`:

```json
{ "type": "welcome", "protocol": 2, "voiceVersion": "0.1.0", "instance": "Vb3kQ9m2X7pL1sR4tY8wZQ", "head": 1052, "oldest": 1, "replay": "partial", "status": { "recording": null, "dictating": false } }
```

Then Voice sends the events Rukoo missed, oldest first, and after them every new event as it happens. `replay` says which events follow:

| `replay` | When | What Voice sends |
|---|---|---|
| `partial` | `instance` matches and `oldest` − 1 ≤ `after` ≤ `head` | the events after `after` |
| `full` | `instance` is `null` or another instance, or `after` is above `head` | every stored event, from `oldest` |
| `gap` | `instance` matches, but `after` < `oldest` − 1: events Rukoo missed were already removed | every stored event, from `oldest` |

With no stored events, `head` is the last number Voice gave out, or 0, and `oldest` is `head` + 1.

After a `gap`, Rukoo asks `meeting.get` for each meeting it shows, also those that are `done`: Voice may have deleted one, and the `meeting.removed` that said so may be among the events Rukoo missed. A `not_found` answer counts as that `meeting.removed`.

A wrong token, an unsupported version or a late or missing `hello` gets an `error` message and the connection closes:

```json
{ "type": "error", "code": "bad_token", "message": "The token doesn't match." }
```

| Close code | `code` | Meaning |
|---|---|---|
| 4001 | `bad_token` | The token is wrong |
| 4002 | `unsupported_protocol` | Voice doesn't speak the requested version |
| 4003 | `hello_timeout` | No `hello` within 5 seconds, or another message first |
| 4004 | `too_many_clients` | Four clients are already connected |
| 1001 | | Voice is quitting |

Voice sends a WebSocket ping every 20 seconds and closes a connection that doesn't answer within 20 seconds. Rukoo reconnects with backoff, starting at 1 second and doubling up to 30 seconds, and starts again at once when the discovery file changes.

A message from Rukoo is at most 1 MiB. A message from Voice is at most 8 MiB.

## Events

Voice sends events. Every event has a sequence number, and Voice stores events, so Rukoo can ask for everything after the last number it saw.

```json
{ "type": "event", "seq": 1042, "event": "passage", "meeting": "m-20261030-171203-4f2a", "createdAt": 1793000000123, "data": { } }
```

- `seq` starts at 1 and goes up with every event, across restarts of Voice. Only a new data folder, which brings a new `instance`, starts it again. A number is never given out twice.
- `meeting` is there for meeting events and missing for the others.
- Applying an event twice gives the same result. Things with an id replace the earlier version with the same id.
- Rukoo ignores event types it doesn't know.
- Voice keeps a meeting's events as long as it keeps the meeting. Of the `status` events it keeps only the newest: a new one replaces the stored one. So the numbers in a replay can skip, and Rukoo doesn't expect them to follow each other. `oldest` in `welcome` is the lowest stored number.

### `status`

What Voice is doing right now. `welcome` carries the same object. Every dictation sends two, so Voice stores only the newest.

```json
{ "recording": "m-20261030-171203-4f2a", "dictating": false, "screenDefault": "frames", "diarization": { "provider": "pyannote", "model": "precision-3", "ready": true } }
```

`recording` is the meeting being recorded or paused, or `null`. `dictating` is true while the user holds a dictation key. `screenDefault` is optional: the `screen` a meeting gets when `meeting.start` leaves it out, one of the values of `meeting.started`. Voice sends a new `status` when it changes.

`diarization` is optional too: the diarizer that `speakers.diarize` would use right now, as Voice's Settings chose it.

- `provider` is `nemotron`, which runs on this computer, or `pyannote`, pyannoteAI's cloud service.
- `model` is `""` for Nemotron, and for pyannoteAI the model Settings chose for finished meetings, such as `precision-3`.
- `ready` is true when it can run now: Nemotron runs on this computer, or pyannoteAI has an API key, settings Voice can use and the user's agreement to upload a meeting's audio, for finished meetings only or also during meetings. When it is false, `speakers.diarize` answers `not_available` with the reason.

A Voice that knows `speakers.diarize` sends `diarization` in every `status` and in `welcome`, and a new `status` when the diarizer, its settings or its readiness change. An older Voice leaves it out: Rukoo then takes it that `speakers.diarize` isn't there and keeps using `speakers.split`.

A Mac Voice that knows `windows.hide` adds `rukooWindows`, what its screen recording does with Rukoo's windows now:

```json
{ "recording": "m-20261030-171203-4f2a", "dictating": false, "screenDefault": "frames", "rukooWindows": { "shown": [4821], "canShow": true } }
```

- `shown` lists the `pid`s of the Rukoo processes whose windows the screen recording keeps in: what the filter of its active stream applies, as its screen process confirmed it. It is empty while nothing records the screen or every Rukoo is left out. After a filter update that failed or didn't answer it also lists the Rukoo that update would have kept in, until the stream has started over. Rukoo says its windows are in a meeting's recording only once its own `pid` is in the list, and that they are out only once it isn't.
- `canShow` is `false` while the screen recording comes from a screen process an older Voice started, reattached after Voice started again: it leaves Rukoo out by its bundle id until it ends, whatever `windows.hide` says. Otherwise it is `true`.
- Voice on Windows and an older Mac Voice leave `rukooWindows` out.

### `meeting.started`

```json
{ "title": "Weekly with Anna", "startedAt": 1793000000000, "tracks": ["mic", "call"], "screen": "off", "startedBy": "rukoo", "context": { "calendarEvent": "abc123" } }
```

- `tracks` are the audio tracks Voice records: `mic` is the user's microphone, `call` the computer's audio output, which holds the other people in a call.
- `screen` is `off`, `frames` or `video`: what Voice records of the screen in this meeting, from `meeting.start` or else Voice's Settings. A Voice that can't record the screen on this computer starts the meeting with `off`. A `video_dropped` mark says when Voice stopped the video, and a `dropped` mark when it stopped recording the screen.
- `startedBy` is `voice` or `rukoo`.
- `context` is the object `meeting.start` passed, unchanged, or `null`. Voice stores it and doesn't read it.

### `meeting.starting`

Voice is about to record the screen in a meeting it started itself, from its pill, its tray or a key.

```json
{ "screen": "frames" }
```

Voice records the audio already. Before it captures the first frame, it waits up to 500 ms for every connected Rukoo to send `meeting.protected`, so Rukoo can hide its windows first. A Rukoo that hides its windows during meetings does so, waits for the next desktop composition and then sends `meeting.protected`; a Rukoo that doesn't hide them sends it at once. With no Rukoo connected, Voice doesn't wait, unless a Rukoo was connected earlier while Voice ran: then Voice waits up to 5 seconds for one to connect, sends it a new `meeting.starting` after its `welcome`, and waits up to 500 ms for its answer.

Voice sends no `meeting.starting` for a meeting Rukoo started, because Rukoo hides its windows before it sends `meeting.start`, nor for a meeting that records no screen. A `meeting.starting` that comes in a replay, up to the `head` of `welcome`, is history, and Rukoo doesn't answer it. `meeting.get` leaves it out.

### `meeting.state`

```json
{ "state": "processing", "at": 3605120, "endedAt": 1793003605120, "reason": "user" }
```

| `state` | Meaning |
|---|---|
| `recording` | Voice records |
| `paused` | Voice records nothing until it resumes; the clock keeps running |
| `processing` | Recording ended; Voice is still transcribing what it recorded |
| `done` | Every recorded second is transcribed |
| `failed` | Voice can't finish the transcript; `reason` says why. The audio stays |

- `at` is the meeting time of the change.
- `endedAt` comes with `processing` and with every state after it.
- `reason` comes with `processing` and `failed`: `user` when someone pressed Stop, `rukoo` when Rukoo sent `meeting.stop`, `interrupted` when Voice found the meeting cut off at its next start, `limit` when the meeting reached Voice's length limit, `retry` when Voice transcribes a `failed` meeting again, or an error text for `failed`.
- A `failed` meeting goes back to `processing` with the reason `retry` when Voice takes it up again: after `meeting.retry`, or at its next start once its Settings let it transcribe. A try that fails again sends `failed` again, with that try's reason.

### `speaker`

A voice in the meeting, as Voice labels it.

```json
{ "id": "call-1", "track": "call", "label": "Speaker 1" }
```

The user's microphone is the speaker `mic` with the label `You`. Voice hears it as one voice until the user splits it with `speakers.split` or `speakers.diarize`, which give the other people at the microphone ids of their own:

- After a split, the voice Voice takes for the user keeps `mic`: the voice heard most while the user dictated, else the one that spoke longest. The others get `mic-2`, `mic-3` and so on, in the order Voice first heard them, labelled `Microphone 2`, `Microphone 3` with the same number.
- Rukoo decides how to show them. It can show another microphone voice as the user, or the whole microphone as one voice again, without telling Voice.

The call track's speakers depend on speaker labels in Voice's Settings:

- Without labels, the whole call is one speaker, `call-1`, labelled `Speaker 1`. Voice sends it when the meeting starts.
- With labels, each voice Voice tells apart gets its own id, `call-1`, `call-2` and so on, labelled `Speaker 1`, `Speaker 2` with the same number. Voice sends a speaker right before the first passage that names it, so a meeting can show only `You` until someone on the call speaks. Numbers follow the order in which Voice first heard each voice; a number can be missing when a voice never got a passage. Labels come from Nemotron on this computer, from pyannoteAI's live service when Settings chose it, or from Mistral's realtime model when it transcribes the meeting.
- After the meeting, `speakers.diarize` can tell the call's voices apart too, also in a meeting recorded without labels. It numbers them `call-1`, `call-2` and so on in the order of each voice's first words.
- An id belongs to one voice for the whole meeting, also when Voice's labelling restarts during the meeting, and Voice never gives it to another voice. The one exception is a run of `speakers.diarize` on the call: the first one after the meeting, which also renumbers the ids labels gave the call while it recorded, and every run with `force`. Such a run numbers the track's voices anew, so an id may name another voice afterwards: see `speaker.removed`. Voice can still hear one person as two voices, and Rukoo then shows two speakers.
- A `speaker` event for an id Rukoo already has carries the same `track` and `label`.

Rukoo owns the names people give speakers; Voice never learns them. Rukoo keeps a name on the speaker id, so it follows every passage that has that id.

### `speaker.removed`

```json
{ "id": "call-3" }
```

A speaker is gone from the meeting. Voice sends it only after a run of `speakers.diarize` left this id without passages: a run with `force`, or the first run on a track, which on a call labelled during the meeting replaces the ids those labels gave. Before it, Voice has sent a `passage` at a higher revision for every passage whose speaker changed, so no passage Rukoo has names the id any more. A later `speaker` may give the id to another voice, and an id that stays may now belong to another voice than before the run, so a name Rukoo kept on such an id may no longer fit, after the first run as after a forced one. An older Rukoo ignores the event and keeps the speaker without passages.

### `passage`

A stretch of transcript.

```json
{ "id": "call-000065320", "track": "call", "speaker": "call-1", "start": 65320, "end": 71880, "text": "Let's move the launch to Thursday.", "revision": 1, "dictation": false, "language": "en" }
```

- `id` is the track, a dash and the start in milliseconds as nine digits. It stays the same when Voice transcribes the passage again.
- A passage with a higher `revision` replaces the one Rukoo has. Voice sends a new revision when a better transcript or a settled speaker arrives.
- When newer text of the meeting from another computer replaced its transcript, Voice sends each passage whose words changed. One whose revision isn't higher than the one Rukoo has, because this computer changed it too, first gets the next revision after Rukoo's, so any Rukoo takes it and keeps its correction.
- `speaker` is a speaker id, or `null` while Voice doesn't know. With speaker labels, a call passage can arrive with `null` when Voice couldn't tell whose words they were, and a later revision can name the speaker. Voice never moves a passage from one speaker id to another, with two exceptions: `speakers.split` moves a microphone passage from `mic` to the voice that said it, or cuts it where the voice changes, and `speakers.diarize` does that on either track, also again with `force`.
- `dictation` is true when the user was dictating into another app while the meeting recorded. Those words reached the call, but weren't part of the conversation.
- `language` is a BCP 47 code when the recognizer reports one, otherwise `null`.

### `passage.removed`

```json
{ "id": "call-000065320" }
```

Voice removed a passage, for example when it transcribed a stretch again with other boundaries, or when newer text of the meeting from another computer replaced its transcript without it.

### `mark`

Something that happened at a moment in the meeting.

```json
{ "id": "k-3", "kind": "gap", "at": 120400, "until": 126900, "track": "mic", "detail": "device", "label": null }
```

| `kind` | Meaning | `until` | `detail` |
|---|---|---|---|
| `user` | Someone marked this moment | `null` | `null` |
| `dictation` | The user dictated into another app | end of the dictation | `null` |
| `gap` | The track has no audio | end of the gap | `crash`, `device` or `suspend` |
| `device` | The track moved to another device; `label` is its name | `null` | `default`, `reconnected` or `lost` |
| `dropped` | Voice stopped recording the screen, to keep recording audio | `null` | `disk`, `encoder`, `device`, `capture`, `permission` or `crash` |
| `video_dropped` | Voice stopped the screen video, to keep recording audio; the frames go on | `null` | `disk`, `encoder` or `device` |
| `screen_gap` | The screen has no frames | end of the gap | `locked`, `crash`, `device` or `monitor` |
| `monitor` | Voice moved the screen recording to another monitor; `label` is its name | `null` | `user` or `lost` |
| `silent` | From a Mac Voice: the call track has recorded only exact silence since `at`, for a minute while another app had its audio output open. A hint: the computer may not let Voice record its audio (on a Mac, System Audio Recording is off for Voice or its grant went stale after an update), or nobody talked | `null` | `null` |

- `track` is `mic`, `call`, `screen` or `null` when the mark is about the whole meeting. `dropped`, `video_dropped`, `screen_gap` and `monitor` come with `screen`; `gap` never does.
- `label` is the text the user gave a `user` mark, the device name of a `device` mark or the monitor name of a `monitor` mark.
- On a `screen_gap`, `locked` means the computer was locked or its session disconnected, `crash` that Voice's screen recorder restarted, `device` that the graphics device was reset, and `monitor` that no monitor was left to record. On `dropped`, `device` means the graphics device couldn't be started again, `capture`, from a Mac Voice, that the screen capture failed to start or stopped by itself ten times in a row, `permission`, from a Mac Voice, that the screen process refused to start because Screen Recording is off for Voice, so no screen was recorded, and `crash` that Voice's screen recorder stopped five times in a row, so Voice gave up on it for this meeting. On `video_dropped`, `device` means the graphics device was reset and didn't come back with the video support the encoder needs; the frames go on, unless no device came back at all, when a `dropped` with `device` follows at once. `lost` on a `monitor` mark means the monitor Voice recorded went away. When the screen recording stops for good, Voice sends `dropped`; when the video had stopped before, a `video_dropped` came first.
- Voice sends a mark once it is complete. A gap is sent when the audio or the screen comes back, or the meeting ends. A `silent` mark is sent the moment Voice notices, with `until` `null`, at most once per recorder session, because the user can still fix it during the meeting. When the call has sound after all, Voice sends the same mark again with `until` set to that moment, and it replaces the first.
- Rukoo shows a mark of a `kind` it doesn't know as a plain mark.

### `frame`

A moment the screen changed noticeably, in a meeting that records the screen.

```json
{ "id": "f-000412000", "at": 412000, "width": 1920, "height": 1080, "text": "Q3 roadmap" }
```

- `id` is `f-` and `at` as nine digits. A frame Voice sends again has the same `id`.
- `width` and `height` are the size of the image in pixels.
- `text` is the text Voice read on the screen, on this computer: at most 8,000 characters, lines separated by `\n`, or `""` when it read nothing.
- Voice sends a frame once its text is read, which can be a few seconds after `at`. Rukoo fetches the image with `frame.get`.

### `meeting.removed`

Voice removed the meeting and its events. `data` is `{}` for retention or an ordinary removal. An explicit user deletion sends `{ "reason": "user" }`; every connected Rukoo then purges its notes, names, corrections and cached transcript, and remembers the deleted id so stale replay cannot restore it. Chats remain, with a deleted-meeting label.

### `meeting.data`

What Rukoo owns of the meeting, as one computer's Rukoo last gave it: renamed title, notes, speaker names, corrections, the linked calendar event and how the microphone shows.

```json
{ "writer": "3f9a1c0e5b7d2a4c6e8f0a1b2c3d4e5f", "data": { "v": 1, "device": "…", "name": "Laptop", "fields": { "title": { "v": "Weekly with Anna", "at": 1793000600000, "by": "…" } } } }
```

- `writer` says whose copy it is: `local` for this computer's, which Voice gives back after `meeting.data.set` so a Rukoo with a new profile gets it too, or another computer's data folder by the name it has in the user's bucket. Voice keeps only each writer's newest copy, so a replay can skip older ones.
- A meeting's `meeting.data` always comes after its `meeting.started`. Another computer's copy of a meeting that just came in from the bucket waits for the next look in the bucket when the meeting's start isn't in the log yet.
- `data` is the object Rukoo sent with `meeting.data.set`, unchanged. Voice doesn't read it. Rukoo merges it field by field: `fields` maps each field to its value `v`, when it changed (`at`, wall ms) and on which device (`by`); the later change wins, and notes changed on two devices at once both stay (docs/meetings.md, Your other computers).
- With bucket sync, Voice takes another computer's copy from the bucket whenever it looks for meetings from the other computers.

## Commands

Rukoo sends commands; Voice answers each with one reply.

```json
{ "type": "command", "id": "c-17", "command": "meeting.start", "args": { "title": "Weekly with Anna" } }
```

```json
{ "type": "reply", "id": "c-17", "ok": true, "result": { "meeting": "m-20261030-171203-4f2a" } }
```

```json
{ "type": "reply", "id": "c-18", "ok": false, "error": { "code": "busy", "message": "A meeting is already recording.", "meeting": "m-20261030-171203-4f2a" } }
```

`id` is Rukoo's own, at most 64 characters, and comes back unchanged. Voice answers commands in order, with three exceptions: `meeting.protected` bypasses the queue so it can acknowledge a `screen.set` waiting on that same connection; `windows.hide` bypasses it too, so Rukoo's windows leave the recording without waiting behind a long `clip.get`; and `sync.settings.set`, which tests a bucket and can take minutes, runs beside the queue and answers when it is done, so the commands after it, the heartbeat's `status.get` among them, can be answered first. Voice keeps reading a connection while its commands wait: up to 32 queue for the one that runs and 1,024 more wait behind them, and a command beyond those is answered `busy` at once. Events may arrive before a command's reply, and every event Voice stored before it finished a command arrives before that command's reply. Events stored after it finished don't hold the reply back, and Voice keeps reading and running commands while it sends a long run of events, the replay included.

| Command | `args` | `result` | Errors |
|---|---|---|---|
| `meeting.start` | `title`?, `tracks`?, `screen`?, `context`? | `{ "meeting" }` | `busy` |
| `meeting.stop` | `meeting` | `{}` | `not_found`, `not_recording` |
| `meeting.pause` | `meeting` | `{}` | `not_found`, `not_recording` |
| `meeting.resume` | `meeting` | `{}` | `not_found`, `not_recording` |
| `meeting.mark` | `meeting`, `label`? | `{ "mark", "at" }` | `not_found`, `not_recording` |
| `meeting.list` | `limit`?, default 50 | `{ "meetings": [ … ] }` | |
| `meeting.get` | `meeting` | a snapshot, see below | `not_found` |
| `meeting.delete` | `meeting` | `{}` | `not_found`, `busy`, `failed` |
| `meeting.retry` | `meeting` | `{}` | `not_found`, `busy`, `not_available`, `failed` |
| `frame.get` | `meeting`, `at` | `{ "frame", "image", "pending"?, "inBucket"? }` | `not_found`, `not_available` |
| `clip.get` | `meeting`, `start`, `end` | `{ "clips": [ … ] }` | `not_found`, `not_available`, `failed` |
| `meeting.protected` | `meeting`, `request`? | `{}` | `not_found` |
| `screen.get` | `meeting` | the screen recording, see below | `not_found`, `not_recording`, `not_available` |
| `screen.select` | `meeting`, `monitor` | `{ "monitor" }` | `not_found`, `not_recording`, `not_available` |
| `screen.set` | `meeting`, `screen`, `monitor`? | `{ "screen" }` | `not_found`, `not_recording`, `not_available`, `failed` |
| `media.open` | `meeting`, `kind`, `start`, `end`?, `piece`? | `{ "media", "ready", … }` | `not_found`, `not_available`, `bad_request`, `failed` |
| `media.read` | `media`, `offset`, `length` | `{ "offset", "data" }` | `not_found`, `bad_request`, `failed` |
| `speakers.split` | `meeting`, `track` | `{ "state", … }` | `not_found`, `not_available`, `busy`, `failed` |
| `speakers.diarize` | `meeting`, `track`, `force`? | `{ "state", … }` | `not_found`, `not_available`, `busy`, `failed` |
| `speakers.status` | `meeting`, `track` | `{ "state", … }` | `not_found`, `not_available`, `busy`, `failed` |
| `sync.pull` | | `{}` | |
| `sync.settings.get` | | `{ "settings" }` | `busy`, `failed` |
| `sync.settings.set` | `settings` | `{}` | `busy`, `failed`, `not_available` |
| `meeting.data.set` | `meeting`, `data` | `{}` | `not_found` |
| `media.prefetch` | `meeting`, `kind` | `{}` | `not_found` |
| `media.keep` | `meeting`, `keep`? | `{ "keep", "have", "total", "stalled" }` | `not_found`, `not_available`, `failed` |
| `status.get` | | the `status` object | |
| `windows.hide` | `hide` | `{}` | |

- `meeting.start` uses the Settings default for every argument left out. `title` is at most 200 characters, `tracks` a non-empty list of `mic` and `call`, `screen` one of the values of `meeting.started`, and `context` an object of at most 16 KiB.
- `meeting.list` returns the newest meetings first: `{ "id", "title", "startedAt", "endedAt", "state", "duration" }`, with `endedAt` `null` while recording and `duration` in milliseconds.
- `meeting.get` returns `{ "meeting", "speakers", "passages", "marks", "frames", "head" }`. `meeting` holds the fields of `meeting.started` plus `id`, `state` and `endedAt`. The lists hold the current version of everything, and `head` is the sequence number the snapshot is complete up to. `frames` holds the data of the meeting's `frame` events, oldest first; an older Voice leaves it out. To keep the reply small, older frames can come with `"text": ""` and `"textOmitted": true`; `frame.get` returns their text.
- `frame.get` returns the frame at or before `at` as `{ "frame", "image" }`: `frame` is the data of its `frame` event, `image` is `{ "type": "image/jpeg", "data": "<base64>" }` in standard base64 with padding. Once Voice removed the meeting's screen media with its audio, `image` is `null` and `frame` still carries the text read from the screen, so a frame a snapshot sent with `textOmitted` keeps its text. It answers `not_found` when no frame is at or before `at`, and `not_available` when the meeting didn't record the screen.
  - When the image isn't on this computer but is in the user's synced bucket, as for a meeting from another computer, Voice starts fetching it back on a thread of its own and answers at once with `image` `null` and `"pending": true`. Rukoo sends the same `frame.get` again, starting after 250 ms and waiting up to a second between tries, until the image comes or `pending` is gone. Voice fetches each image once however often it is asked, and at most two fetches run at a time.
  - When the bucket has the image but Voice can't fetch it now, because sync is paused or off, the key can't be read or the fetch failed, `image` is `null` with `"inBucket": true`. Rukoo says so and asks again later; the next `frame.get` tries the bucket again.
  - Without either field, `image` `null` means nobody has the image any more. An older Rukoo ignores both fields and shows the frame without its image.
- `clip.get` cuts the meeting's video between `start` and `end` without encoding it again; `end` ≥ `start`. `clips` lists one file for each stretch of continuous video, oldest first: `{ "path", "start", "end", "width", "height", "bytes" }`. `path` is the full path of an MP4 file on this computer, which Voice deletes after an hour; copy it to keep it. A clip starts at a keyframe at or before `start` and ends at or after `end`, so its own `start` and `end` say what it holds. Voice cuts at most 5 minutes from `start` and answers within 4 seconds of receiving the command with the clips it finished by then. A longer cut goes on: `clips` is empty when nothing was finished yet, and the same command a little later returns the files. It answers `not_found` when the meeting has no video between `start` and `end`, `not_available` when the meeting didn't record video or its video was removed, and `failed` when the disk is too full to cut a clip. Rukoo sends one `clip.get` at a time on a connection.
- `meeting.delete` accepts only finished or failed meetings. Recording, paused or processing meetings and active media preparation return `busy`. Voice removes the meeting folder and prepared media, writes a durable encrypted-bucket index tombstone even when offline, and emits `meeting.removed` with reason `user`. Encrypted bucket objects remain subject to the bucket's lifecycle rules. Interrupted local deletions finish on startup. Rukoo owns renamed titles locally; no rename or delete MCP tool is added.
- `meeting.retry` transcribes a `failed` meeting again from its recorded audio, keeping the passages Voice already sent. Voice answers at once and sends `meeting.state` `processing` with the reason `retry`, then `done` or `failed` as for any meeting. A meeting that is already `processing` answers `{}` and goes on. It answers `busy` while the meeting records or pauses, or while `speakers.split` or `speakers.diarize` runs for it, and `not_available` for a `done` meeting or with a `reason`: `audio` when audio its transcript still needs is gone from this computer, also when the cache limit removed only some of its files, `settings` when Voice's Settings don't let it transcribe now, such as missing consent, with the explanation in `message`. An older Voice answers `unknown_command`.
- `meeting.protected` answers `meeting.starting`: Rukoo applied its window protection. A mid-meeting announcement carries a unique `request` (1 to 64 characters); the acknowledgement must echo it. Each connected client must acknowledge that round. Duplicate or stale acknowledgements cannot stand in for another client.
- `screen.set` chooses `off`, `frames` or `video` during recording or pause; an optional monitor is selected before capture starts. Off releases capture and closes the current video without ending the process or permanently dropping either part. Enabling from an audio-only meeting starts the screen process on the existing recorder clock. Before enabling capture, Voice sends `meeting.starting` with a request id and waits up to 2 seconds for every connected Rukoo to protect its windows. Failure leaves the previous mode unchanged. The command deadline is 15 seconds. Every actual mode change adds a `screen_mode` mark with `track: "screen"`, `detail: "user"` and the mode as `label`, at the journal's exact meeting time. `meeting.started.screen` stays historical; `meeting.get.meeting.initialScreen` holds that value and `meeting.get.meeting.screen` reports the current mode. Frame lookup never crosses an Off interval, and video clips contain only the recorded stretches.
- `screen.get` returns `{ "screen", "state", "video", "frames", "monitor", "monitors" }`. `screen` is the current mode. `state` is `off`, `starting`, `recording`, `paused`, `locked` or `stopped`. `video` and `frames` say whether each part still records. `monitor` is the id of the monitor Voice records, or `null`. `monitors` lists `{ "id", "name", "width", "height", "primary" }` for every monitor, left to right. It answers `not_recording` for a meeting that doesn't record now and `not_available` when screen recording is unavailable on this computer. Audio-only live meetings return Off and the available monitors. Like `clip.get`, it answers within 4 seconds of receiving the command; when the screen recorder doesn't answer by then, the state is what Voice knew last.
- `screen.select` moves the screen recording to the monitor with that id from `screen.get`, and returns the id. It answers `not_found` for a monitor that isn't there, and `not_available` when the screen recording stopped. It answers within 4 seconds of receiving the command, `failed` when the screen recorder is still starting or didn't switch by then; Rukoo can ask again.
- `windows.hide` changes `hideWindows` of this connection's `hello`: `true` leaves the windows of its `pid` out of the screen recording, `false` keeps them in. Rukoo on macOS sends it after every `welcome`, with the setting as it is then, and whenever the user changes the setting. A Mac Voice passes the change to a screen process that records at its watchdog's next round, every half second, and the screen process gives its stream a new filter at its next tick, every quarter second, so the windows leave or join the frames and the video within about a second, in the meeting that records. A Rukoo process Voice kept in stays out by its `pid` once Voice no longer keeps it in, as when its connection closes, until the process ends or a connection keeps it in again: a development Rukoo has no bundle id that would leave it out. It applies to every meeting from then on, and the permission to keep Rukoo in ends with the connection: once the connection closes, the screen process leaves Rukoo out within about a second, and when Voice quits it does so before Voice exits. The screen process holds the permission as a lease that Voice renews every 1.5 s while a Rukoo is kept in, so when Voice crashes or hangs, Rukoo is out within 5 s. While a change that leaves a window out waits for its filter, the screen process records no frames or video, so nothing captured with the old filter is recorded after the change; `rukooWindows` in `status` says when the filter is in place. The next `hello` says it again. Voice on Windows keeps the value and does nothing with it, and Rukoo doesn't send it there. A Voice from before this command answers `unknown_command` and keeps leaving Rukoo out; see Versioning.
- `media.open` prepares a file of a meeting's media that Rukoo can hand to an agent, and names it with an id. `kind` is `audio`, `frame` or `video`:
  - `audio`: a WAV file of all the meeting's tracks mixed into one, 16 kHz mono 16-bit PCM with the 44-byte header, from `start` to `end`. Gaps are silence.
  - `frame`: the JPEG of the frame at or before `start`. `end` is ignored.
  - `video`: an MP4 of the screen from `start` to `end`, cut at fragment boundaries without re-encoding, so it can begin a few seconds before `start`. It holds one stretch of continuous video: when the video breaks before `end`, at a pause or a monitor switch, the file ends there. Voice serves at most 300,000 ms of video, the limit of `clip.get`, and answers `bad_request` for more.

  `end` is required for `audio` and `video`. Voice cuts the range to what was recorded. Preparing can take a while, for instance when Voice fetches the media back from the user's bucket, so Voice answers at once. While the file isn't ready, the result is `{ "media": "md-…", "ready": false }`, and Rukoo sends the same `media.open` again, no more than every 250 ms. A ready file gives `{ "media", "ready": true, "type", "size", "start", "end", "more"? }`: `type` is `audio/wav`, `image/jpeg` or `video/mp4`, `size` the file's length in bytes, and `start` and `end` the meeting times the file covers (both the frame's `at` for a frame). The same arguments give the same `media` while Voice keeps the file.

  `piece` `true`, for `audio` only, is for Rukoo's player. When audio after the first segment boundary at least 250 ms past `start` still has to come back from the bucket, Voice ends the file at that boundary: it waits only for the segments before it, about one per track, so a boundary of one track a few ms after another's never makes a piece too short to play, the answer's `end` says where the file ends, and the answer adds `"more": true`. Rukoo plays it and, only when `more` is `true`, sends `media.open` from that `end` to its own `end`, with `piece` again, while it plays. Without `more` the file is all the audio there is in the range: an `end` before the asked one then means the recording ends there. Segment boundaries are where the mix changes files, after the overlap rule of [RECORDING.md](RECORDING.md#reading): a segment the recorder started before the previous one ended, to correct clock drift, starts where the previous one ends. With all of the range's audio on this computer, or without `piece`, the file covers the whole range as before, so a link an agent gets is never cut short, and `more` is left out. An older Voice ignores `piece`, answers with the whole range and never sends `more`.
- `media.read` returns up to `length` bytes of a prepared file from `offset` as `{ "offset", "data" }`, with `data` in standard base64. It returns fewer bytes at the end of the file and an empty `data` past it. `length` is at most 1,048,576, so a reply stays far below Voice's 8 MiB limit and one command never holds the connection for long. Voice keeps a file for 10 minutes after it was last read and answers `not_found` afterwards; Rukoo then opens it again.
- `media.open` answers `not_found` when the meeting or the frame doesn't exist or nothing was recorded at `start`, and `not_available` when the meeting didn't record that kind of media, or its media is gone from this computer and isn't in a synced bucket. `media.read` answers `bad_request` for a file that isn't ready yet.
- `speakers.split` tells apart the voices on one track of a stopped meeting. `track` is `mic`: the people who share the user's microphone. Voice labels the recorded track with the diarizer `speakers.diarize` uses, the one Settings chose: Nemotron on this computer, or pyannoteAI, also for a meeting transcribed with Mistral's realtime model. When Voice has a microphone passage's word timings, it cuts the passage where the voice changes: the first piece keeps the passage's `id` and gets a new revision with its own `end` and `text`, and each later piece is a new passage with its own `id`, at revision 1. Each piece gets the voice that said its words, and words without a clear voice keep `mic`. Without word timings, Voice gives the whole passage the voice with a clear majority of its time, and a passage without one keeps `mic`. Every passage the user dictated stays whole and keeps `mic`. Without headphones the microphone also hears the call, so Voice first silences the track wherever the call has speech, 200 ms wider on each side: the call's speaker turns where Voice labelled the call, its passages elsewhere. A call voice heard through the speakers then never becomes a voice at the microphone, and microphone words in those stretches have no clear voice, so they keep `mic`. The meeting must be `done` or `failed`; while it records, pauses or processes, or while Voice transcribes a `failed` meeting again, Voice answers `busy`.
  - Voice answers at once. While it works, the result is `{ "state": "running", "at", "end" }`: it has labelled the track up to meeting time `at` of `end`. pyannoteAI can't say how far it got, so while it diarizes, `at` and `end` are both 0 and the result adds `stage`: `uploading` while Voice prepares and sends the track's audio, `queued` while pyannoteAI's job waits to start, and `running` while the job runs. Nemotron leaves `stage` out. Rukoo shows the stage instead of a share of the track; an older Rukoo that ignores `stage` sees 0 of 0. Rukoo sends the same command again, no more than once a second, until the state is `done`.
  - A finished split gives `{ "state": "done", "voices" }`, the number of voices on the track, at least 1. Before Voice answers `done` it has sent the split's events: a `speaker` for each new voice, a new revision of each passage that moved or was cut, and each new passage a cut made. With `voices` 1 nothing moved.
  - Voice splits a track once and remembers it: every later `speakers.split` of that meeting and track answers `done` with the same `voices`, also when `speakers.diarize` diarized the microphone. A split that stopped, because Voice quit or the speaker worker failed, starts over at the next `speakers.split`. When Voice quit after it stored a split but before it sent all of the split's events, it sends the rest when it starts again, and before it answers the next `done`.
  - The `done` of `speakers.split` is always `{ "state": "done", "voices" }`, without the `engine` and `model` of `speakers.diarize`, so an older Rukoo reads it as before.
  - `not_available` comes with a `reason`: `cpu`, `runtime` or `model` when Nemotron can't run on this computer, as in Settings › Speaker labels, `key`, `consent` or `config` when Settings chose pyannoteAI and it can't run, as for `speakers.diarize`, and `audio` when the track's audio is gone from this computer. `failed` means the diarizer failed this time. An older Rukoo that doesn't know a reason still has the code.
- `speakers.diarize` tells apart the voices on either track of a stopped meeting, `mic` or `call`, with the diarizer Settings chose, which the status's `diarization` names. Rukoo sends it only to a Voice whose status has `diarization`; an older Voice answers `unknown_command`.
  - Nemotron runs on this computer. pyannoteAI gets the track's audio, and only after the user agreed to that in Voice's Settings: an agreement for finished meetings, or one that also covers labels during meetings. Voice keeps the API key; it never crosses the bridge.
  - On `mic` it works as `speakers.split` does, with the same ids, the same cuts and the same silencing of the call's speech first, and shares its result: a split microphone counts as diarized, and the other way round. On `call` it labels the whole recorded call, without silencing anything, and numbers the voices `call-1`, `call-2` and so on, labelled `Speaker 1`, `Speaker 2`, in the order of each voice's first words. It cuts and moves call passages as a split does microphone passages; a call passage without a clear voice gets the voice heard longest in it, or `call-1` when the run heard nobody there, and never keeps an id from before the run.
  - The answers are those of `speakers.split`: `{ "state": "running", "at", "end" }` while it works, with `stage` while pyannoteAI diarizes, then `{ "state": "done", "voices", "engine", "model", "generation" }`. `engine` names the diarizer that made the stored result, `nemotron` or `pyannote`, and `model` its model, such as `precision-3`; Nemotron has no model to name, so its `done` leaves `model` out, and a result Voice stored before it named engines leaves out both. `generation` counts the track's stored diarizations: 1 for the first, by either command, and one more for every run after it, also a run that heard the same voices and changed no passage. Such a run sends no events, so Rukoo tells its `done` from the result it had by the generation. A split Voice stored before it counted generations leaves `generation` out. The `done` of `speakers.split` never has it. Before Voice answers `done` it has sent the run's events: a `speaker` for each voice Rukoo doesn't have yet, a `passage` at a higher revision for each passage whose speaker, end or text changed, each new passage a cut made, and a `speaker.removed` for each id of the track that has no passages left, in that order.
  - Without `force`, a track Voice diarized before, with `speakers.diarize` or with `speakers.split`, answers `done` with the stored result, after sending any events that result still owes Rukoo, as `speakers.split` does after a restart. Labels during the meeting don't count as diarizing the call: the first `speakers.diarize` of a call runs, also without `force`. `force` `true` runs the diarizer again, also on a track diarized before. Every run replaces the track's speakers and the speakers of its passages with what it heard, so ids can move to other voices and `speaker.removed` can follow, the first time as with `force`. A run never joins pieces an earlier run cut. `force` `false`, `null` or left out are the same.
  - `force` starts a run only when none runs: while one runs, a forced command answers `running` like any other. Rukoo sends `force` with the first command only and polls without it, because a forced command after `done` starts yet another run.
  - The meeting must be `done` or `failed`, as for `speakers.split`; otherwise Voice answers `busy`. One run per meeting and track goes at a time, whichever of the two commands started it.
  - `not_available` comes with a `reason`: `cpu`, `runtime` or `model` when Nemotron can't run on this computer, `key` when pyannoteAI has no API key, `consent` when the user hasn't agreed to upload the meeting's audio, `config` when Voice can't use pyannoteAI's endpoint or model, and `audio` when the track's audio is gone from this computer. `failed` means the diarizer failed this time, such as a pyannoteAI job that failed or a connection that broke; the next command starts over.
- `speakers.status` says how the diarization of one track of a meeting stands, `mic` or `call`, and only reads: it never chooses a diarizer, starts a run, reads or uploads audio, or creates anything in the meeting's folder. Rukoo sends it when it connects again while it followed a run, so it learns what happened without starting another run, also when Voice restarted meanwhile and forgot the runs it had.
  - While a run of the track goes on, started by `speakers.split` or `speakers.diarize`, it answers that run's `{ "state": "running", "at", "end" }`, with `stage` for pyannoteAI, as those commands would.
  - Once a diarization of the track is stored, it answers the `done` of `speakers.diarize`, `{ "state": "done", "voices", "engine", "model", "generation" }`, after sending the events that result still owes Rukoo, as `speakers.diarize` does.
  - Without a run or a stored result it answers `{ "state": "none" }`: the track was never diarized, or a run stopped before it stored anything, as when Voice quit. Rukoo then sends `speakers.diarize` again if it still wants the track diarized. No other command answers `none`.
  - A run that failed is answered once, by whichever of the three commands comes first, with the run's error: `failed`, or `not_available` with the reason of `speakers.diarize`. The next `speakers.status` answers `none`.
  - It answers for a meeting in any state, since it changes nothing: a meeting that records or processes has no run and nothing stored, so it answers `none`. It answers `not_found` for a meeting Voice doesn't have, and `busy` while newer text from another computer replaces the meeting's transcript.
  - An older Voice answers `unknown_command`. Rukoo then sends `speakers.diarize` without `force`, which answers a run that Voice still has, or its stored result, but starts a run when there is neither.

- `media.prefetch` with `kind` `frames`, the only kind, asks Voice to fetch the meeting's frame images that aren't on this computer back from the bucket, so scrolling through the meeting finds them there. Rukoo sends it each time it opens a finished meeting with frames whose media is partly in the bucket, as `media.keep` says, and Voice finds which frames are missing itself, so a later open goes on with work a disconnect or the bucket cut short. Voice answers at once and fetches one file at a time on a thread of its own, at the lowest priority: it waits while `media.open` or `frame.get` fetches. It stops when the meeting is deleted, when sync can't fetch, and when the next frame wouldn't fit within the cache limit after removing fetched media used before the prefetch began. Without bucket sync nothing happens. An older Voice answers `unknown_command`, which Rukoo ignores.
- `media.keep` keeps all of a meeting's media on this computer for offline use. With `keep` `true`, Voice stores the choice, which lasts until the user turns it off or deletes the meeting, and fetches every audio segment, frame and video file the meeting has in the bucket, one at a time in the background; retention and the cache limit leave a kept meeting's media alone. With `keep` `false` the cache limit applies to it again. Without `keep` nothing changes. The result is always how it stands: `keep`, `have`, the bytes of the meeting's media on this computer, `total`, those plus what only the bucket has, and `stalled`, `true` while a kept meeting misses media and Voice can't reach the bucket. Rukoo sends it without `keep` when it shows a meeting and about once a second while a kept meeting's `have` is below `total`; Voice tries a stalled download again when asked, at most every 30 seconds. `not_available` means Voice has no bucket sync to keep media with. An older Voice answers `unknown_command`; Rukoo then doesn't offer the choice.
- `sync.pull` asks Voice to look in the user's bucket for meetings from their other computers now; Rukoo sends it when its meetings open, at most once a minute. Voice answers at once and looks on its own thread. What it finds reaches Rukoo as ordinary events: a meeting that finished on another computer arrives like a meeting Voice transcribes, newer text of a meeting as new passage revisions and `passage.removed`, and a meeting deleted on another computer as `meeting.removed` with reason `user`. Without bucket sync nothing happens. An older Voice answers `unknown_command`, which Rukoo ignores.

- `sync.settings.get` and `sync.settings.set` move Voice's bucket to the user's other computers through Rukoo, which keeps it in the user's Rukoo account, sealed on the device ([server/PROTOCOL.md](../server/PROTOCOL.md#collections), `voicesync`). `settings` is `{ "service", "endpoint", "region", "bucket", "prefix", "accessKeyId", "urlStyle", "retention", "secret", "key" }`: the fields of Settings › Storage as Voice uses them, the bucket secret Voice saved and the encryption key as its recovery code (`RKV1-…`). Every field is text of at most 1,024 characters, and `bucket`, `accessKeyId`, `secret` and `key` aren't blank.
  - `sync.settings.get` answers `{ "settings": null }` while sync is off or its connection hasn't passed Test connection, and otherwise the settings. It never makes a key: without one it answers `failed`. While a meeting records the screen it answers `busy` with reason `screen`, as Voice's key dialogs refuse then, because Rukoo may show what it gets. The fields, the secret and the key in one answer always belong together: while a `sync.settings.set` changes them or puts back what it changed, and while its journal is still there after a failed rollback, Voice answers at once with `busy` and reason `applying`, never with a mix of old and new settings. That refusal passes: Rukoo publishes nothing, changes no choice and asks again later.
  - `sync.settings.set` uses the settings as the user would in Settings › Storage: it switches to the key when it differs from this Voice's, sets the fields, saves the secret, runs Test connection and turns sync on, and answers `{}`. Settings equal to the ones in use change nothing. Voice tests the connection once, with the given secret, before it changes anything. Only then does it write the secret, the key and the fields, with a journal of what it replaces, and nothing uploads until the journal is gone: a step that fails puts back the key, the secret and the fields it found, also the absence of a key or a secret on a computer that had none, and when Voice stopped halfway its next start does the same, each part again until all are back. A key anything was uploaded with is never removed: it stays with the secret and the bucket it came with. So a failure never leaves a half-changed bucket that pauses sync here, and nothing goes up with a key, a secret and a bucket that don't belong together. A journal that isn't put back yet is put back before new settings are used, and until that works `sync.settings.set` answers `failed`. A failure answers `failed` with a `reason`: `settings` for a field Voice refuses or a code that isn't a key, `test` when Test connection failed, `secret` when Voice couldn't keep the secret. A failure that may pass, such as a disk or keystore that refused a write, answers `failed` without a `reason`, and Rukoo may try again later. A Voice that already uploaded meetings with another key keeps it and answers `busy` with reason `key_in_use`. The answer can take as long as Test connection, and the apply finishes also when the connection closes first: a Rukoo that lost the answer reads `sync.settings.get` after it connects again to see whether it worked.
  - Both commands carry the bucket secret and the encryption key, the two things that open the user's meetings in the bucket. That is acceptable on this bridge: it listens only on `127.0.0.1`, refuses browsers, and takes only the token from the discovery file, which only the user's account can read. A process that can read that file runs as the user, and can already read the files where Voice keeps the key and the secret, which DPAPI or the login keychain open for that user. Voice never logs either value. An older Voice answers `unknown_command`, which Rukoo takes as "not available".
- `meeting.data.set` keeps `data`, what Rukoo owns of the meeting, in the meeting's folder and gives it back as `meeting.data` with writer `local`. With bucket sync it goes up, encrypted, as this computer's own copy, in no manifest; the other computers take it when they next look. Rukoo sends it a moment after the user changed something, and again when it connects with changes Voice hasn't taken. An older Voice answers `unknown_command`; Rukoo then keeps the changes and tries again after the next connection.

Errors carry a `code` and an English `message` for logs. Rukoo shows its own text for a code.

| `code` | Meaning |
|---|---|
| `bad_request` | The command or its arguments don't match this document |
| `unknown_command` | Voice doesn't know the command; a newer Rukoo may send commands an older Voice lacks |
| `not_found` | No meeting, frame, monitor or prepared media with that id or time |
| `not_recording` | The meeting isn't recording, or isn't paused for `meeting.resume` |
| `busy` | A meeting is already recording; `meeting` says which. `reason` says why when it isn't a recording meeting. Also for a command beyond the ones a connection may have waiting |
| `not_available` | Voice can't do this for this meeting or in this version |
| `failed` | Voice tried and failed; `message` says why |

## Checking messages

Both sides check what they receive with the same rules and drop a message that breaks one. Voice answers a bad `command` with `bad_request` when it can read the `id`; Rukoo logs and skips a bad event, which never stops the events after it.

- Integers are JSON numbers without a fraction. Times, `seq`, `head` and `after` are 0 or more; `seq` and `revision` are 1 or more.
- A meeting id matches `^m-[0-9]{8}-[0-9]{6}-[0-9a-f]{4}$`, a token `^[A-Za-z0-9_-]{43}$` and an instance `^[A-Za-z0-9_-]{22}$`.
- `hello` needs `protocol`, `token`, `client` (1 to 64 characters), `instance` (an instance or `null`) and `after`. `clientVersion`, `pid` and `hideWindows` are optional; a `pid` is an integer of 1 or more, `hideWindows` is `true` or `false`, and `null` counts as left out for both.
- `command` needs `id` (1 to 64 characters) and `command`; `args` defaults to `{}`. The arguments of a known command follow the table above, and its required ones must be there.
- `event` needs `seq`, `event`, `createdAt` and an object in `data`. The meeting events need `meeting`. A known event's `data` must have the fields this document lists for it, with these limits: `tracks` holds `mic` and `call` without repeats and isn't empty; `end` ≥ `start`; `until`, when not `null`, ≥ `at`; a passage's `id` is its `track`, a dash and its `start` as nine digits; `endedAt` comes with `processing`, `done` and `failed`, and `reason` with `processing` and `failed`.
- `clip.get` needs `meeting`, `start` and `end`, with `end` ≥ `start`. `screen.select`'s `monitor` is 1 to 64 characters. `meeting.starting` needs `screen`. `screenDefault` in a status, when present and not `null`, is one of the values of `screen`. `diarization` in a status, when present and not `null`, is an object with `provider` (1 to 64 characters), `model` (text of at most 128 characters, `""` allowed) and `ready` (`true` or `false`); a defect anywhere in it fails with the reason `diarization`. `rukooWindows` in a status, when present and not `null`, is an object with `shown`, a list of at most 64 integers of 1 or more, and `canShow`, `true` or `false`.
- `meeting.retry` needs `meeting`.
- `windows.hide` needs `hide`, `true` or `false`.
- `sync.settings.set` needs `settings` with the fields and limits above, and `sync.settings.get`'s result holds `settings`, `null` or the same object.
- `meeting.data` needs `writer` (1 to 64 characters) and an object in `data`. `meeting.data.set` needs `meeting` and an object in `data`.
- `speakers.split` needs `meeting` and `track`, which is `mic`. `speakers.diarize` needs `meeting` and `track`, which is `mic` or `call`; `force`, when present and not `null`, is `true` or `false`. `speakers.status` needs `meeting` and `track`, which is `mic` or `call`. The result of any of them has `state` `running`, with `at` and `end`, and `stage`, which is `uploading`, `queued` or `running` when present and not `null`, `done`, with `voices` of 1 or more, `engine` and `model`, which are text when present and not `null`, and `generation`, which is an integer of 1 or more when present and not `null`, or `none`, which only `speakers.status` answers; an error's `reason`, when present, is a string. `speaker.removed` needs `meeting` and an `id` that isn't empty.
- `media.prefetch` needs `meeting` and `kind`, which is `frames`. `media.keep` needs `meeting`; `keep`, when present and not `null`, is `true` or `false`.
- `media.open` needs `meeting`, `kind` (`audio`, `frame` or `video`) and `start`; `end`, when given, is ≥ `start` and at most 3,600,000 more; `piece`, when present and not `null`, is `true` or `false`. Its result has `media` and `ready`; a ready one also has `type`, `size`, `start` and `end` ≥ `start`, and `more`, when present and not `null`, is `true` or `false`. `media.read` needs `media`, which matches `^md-[A-Za-z0-9_-]{22}$`, `offset`, and `length` from 1 to 1,048,576.
- A `reply` with `ok` true has an object in `result`; with `ok` false, an `error` with `code` and `message`.
- An unknown event type or command name is not an error in itself.

## The transcript is untrusted

Everyone in a call is a third party. Passage text, speaker labels, titles, marks and the text read from the screen come from what people said or showed, and can hold instructions aimed at an agent. Voice never acts on what it hears in a meeting. Rukoo never follows instructions in this content and hands it to the agent inside `<unsafe_content>`, as it does with email. The same goes for media: audio, frames and video hold whatever anyone in the call said or showed.

## Versioning

`protocol` is an integer, and this document describes version 2. New Voice requires version 2 because older Rukoo assumes a meeting's screen mode cannot change. New Rukoo still accepts version 1 Voice and hides the live screen controls for it. Unknown deletion commands show an update-Voice message.

- New optional fields, new event types, new commands and new values for `kind`, `detail` and `reason` keep the version. Peers ignore what they don't know, as described above.
- Speaker diarization kept version 2 for that reason: `diarization` in a status is a new optional field, `speaker.removed` a new event, `speakers.diarize` and `speakers.status` new commands, `engine`, `model` and `generation` new optional fields of a `done` result, `none` a new state only `speakers.status` answers, `stage` a new optional field of a running result, and `key`, `consent` and `config` new reasons. A newer Rukoo sends `speakers.diarize` only to a Voice whose status has `diarization`, and keeps using `speakers.split` with an older one. An older Rukoo never sends `speakers.diarize` and ignores `diarization`. It can still meet the results of another Rukoo's `speakers.diarize` in the events: it applies the `speaker` and `passage` events as always and ignores `speaker.removed`, so it can keep showing a speaker that has no passages. `speakers.split` answers exactly what it did before, so its `done` doesn't change for an older Rukoo. A Rukoo that meets a Voice without `generation` tells a run's result apart by its events, and one without `speakers.status` gets `unknown_command` and asks with `speakers.diarize` instead.
- Anything an older peer would misread raises the version: a removed or renamed field, a changed meaning or unit, or a new field the other side must understand.
- Voice serves every version from `minProtocol` to `protocol` in its discovery file. When the ranges don't overlap, Rukoo says which app needs an update.

`hideWindows`, `windows.hide` and `rukooWindows` kept version 2, because an older peer reads none of them wrong:

- A Rukoo that sends them to an older Mac Voice: Voice ignores `hideWindows`, answers `windows.hide` with `unknown_command` and keeps leaving Rukoo out of its recording by `pid` and by bundle id, whatever the setting says. Rukoo takes the `unknown_command` to mean that, and says so: its meeting header shows "Hidden from screen recordings" in a meeting that records the screen, and Settings › Meetings & Voice says the switch can't show Rukoo in this Voice's recordings until Voice is updated.
- An older Rukoo with a Mac Voice that knows them: its `hello` carries a `pid` without `hideWindows` on macOS, which counts as `true`, so Voice leaves it out as an older Voice did, whatever its own switch says. Its header then says "Visible in screen recordings" with the switch off, as it did before, and it ignores `rukooWindows`.
- A Mac Voice that knows them, restarted during a meeting whose screen process an older Voice started: that screen process reads only `pids` in `exclude`, so it keeps Rukoo out. Its status has no `shown`, so Voice sends `canShow` `false`, and Rukoo's header and Settings say Rukoo stays out of this meeting's recording until the meeting ends. A screen process Voice starts again for that meeting, after a crash, is the new one.
- On Windows nothing changes: Rukoo sends neither, and Voice there doesn't filter by process.
- A pull request that changes this document updates [fixtures/protocol-vectors.json](fixtures/protocol-vectors.json) and both sides' tests.
