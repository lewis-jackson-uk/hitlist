import type { WaitingItem } from "./types";

/**
 * One-time login and verification codes ("Your verification code is 482913").
 * They never need a reply and go stale in minutes, so they are dropped before scoring.
 * Matched on wording, not just the word "code", so "can you review the code?" stays.
 */
const CODE_PHRASE =
  /\b(verification|security|log[- ]?in|sign[- ]?in|authenti(cation|cator)|2fa|two[- ]factor|mfa|one[- ]time)\s+(pass)?code\b/i;
const ONE_TIME = /\b(otp|one[- ]time (password|passcode|pin))\b/i;
const CODE_IS_NUMBER = /\b(code|passcode)\s*(is|:)\s*\d{3}[ -]?\d{3,5}\b/i;
const NUMBER_IS_YOUR_CODE = /\b\d{3}[ -]?\d{3,5}\s+is your\b[^.]{0,40}\bcode\b/i;

export function isLoginCode(item: Pick<WaitingItem, "subject" | "snippet">): boolean {
  const text = `${item.subject} ${item.snippet}`;
  return [CODE_PHRASE, ONE_TIME, CODE_IS_NUMBER, NUMBER_IS_YOUR_CODE].some((re) => re.test(text));
}

export function withoutLoginCodes(items: WaitingItem[]): WaitingItem[] {
  return items.filter((i) => !isLoginCode(i));
}
