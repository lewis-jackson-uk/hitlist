import type { LowValueKind, WaitingItem } from "./types";

/**
 * Emails that are rarely worth acting on: notes to yourself, booking confirmations and
 * sign-in links. Unlike login codes they are not removed. They get a small label and a
 * one-tap Clear on the row, because now and then one does need a reply.
 */
export const LOW_VALUE_LABELS: Record<LowValueKind, string> = {
  self: "Sent to yourself",
  booking: "Booking",
  signin: "Sign-in link",
};

/** Booking platforms for restaurants, hotels and stays. Subdomains count (partners.collinsbookings.com). */
export const BOOKING_DOMAINS = [
  "collinsbookings.com",
  "opentable.com",
  "opentable.co.uk",
  "resy.com",
  "sevenrooms.com",
  "designmynight.com",
  "thefork.com",
  "thefork.co.uk",
  "quandoo.com",
  "quandoo.co.uk",
  "resdiary.com",
  "tablein.com",
  "exploretock.com",
  "booking.com",
  "airbnb.com",
  "airbnb.co.uk",
  "expedia.com",
  "expedia.co.uk",
  "hotels.com",
];

const BOOKING_TEXT = new RegExp(
  [
    String.raw`\b(booking|reservation|table)\s+(is\s+|has been\s+)?(confirmed|confirmation)\b`,
    String.raw`\b(booking|reservation|confirmation)\s+(reference|ref|number|no\.?)\b`,
    String.raw`\bconfirm(ing)?\s+(the|my|our|your)\s+(booking|reservation)\b`,
    String.raw`\byour\s+(booking|reservation|table|stay)\s+(at|for|with|on)\b`,
    String.raw`\b(cancel|amend|modify|manage)\s+your\s+(booking|reservation)\b`,
  ].join("|"),
  "i",
);

const SIGN_IN_TEXT = new RegExp(
  [
    String.raw`\b(magic|sign[- ]?in|log[- ]?in)\s+link\b`,
    String.raw`\b(click|tap|use|follow)\s+(the|this)\s+(link|button)\s+(below\s+)?to\s+(sign|log)[- ]?in\b`,
    String.raw`\b(sign|log)[- ]?in\s+to\s+[\w .-]{1,30}\s+with\s+(this|the)\s+link\b`,
    String.raw`\bnew\s+(sign|log)[- ]?in\s+(to|from|on)\b`,
    String.raw`\b(sign|log)[- ]?in\s+(attempt|request)\b`,
    String.raw`\breset\s+your\s+password\b`,
  ].join("|"),
  "i",
);

function domainOf(email: string): string {
  return email.slice(email.lastIndexOf("@") + 1).toLowerCase();
}

export function isBookingPlatform(email: string): boolean {
  const d = domainOf(email);
  return BOOKING_DOMAINS.some((b) => d === b || d.endsWith(`.${b}`));
}

/**
 * Which low-value kind an item is, if any. `account` is your own address (or addresses, with Gmail and
 * Outlook both connected): anything from it is a note to self.
 * Sources also set `sentToSelf` for mail from one of your aliases. Order matters: self, then sign-in, then booking.
 */
export function lowValueKind(
  item: Pick<WaitingItem, "from" | "subject" | "snippet" | "sentToSelf">,
  account?: string | string[],
): LowValueKind | undefined {
  const own = (Array.isArray(account) ? account : account ? [account] : []).map((a) => a.toLowerCase());
  if (item.sentToSelf || own.includes(item.from.email.toLowerCase())) return "self";
  const text = `${item.subject} ${item.snippet}`;
  if (SIGN_IN_TEXT.test(text)) return "signin";
  if (isBookingPlatform(item.from.email) || BOOKING_TEXT.test(text)) return "booking";
  return undefined;
}

export function labelLowValue(items: WaitingItem[], account?: string | string[]): WaitingItem[] {
  return items.map((i) => {
    const kind = lowValueKind(i, account);
    return kind ? { ...i, lowValue: kind } : i;
  });
}
