import { GIVE_UP_DAYS } from "../followups";
import { mapLimit } from "../google";
import { cleanBody, trimThread } from "../thread-context";
import type { Meeting, Person, ThreadMessage, WaitingItem } from "../types";
import type { GraphCall } from "./graph";
import { decodeEntities, isAutomated, stripQuoted } from "./parse";

/**
 * Outlook mail and calendar through Microsoft Graph, shaped exactly like the Gmail sources so
 * everything downstream (ranking, Claude, Waiting on them, delegation, clearing) treats them the same.
 * Outlook has no threads endpoint, so a thread is every message sharing a conversationId.
 */
const LOOKBACK_DAYS = 14;
const MAX_CONVERSATIONS = 60;
const MAX_SENT = 40;
const HORIZON_DAYS = 7;
const MESSAGE_FIELDS = "id,conversationId,subject,bodyPreview,from,toRecipients,ccRecipients,receivedDateTime,sentDateTime,webLink,isDraft";

export interface GraphRecipient {
  emailAddress?: { name?: string | null; address?: string | null } | null;
}

export interface GraphMessage {
  id: string;
  conversationId?: string;
  subject?: string | null;
  bodyPreview?: string | null;
  from?: GraphRecipient | null;
  toRecipients?: GraphRecipient[];
  ccRecipients?: GraphRecipient[];
  receivedDateTime?: string;
  sentDateTime?: string;
  webLink?: string;
  isDraft?: boolean;
  /** "focused" or "other": Outlook's own split between people and bulk mail */
  inferenceClassification?: string;
  internetMessageHeaders?: Array<{ name: string; value: string }>;
  uniqueBody?: { contentType?: string; content?: string };
}

interface GraphList<T> {
  value?: T[];
}

export function person(r: GraphRecipient | null | undefined): Person {
  const email = (r?.emailAddress?.address ?? "").trim().toLowerCase();
  return { name: r?.emailAddress?.name?.trim() || email, email };
}

const when = (m: GraphMessage) => m.receivedDateTime ?? m.sentDateTime ?? "";
const odataString = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** HitList's id for an Outlook conversation. Waiting on them items add "fu:" in front, as for Gmail. */
export const outlookItemId = (conversationId: string) => `ms:${conversationId}`;

export function outlookConversationId(item: Pick<WaitingItem, "id" | "channel">): string | null {
  if (item.channel !== "outlook") return null;
  return item.id.replace(/^fu:/, "").replace(/^ms:/, "");
}

/** Every message in a conversation, across all folders, oldest first, drafts left out. */
export async function conversationMessages(
  graph: GraphCall,
  conversationId: string,
  select = MESSAGE_FIELDS,
  headers?: Record<string, string>,
): Promise<GraphMessage[]> {
  const res = await graph<GraphList<GraphMessage>>(
    "/me/messages",
    { $filter: `conversationId eq ${odataString(conversationId)}`, $select: select, $top: "50" },
    headers,
  );
  return (res.value ?? []).filter((m) => !m.isDraft).sort((a, b) => when(a).localeCompare(when(b)));
}

/** The newest message per conversation, in the order given (newest first), up to `max`. */
function latestPerConversation(messages: GraphMessage[], max: number): GraphMessage[] {
  const seen = new Map<string, GraphMessage>();
  for (const m of messages) {
    if (!m.conversationId || seen.has(m.conversationId)) continue;
    seen.set(m.conversationId, m);
    if (seen.size >= max) break;
  }
  return [...seen.values()];
}

async function wholeConversation(graph: GraphCall, m: GraphMessage): Promise<GraphMessage[]> {
  try {
    const all = await conversationMessages(graph, m.conversationId!);
    return all.length > 0 ? all : [m];
  } catch (err) {
    // One conversation failing shouldn't lose the item: fall back to the message we have.
    console.error("Outlook conversation failed:", err instanceof Error ? err.message : err);
    return [m];
  }
}

/**
 * Outlook's version of "waiting on you": conversations from the last two weeks with a message in
 * your inbox, where the latest message is from someone else. Outlook's "Other" tab and automated
 * mail (unsubscribe headers, no-reply senders) are left out, like Gmail's Promotions and Updates.
 */
