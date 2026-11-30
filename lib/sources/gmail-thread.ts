import { google } from "googleapis";
import { mapLimit, type GoogleAuth } from "../google";
import { messageText, trimThread } from "../thread-context";
import type { ThreadMessage, WaitingItem } from "../types";
import { parseAddress } from "./parse";

/** Gmail thread id for an item: inbox items use it directly, Waiting on them items carry an "fu:" prefix. */
export function gmailThreadId(item: Pick<WaitingItem, "id" | "channel">): string | null {
  if (item.channel !== "gmail") return null;
  return item.id.startsWith("fu:") ? item.id.slice(3) : item.id;
}

/**
 * Read the last few messages of each thread in full, for Claude. Read-only (gmail.readonly).
 * One request per thread, 8 at a time. A thread that fails to load is just left out.
 * Returns a map keyed by item id.
 */
export async function fetchThreadContext(
  auth: GoogleAuth,
  selfEmail: string,
  items: WaitingItem[],
): Promise<Map<string, ThreadMessage[]>> {
  const gmail = google.gmail({ version: "v1", auth });
  const self = selfEmail.toLowerCase();
  const out = new Map<string, ThreadMessage[]>();
  const wanted = items.map((i) => ({ item: i, threadId: gmailThreadId(i) })).filter((w) => w.threadId);

  await mapLimit(wanted, 8, async ({ item, threadId }) => {
    try {
      const res = await gmail.users.threads.get({ userId: "me", id: threadId!, format: "full" });
      const messages: ThreadMessage[] = (res.data.messages ?? [])
        .filter((m) => !m.labelIds?.includes("DRAFT"))
        .map((m) => {
          const fromHeader = m.payload?.headers?.find((h) => h.name?.toLowerCase() === "from")?.value;
          const from = parseAddress(fromHeader);
          const fromYou = from.email === self || Boolean(m.labelIds?.includes("SENT"));
          return {
            from: fromYou ? "You" : from.name || from.email,
            fromYou,
            at: new Date(Number(m.internalDate ?? 0)).toISOString(),
            text: messageText(m.payload),
          };
        });
      const thread = trimThread(messages);
      if (thread.length > 0) out.set(item.id, thread);
    } catch (err) {
      console.error("Thread context failed for one thread:", err instanceof Error ? err.message : err);
    }
  });
  return out;
}
