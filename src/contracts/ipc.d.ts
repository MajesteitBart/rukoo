// The bridge between a sandboxed window and Electron's main process: what src/main/preload.js exposes as
// window.mail, the replies of main.js's 'mail:call' handler and the 'mail:event' messages main sends to windows.
// The browser app (src/web/bridge.js) defines the same window.mail.

/** What windowError() in main.js adds to a failed call, so a window can word the error itself. */
export interface MailErrorDetails {
  /** A short, stable error code, such as 'auth' or a team chat or Rukoo account code. */
  code?: string;
  /** The form field the error is about. */
  field?: string;
  /** Rukoo Voice's error code (voice/PROTOCOL.md, plus offline and timeout). */
  voice?: string;
  /** The meeting a Voice error is about. */
  meeting?: string;
  /** Optional machine-readable reason on a Voice error (for example 'audio' or 'settings'). */
  voiceReason?: string;
  /** Team chat: what the error applies to. */
  scope?: string;
  /** Seconds to wait before trying again. */
  retryAfter?: number;
  /** Team chat: the channels the error names. */
  channels?: string[];
  /** Team chat: the member the error names. */
  member?: string;
  /** Team chat: the limit that was reached. */
  limit?: string;
  /** Rukoo account: tries an emailed code has left. */
  attemptsLeft?: number;
  /** Rukoo account: seconds until a new code can be sent. */
  waitSeconds?: number;
  /** Mail sign-in: the provider whose app password the account needs. */
  appPasswordProvider?: string;
}

/** The answer to a call, as it came: the method's result, or main's error message with its details. */
export type MailReply<T = unknown> = { ok: true; result: T } | ({ ok: false; error: string } & MailErrorDetails);

/** A 'mail:event' message: state updates and notices main sends to windows. */
export interface MailEvent {
  type: string;
  payload?: unknown;
}

/** The operating system, as Node's process.platform names it, or 'web' in the browser app. */
export type Platform =
  | 'aix' | 'android' | 'cygwin' | 'darwin' | 'freebsd' | 'haiku' | 'linux' | 'netbsd' | 'openbsd' | 'sunos' | 'win32'
  | 'web';

export interface MailBridge {
  readonly platform: Platform;
  /** Calls a main-process method and resolves to its result; a failed call rejects with main's error message. */
  call<T = unknown>(method: string, ...args: unknown[]): Promise<T>;
  /** Calls a main-process method and resolves to the reply as it came, with the error's code and details. */
  invoke<T = unknown>(method: string, ...args: unknown[]): Promise<MailReply<T>>;
  /** Listens to 'mail:event' messages. Returns the function that stops listening. */
  on(listener: (event: MailEvent) => void): () => void;
  /** The local path of a file from a drop or a file input. */
  pathForFile(file: File): string;
}

declare global {
  /** The preload bridge in a desktop window, or src/web/bridge.js in the browser app. */
  var mail: MailBridge | undefined;
}
