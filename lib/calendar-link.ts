import { isPersonalMicrosoftAccount, outlookQuery, outlookWebBase } from "./microsoft";
import type { WaitingItem } from "./types";

/**
 * "Add to calendar" for booking emails. HitList only has read-only access, so this builds a
 * Google Calendar link with the event filled in, and you press Save. The date and time are read
 * from the email where they can be: "Thursday at 7:30pm", "14 December", "14 to 16 December", "14/12".
 */

/** A calendar day, plus a time if the email gave one. Months are 1-12. */
export interface BookingWhen {
  y: number;
  m: number;
  d: number;
  hour?: number;
  minute?: number;
  /** Last day of a stay ("14 to 16 December"), for an all-day event */
  until?: { y: number; m: number; d: number };
}

const MONTH = String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b`;
const ORD = String.raw`(?:st|nd|rd|th)?`;
const RANGE = new RegExp(String.raw`\b(\d{1,2})${ORD}\s*(?:-|–|—|to|until)\s*(\d{1,2})${ORD}\s+(?:of\s+)?${MONTH}`, "i");
const DAY_MONTH = new RegExp(String.raw`\b(\d{1,2})${ORD}\s+(?:of\s+)?${MONTH}`, "i");
const MONTH_DAY = new RegExp(String.raw`\b${MONTH}\s+(\d{1,2})${ORD}\b`, "i");
const NUMERIC = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?\b/; // UK order: day/month
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const WEEKDAY = /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i;
const TIME_12 = /\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b/i;
const TIME_24 = /\b([01]?\d|2[0-3]):([0-5]\d)\b/;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const monthNum = (s: string) => MONTHS.indexOf(s.slice(0, 3).toLowerCase()) + 1;

type Day = { y: number; m: number; d: number };
const toUtc = ({ y, m, d }: Day) => Date.UTC(y, m - 1, d);
function fromUtc(ms: number): Day {
  const x = new Date(ms);
  return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate() };
}
const addDays = (day: Day, n: number) => fromUtc(toUtc(day) + n * 86_400_000);
const valid = (day: Day) => day.m >= 1 && day.m <= 12 && day.d >= 1 && fromUtc(toUtc(day)).d === day.d;

/** A day and month with no year: the next one on or after the day the email arrived. */
function nextYearly(m: number, d: number, received: Day): Day {
  const thisYear = { y: received.y, m, d };
  return toUtc(thisYear) < toUtc(received) ? { y: received.y + 1, m, d } : thisYear;
}

function londonDay(iso: string): Day {
  const [y, m, d] = new Date(iso).toLocaleDateString("en-CA", { timeZone: "Europe/London" }).split("-").map(Number);
  return { y, m, d };
}

/** When the booking is for, read from the email text. `receivedIso` anchors "Thursday" and dates with no year. */
export function bookingWhen(text: string, receivedIso: string): BookingWhen | undefined {
  const received = londonDay(receivedIso);
  let day: Day | undefined;
  let until: Day | undefined;

  const range = text.match(RANGE);
  const dm = text.match(DAY_MONTH);
  const md = text.match(MONTH_DAY);
  const num = text.match(NUMERIC);
  const wd = text.match(WEEKDAY);
  if (range) {
    const m = monthNum(range[3]);
    day = nextYearly(m, Number(range[1]), received);
    until = { y: day.y, m, d: Number(range[2]) };
    if (toUtc(until) < toUtc(day)) return undefined; // runs into the next month: don't guess
  } else if (dm) {
    day = nextYearly(monthNum(dm[2]), Number(dm[1]), received);
  } else if (md) {
    day = nextYearly(monthNum(md[1]), Number(md[2]), received);
  } else if (num) {
    const y = num[3] ? Number(num[3].length === 2 ? `20${num[3]}` : num[3]) : undefined;
    day = y ? { y, m: Number(num[2]), d: Number(num[1]) } : nextYearly(Number(num[2]), Number(num[1]), received);
  } else if (/\btomorrow\b/i.test(text)) {
    day = addDays(received, 1);
  } else if (/\b(tonight|today|this evening)\b/i.test(text)) {
    day = received;
  } else if (wd) {
    // The next one after the email arrived: a confirmation sent on Thursday for "Thursday" means next week.
    const ahead = (WEEKDAYS.indexOf(wd[1].toLowerCase()) - new Date(toUtc(received)).getUTCDay() + 7) % 7 || 7;
    day = addDays(received, ahead);
  }
  if (!day || !valid(day) || (until && !valid(until))) return undefined;
  if (until) return { ...day, until }; // a stay: all-day, whatever check-in time it mentions

  const t12 = text.match(TIME_12);
  const t24 = text.match(TIME_24);
  if (t12 && Number(t12[1]) >= 1 && Number(t12[1]) <= 12) {
    const h = Number(t12[1]) % 12 + (t12[3].toLowerCase() === "pm" ? 12 : 0);
    return { ...day, hour: h, minute: Number(t12[2] ?? 0) };
  }
  if (t24) return { ...day, hour: Number(t24[1]), minute: Number(t24[2]) };
  return day;
}

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Day) => `${d.y}${pad(d.m)}${pad(d.d)}`;

/** Google Calendar's `dates` value: timed in London time (2 hours), or all-day with an exclusive end. */
export function calendarDates(w: BookingWhen): string {
  if (w.hour !== undefined) {
    const startMin = w.hour * 60 + (w.minute ?? 0);
    const endMin = startMin + 120;
    const endDay = addDays(w, Math.floor(endMin / 1440));
    const hm = (min: number) => `T${pad(Math.floor((min % 1440) / 60))}${pad(min % 60)}00`;
    return `${ymd(w)}${hm(startMin)}/${ymd(endDay)}${hm(endMin)}`;
  }
  return `${ymd(w)}/${ymd(addDays(w.until ?? w, 1))}`;
}

/** A wall-clock time in London as a UTC ISO string (Outlook's links take an exact instant). */
export function londonToUtc(day: Day, hour = 0, minute = 0): string {
  const guess = new Date(Date.UTC(day.y, day.m - 1, day.d, hour, minute));
  const offset = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", timeZoneName: "shortOffset" })
    .formatToParts(guess)
    .find((p) => p.type === "timeZoneName")?.value; // "GMT" or "GMT+1"
  const hoursAhead = Number(offset?.replace("GMT", "") || 0);
  return new Date(guess.getTime() - hoursAhead * 3_600_000).toISOString();
}

const isoDay = (d: Day) => `${d.y}-${pad(d.m)}-${pad(d.d)}`;

/** Outlook on the web's "new event" page, for bookings that arrived in Outlook. */
export function outlookCalendarUrl(item: WaitingItem, account?: string): string {
  const text = `${item.subject} ${item.snippet}`;
  const { title, details } = eventText(item);
  const fields: Record<string, string> = { subject: title, body: details, location: item.from.name };
  const when = bookingWhen(text, item.lastMessageAt);
  if (when?.hour !== undefined) {
    const start = londonToUtc(when, when.hour, when.minute);
    fields.startdt = start;
    fields.enddt = new Date(Date.parse(start) + 2 * 3_600_000).toISOString();
  } else if (when) {
    fields.startdt = isoDay(when);
    fields.enddt = isoDay(addDays(when.until ?? when, 1));
    fields.allday = "true";
  }
  const path = isPersonalMicrosoftAccount(account) ? "/calendar/0/deeplink/compose" : "/calendar/deeplink/compose";
  return `${outlookWebBase(account)}${path}?${outlookQuery(fields)}`;
}

function eventText(item: WaitingItem): { title: string; details: string } {
  const party = `${item.subject} ${item.snippet}`.match(/\btable for (\d{1,2})\b/i);
  return {
    title: party ? `Table for ${party[1]} at ${item.from.name}` : item.from.name,
    details: [item.subject, item.snippet, item.url].filter(Boolean).join("\n\n"),
  };
}

/**
 * A "new event" link for a booking email, in the calendar that goes with the email: Outlook for
 * Outlook items, Google Calendar otherwise. Opens with everything filled in; you press Save.
 */
export function calendarUrl(item: WaitingItem, account?: string): string {
  if (item.channel === "outlook") return outlookCalendarUrl(item, account);
  const text = `${item.subject} ${item.snippet}`;
  const { title, details } = eventText(item);
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: title,
    details,
    location: item.from.name,
    ctz: "Europe/London",
  });
  const when = bookingWhen(text, item.lastMessageAt);
  if (when) params.set("dates", calendarDates(when));
  if (account) params.set("authuser", account);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}
