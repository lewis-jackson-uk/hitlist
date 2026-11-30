import { decodeEntities, stripQuoted } from "./sources/parse";
import type { ThreadMessage } from "./types";

/**
 * Thread context for Claude: the last few messages in a conversation, with quoted
 * history removed and a cap on length, so it can judge urgency and draft with the
 * whole exchange in view rather than just the latest message.
 */
export const THREAD_MESSAGES = 5;
export const THREAD_CHARS = 3000;
/** Below this many characters left, an older message isn't worth including. */
const MIN_USEFUL = 80;

/** The parts of a Gmail message payload this needs (gmail_v1.Schema$MessagePart, loosely). */
export interface MimePart {
  mimeType?: string | null;
  body?: { data?: string | null } | null;
  parts?: MimePart[] | null;
}

function decodeBase64Url(data: string): string {
  return Buffer.from(data, "base64url").toString("utf8");
}

function findPart(part: MimePart, type: string): MimePart | undefined {
  if (part.mimeType?.toLowerCase().startsWith(type) && part.body?.data) return part;
  for (const p of part.parts ?? []) {
    const found = findPart(p, type);
    if (found) return found;
  }
  return undefined;
}

/** HTML email to plain text, dropping everything from Gmail's or Outlook's quoted history onwards. */
export function htmlToText(html: string): string {
  const cut = html.search(/<div[^>]+class="[^"]*gmail_quote|<blockquote|<div[^>]+id="(divRplyFwdMsg|appendonsend)"/i);
  return decodeEntities(
    (cut > 0 ? html.slice(0, cut) : html)
      .replace(/<(style|script|head)[^]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  );
}

/** What someone actually wrote in this message: no quoted reply chain, no "> " lines, no signature block. */
export function cleanBody(text: string): string {
  const lines: string[] = [];
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (/^--\s*$/.test(line)) break; // standard signature separator
    if (/^\s*>/.test(line)) continue; // quoted line
    lines.push(line);
  }
  return stripQuoted(lines.join("\n"))
    .replace(/[ \t ]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

/** The readable text of a Gmail message: text/plain if there is one, else the HTML as text. */
export function messageText(payload: MimePart | null | undefined): string {
  if (!payload) return "";
  const plain = findPart(payload, "text/plain");
  if (plain?.body?.data) return cleanBody(decodeBase64Url(plain.body.data));
  const html = findPart(payload, "text/html");
  if (html?.body?.data) return cleanBody(htmlToText(decodeBase64Url(html.body.data)));
  return "";
}

/**
 * Keep the last THREAD_MESSAGES messages, oldest first, within about THREAD_CHARS of text.
 * The newest messages get the budget first; older ones are shortened, then dropped.
 */
export function trimThread(messages: ThreadMessage[], maxChars = THREAD_CHARS): ThreadMessage[] {
  const recent = messages.filter((m) => m.text).slice(-THREAD_MESSAGES);
  const kept: ThreadMessage[] = [];
  let left = maxChars;
  for (let i = recent.length - 1; i >= 0; i--) {
    const m = recent[i];
    if (left < MIN_USEFUL && kept.length > 0) break;
    const text = m.text.length <= left ? m.text : `${m.text.slice(0, Math.max(0, left - 1)).trimEnd()}…`;
    kept.unshift({ ...m, text });
    left -= text.length;
  }
  return kept;
}

/** Total characters of message text, for checking the cap. */
export function threadChars(thread: ThreadMessage[]): number {
  return thread.reduce((n, m) => n + m.text.length, 0);
}