export async function fetchOutlookWaiting(graph: GraphCall, selfAddresses: string[], now = new Date()): Promise<WaitingItem[]> {
  const self = new Set(selfAddresses.map((a) => a.toLowerCase()));
  const since = new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000).toISOString();
  const inbox = await graph<GraphList<GraphMessage>>("/me/mailFolders/inbox/messages", {
    $filter: `receivedDateTime ge ${since}`,
    $orderby: "receivedDateTime desc",
    $top: "100",
    $select: `${MESSAGE_FIELDS},inferenceClassification,internetMessageHeaders`,
  });

  const candidates = latestPerConversation(inbox.value ?? [], MAX_CONVERSATIONS).filter((m) => {
    const from = person(m.from);
    if (!from.email || self.has(from.email)) return false;
    if (m.inferenceClassification === "other") return false;
    const headers = Object.fromEntries((m.internetMessageHeaders ?? []).map((h) => [h.name.toLowerCase(), h.value]));
    return !isAutomated(headers, from.email);
  });

  const found = await mapLimit(candidates, 8, async (m): Promise<WaitingItem | null> => {
    const thread = await wholeConversation(graph, m);
    const last = thread[thread.length - 1];
    const from = person(last.from);
    if (!from.email || self.has(from.email)) return null; // you sent the last message, nothing owed
    return {
      id: outlookItemId(m.conversationId!),
      channel: "outlook",
      url: last.webLink ?? m.webLink,
      from,
      subject: (last.subject ?? m.subject)?.trim() || "(no subject)",
      snippet: stripQuoted(decodeEntities(last.bodyPreview ?? "")),
      lastMessageAt: new Date(when(last)).toISOString(),
      messageCount: thread.length,
      knownContact: thread.some((x) => self.has(person(x.from).email)),
      isDirect: (last.toRecipients ?? []).some((r) => self.has(person(r).email)),
    };
  });
  const items = found.filter((i): i is WaitingItem => i !== null);

  // For new conversations, check whether you have ever emailed this person. One search per unique sender.
  const unknown = [...new Set(items.filter((i) => !i.knownContact).map((i) => i.from.email))];
  const known = new Set<string>();
  await mapLimit(unknown, 8, async (email) => {
    try {
      const res = await graph<GraphList<{ id: string }>>("/me/mailFolders/sentitems/messages", {
        $search: `"to:${email.replace(/"/g, "")}"`,
        $top: "1",
        $select: "id",
      });
      if ((res.value ?? []).length > 0) known.add(email);
    } catch {
      /* treat as unknown */
    }
  });
  return items.map((i) => ({ ...i, knownContact: i.knownContact || known.has(i.from.email) }));
}

/**
 * Outlook's version of "Waiting on them": conversations you sent to in the last three weeks where
 * your message is still the latest. Whether each needs chasing is decided afterwards, as for Gmail.
 */
export async function fetchOutlookAwaiting(graph: GraphCall, selfAddresses: string[], now = new Date()): Promise<WaitingItem[]> {
  const self = new Set(selfAddresses.map((a) => a.toLowerCase()));
  const since = new Date(now.getTime() - GIVE_UP_DAYS * 86_400_000).toISOString();
  const sent = await graph<GraphList<GraphMessage>>("/me/mailFolders/sentitems/messages", {
    $filter: `sentDateTime ge ${since}`,
    $orderby: "sentDateTime desc",
    $top: "60",
    $select: MESSAGE_FIELDS,
  });

  const found = await mapLimit(latestPerConversation(sent.value ?? [], MAX_SENT), 8, async (m): Promise<WaitingItem | null> => {
    const thread = await wholeConversation(graph, m);
    const last = thread[thread.length - 1];
    if (!self.has(person(last.from).email)) return null; // they've replied
    const to = (last.toRecipients ?? []).map(person).find((p) => p.email && !self.has(p.email));
    if (!to) return null; // sent only to yourself
    return {
      id: `fu:${outlookItemId(m.conversationId!)}`,
      channel: "outlook",
      url: last.webLink ?? m.webLink,
      from: to,
      subject: (last.subject ?? m.subject)?.trim() || "(no subject)",
      snippet: stripQuoted(decodeEntities(last.bodyPreview ?? "")),
      lastMessageAt: new Date(when(last)).toISOString(),
      messageCount: thread.length,
      knownContact: thread.some((x) => person(x.from).email === to.email),
      isDirect: true,
    };
  });
  return found.filter((i): i is WaitingItem => i !== null);
}

