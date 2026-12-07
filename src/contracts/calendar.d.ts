// The calendar calls' arguments as src/main/calendar/ipc.js passes them on to the store, after checking what a window
// sent. A field typed `| undefined` is always present: undefined tells the store to keep the event's value (or take
// the provider's default on a new event).

/**
 * Fields from a window, untrusted until checked. Typed any: ipc.js's run-time checks, not the compiler, vouch for each
 * field, and the types below say what passes them.
 */
export type Untrusted = Record<string, any>;

/** A time range in epoch milliseconds, end after start, at most 400 days long. */
export interface CalendarRange {
  start: number;
  end: number;
}

export interface CalendarGuest {
  address: string;
  name: string;
  optional: boolean;
}

/** A change to an event's guests: guests to add, addresses to remove and optional flags to set. */
export interface CalendarGuestDiff {
  add?: CalendarGuest[];
  remove?: string[];
  optional?: Record<string, boolean>;
}

export interface CalendarReminder {
  method: 'popup' | 'email';
  /** Minutes before the start: a whole number from -1439 to 40320 (four weeks). */
  minutes: number;
}

export interface CalendarReminders {
  useDefault: boolean;
  overrides: CalendarReminder[];
}

export type CalendarVisibility = 'default' | 'public' | 'private' | 'confidential';

/** A new or changed event. */
export interface CalendarInput {
  accountId: string;
  calendarId: string;
  title: string;
  location: string;
  description: string;
  allDay: boolean;
  start: number;
  end: number;
  /** YYYY-MM-DD, for an all-day event. */
  startDate: string;
  endDate: string;
  id: string;
  timeZone: string | undefined;
  guests: CalendarGuestDiff | undefined;
  /** An RRULE; null removes the recurrence. */
  recurrence: string | null | undefined;
  reminders: CalendarReminders | undefined;
  busy: boolean | undefined;
  visibility: CalendarVisibility | undefined;
  addMeet: boolean | undefined;
}

/** Which occurrences of a series a change or deletion is for. */
export type CalendarScope = 'one' | 'following' | 'all';

/** The events that overlap a range of at most a month, leaving out the events being edited. */
export interface CalendarConflictQuery extends CalendarRange {
  exclude: string[];
}

/** A search for free time. free() checks the range and length itself. */
export interface CalendarFreeQuery {
  start: number;
  end: number;
  length: number;
  hours: 'booking' | 'working' | 'any';
  timeZone: string | undefined;
  locale: 'en' | 'nl' | undefined;
  hour12: boolean | undefined;
}
