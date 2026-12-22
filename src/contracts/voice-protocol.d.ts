// The bridge protocol with Rukoo Voice, version 2, as src/main/voice/protocol.js checks it. voice/PROTOCOL.md is the
// contract and voice/fixtures/protocol-vectors.json holds the examples both sides test against. A message that passes
// validate() has at least the fields typed here; fields a newer version adds pass through. An optional field may also
// be null, which counts as left out, as Voice reads it.

export type Sender = 'rukoo' | 'voice';
export type Track = 'mic' | 'call';
export type MarkTrack = Track | 'screen';
export type Screen = 'off' | 'frames' | 'video';
export type MeetingState = 'recording' | 'paused' | 'processing' | 'done' | 'failed';
export type MediaKind = 'audio' | 'frame' | 'video';
export type PrefetchKind = 'frames';
export type SplitTrack = 'mic';
export type SplitStage = 'uploading' | 'queued' | 'running';
export type Replay = 'partial' | 'full' | 'gap';
/** One replay.text page, in the same order as the pinned frame indices. */
export interface ReplayTextResult {
  frames: Array<{ text: string; ocr: 'ok' | 'none' | 'skipped' | 'failed' }>;
}
export type ErrorCode = 'bad_request' | 'unknown_command' | 'not_found' | 'not_recording' | 'busy' | 'not_available' | 'failed';
export type SyncField = 'service' | 'endpoint' | 'region' | 'bucket' | 'prefix' | 'accessKeyId' | 'urlStyle' | 'retention' | 'secret' | 'key';

/**
 * Fields from the other side, untrusted until checked. Typed any: protocol.js's run-time checks, not the compiler,
 * vouch for each field, and the types below say what a message that passed them holds.
 */
export type Untrusted = Record<string, any>;

/** The speaker labelling Voice's Settings chose. */
export interface Diarization {
  provider: string;
  model: string;
  ready: boolean;
}

export interface VoiceStatus {
  /** The meeting being recorded, as m-YYYYMMDD-HHMMSS-xxxx. */
  recording: string | null;
  dictating: boolean;
  /** The screen a meeting gets when meeting.start leaves it out. An older Voice leaves it out. */
  screenDefault?: Screen | null;
  diarization?: Diarization | null;
}

/** The bucket a computer's Voice syncs meetings to, with its secret and the recovery code. */
export type SyncSettings = Record<SyncField, string>;

// ---------- messages from Rukoo ----------

export interface Hello {
  type: 'hello';
  protocol: number;
  token: string;
  client: string;
  instance: string | null;
  after: number;
  clientVersion?: string | null;
  protectReplay?: boolean | null;
  commandsOnly?: boolean | null;
  /** Rukoo's process id, so Voice can leave its windows out of a screen recording. */
  pid?: number | null;
}

export interface Command {
  type: 'command';
  id: string;
  command: string;
  /** Defaulted to {} when the message leaves it out. */
  args: Untrusted;
}

export type Rolling = { type: 'rolling'; request: number };
export type RukooMessage = Hello | Command | Rolling;

// ---------- messages from Voice ----------

export interface Welcome {
  type: 'welcome';
  protocol: number;
  voiceVersion: string;
  instance: string;
  head: number;
  oldest: number;
  replay: Replay;
  commandsOnly?: boolean | null;
  status: VoiceStatus;
}

export interface VoiceErrorMessage {
  type: 'error';
  code: string;
  message: string;
}

export interface VoiceEvent {
  type: 'event';
  seq: number;
  event: string;
  createdAt: number;
  /** Present on meeting events. */
  meeting?: string | null;
  data: Untrusted;
}

export type Reply =
  | { type: 'reply'; id: string; ok: true; result: Untrusted }
  | { type: 'reply'; id: string; ok: false; error: { code: string; message: string; meeting?: string | null; reason?: string | null } };

export type VoiceMessage = Rolling | Welcome | VoiceErrorMessage | VoiceEvent | Reply;

// ---------- results ----------

/** A check's answer: the value, or the field that broke a rule, as the shared vectors' "reason" names it. */
export type Checked<Field extends string, T> = ({ ok: true } & { [K in Field]: T }) | { ok: false; reason: string };

/** A speakers.split, speakers.diarize or speakers.status result, with optional fields that are null left out. */
export type SplitResult =
  | { state: 'none' }
  | { state: 'running'; at: number; end: number; stage?: SplitStage }
  | { state: 'done'; voices: number; engine?: string; model?: string; generation?: number };

/** A media.open result: not ready yet, or what Voice prepared. `more` is true when audio follows the piece. */
export type MediaOpenResult =
  | { media: string; ready: false }
  | { media: string; ready: true; type: string; size: number; start: number; end: number; more: boolean };

/** The discovery file Voice writes for Rukoo to find it. */
export interface Discovery {
  protocol: number;
  minProtocol: number;
  port: number;
  token: string;
  pid: number;
  instance: string;
  voiceVersion: string;
  startedAt: number;
}

/** Which events Voice sends after welcome. */
export interface ReplayPlan {
  replay: Replay;
  from: number;
}