interface GraphEvent {
  id: string;
  subject?: string | null;
  start?: { dateTime?: string; timeZone?: string };
  isAllDay?: boolean;
  isCancelled?: boolean;
  attendees?: Array<GraphRecipient & { type?: string }>;
  organizer?: GraphRecipient;
  bodyPreview?: string | null;
  hasAttachments?: boolean;
  webLink?: string;
  responseStatus?: { response?: string };
}

/** Graph returns "2026-12-02T10:00:00.0000000" with the zone given separately; we ask for UTC. */
function graphUtc(dateTime: string): string {
  return new Date(`${dateTime.replace(/(\.\d{3})\d*$/, "$1").replace(/Z$/, "")}Z`).toISOString();
}

/** Teams and Zoom invites fill the body with joining instructions, which isn't an agenda. */
export function agendaText(preview: string | null | undefined): string {
  return (preview ?? "").split(/_{5,}|Microsoft Teams (?:meeting|Need help)|Join Zoom Meeting/i)[0].trim();
}

/** Timed meetings with other people in the next week, excluding ones you've declined. Same rules as Google Calendar. */
export async function fetchOutlookMeetings(graph: GraphCall, selfAddresses: string[], now = new Date()): Promise<Meeting[]> {
  const self = new Set(selfAddresses.map((a) => a.toLowerCase()));
  const res = await graph<GraphList<GraphEvent>>(
    "/me/calendarView",
    {
      startDateTime: now.toISOString(),
      endDateTime: new Date(now.getTime() + HORIZON_DAYS * 86_400_000).toISOString(),
      $orderby: "start/dateTime",
      $top: "100",
      $select: "id,subject,start,isAllDay,isCancelled,attendees,organizer,bodyPreview,hasAttachments,webLink,responseStatus",
    },
    { Prefer: 'outlook.timezone="UTC"' },
  );

  const meetings: Meeting[] = [];
  for (const ev of res.value ?? []) {
    if (ev.isAllDay || ev.isCancelled || !ev.start?.dateTime) continue;
    if (ev.responseStatus?.response === "declined") continue;
    const people = new Map<string, Person>();
    for (const p of [...(ev.attendees ?? []).filter((a) => a.type !== "resource"), ev.organizer]) {
      const who = person(p);
      if (who.email && !self.has(who.email) && !people.has(who.email)) people.set(who.email, who);
    }
    if (people.size === 0) continue;
    meetings.push({
      id: `ms:${ev.id}`,
      title: ev.subject?.trim() || "(untitled meeting)",
      start: graphUtc(ev.start.dateTime),
      attendees: [...people.values()],
      hasAgenda: agendaText(ev.bodyPreview).length > 0 || Boolean(ev.hasAttachments),
      url: ev.webLink,
    });
  }
  return meetings;
}

/**
 * The last few messages of each Outlook conversation, for Claude. Graph's uniqueBody is the part of
 * each message that isn't quoted from earlier ones, which is exactly what's wanted here.
 */
export async function fetchOutlookThreadContext(
  graph: GraphCall,
  selfAddresses: string[],
  items: WaitingItem[],
): Promise<Map<string, ThreadMessage[]>> {
  const self = new Set(selfAddresses.map((a) => a.toLowerCase()));
  const out = new Map<string, ThreadMessage[]>();
  const wanted = items.map((item) => ({ item, conv: outlookConversationId(item) })).filter((w) => w.conv);
  await mapLimit(wanted, 8, async ({ item, conv }) => {
    try {
      const messages = await conversationMessages(graph, conv!, "from,receivedDateTime,sentDateTime,isDraft,uniqueBody", {
        Prefer: 'outlook.body-content-type="text"',
      });
      const thread = trimThread(
        messages.map((m) => {
          const from = person(m.from);
          const fromYou = self.has(from.email);
          return { from: fromYou ? "You" : from.name || from.email, fromYou, at: new Date(when(m)).toISOString(), text: cleanBody(m.uniqueBody?.content ?? "") };
        }),
      );
      if (thread.length > 0) out.set(item.id, thread);
    } catch (err) {
      console.error("Outlook thread context failed for one conversation:", err instanceof Error ? err.message : err);
    }
  });
  return out;
}
