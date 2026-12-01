import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RankedItem, ThreadMessage, WaitingItem } from "@/lib/types";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");

// A fake Gmail: threads.get returns whatever this map holds for the id, or throws.
const threadsById = new Map<string, unknown>();
const getThread = vi.fn(async ({ id }: { id: string }) => {
  if (!threadsById.has(id)) throw new Error("Not found");
  return { data: threadsById.get(id) };
});
vi.mock("googleapis", () => ({ google: { gmail: () => ({ users: { threads: { get: getThread } } }) } }));

// Capture exactly what would be sent to Claude.
const sent: Array<{ system: string; content: string }> = [];
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = {
      create: vi.fn(async (req: { system: string; messages: Array<{ content: string }> }) => {
        sent.push({ system: req.system, content: req.messages[0].content });
        return { content: [] };
      }),
    };
  },
}));

const { fetchThreadContext } = await import("@/lib/sources/gmail-thread");
const { triageWithClaude, triageFollowUpsWithClaude } = await import("@/lib/claude");
const { buildBrief } = await import("@/lib/brief");

const ME = "lewis@hitlist.app";
const now = new Date("2026-11-23T11:00:00Z");
const at = (h: number) => String(now.getTime() - h * 3_600_000);

function gmailMessage(from: string, hoursAgo: number, text: string, labels: string[] = ["INBOX"]) {
  return {
    internalDate: at(hoursAgo),
    labelIds: labels,
    payload: { mimeType: "text/plain", headers: [{ name: "From", value: from }], body: { data: b64(text) } },
  };
}

function item(id: string, over: Partial<WaitingItem> = {}): WaitingItem {
  return {
    id,
    channel: "gmail",
    from: { name: "Priya Shah", email: "priya@halcyon.co" },
    subject: "Go-live",
    snippet: "Any news?",
    lastMessageAt: new Date(now.getTime() - 5 * 3_600_000).toISOString(),
    messageCount: 3,
    knownContact: true,
    isDirect: true,
    ...over,
  };
}

beforeEach(() => {
  threadsById.clear();
  getThread.mockClear();
  sent.length = 0;
});

describe("fetchThreadContext", () => {
  it("reads full threads read-only, marks your own messages, and leaves out drafts and failures", async () => {
    threadsById.set("t1", {
      messages: [
        gmailMessage('"Priya Shah" <priya@halcyon.co>', 50, "Can you sign off the mapping by Friday?"),
        gmailMessage(`Lewis <${ME}>`, 30, "Yes, I'll confirm by Thursday.\n> Can you sign off", ["SENT"]),
        gmailMessage('"Priya Shah" <priya@halcyon.co>', 5, "Any news? Ops need it today."),
        gmailMessage(`Lewis <${ME}>`, 1, "Draft reply", ["DRAFT"]),
      ],
    });
    threadsById.set("t2", { messages: [gmailMessage(`me <lewis@alias.co>`, 80, "Could you confirm the sites?", ["SENT"])] });

    const ctx = await fetchThreadContext({} as never, ME, [
      item("t1"),
      item("fu:t2"),
      item("missing"),
      item("ms:c1", { channel: "outlook" }),
    ]);

    expect(getThread).toHaveBeenCalledWith({ userId: "me", id: "t1", format: "full" });
    expect(getThread).toHaveBeenCalledWith({ userId: "me", id: "t2", format: "full" });
    expect(getThread).toHaveBeenCalledTimes(3); // not for Outlook items
    expect(ctx.get("t1")).toEqual([
      { from: "Priya Shah", fromYou: false, at: new Date(Number(at(50))).toISOString(), text: "Can you sign off the mapping by Friday?" },
      { from: "You", fromYou: true, at: new Date(Number(at(30))).toISOString(), text: "Yes, I'll confirm by Thursday." },
      { from: "Priya Shah", fromYou: false, at: new Date(Number(at(5))).toISOString(), text: "Any news? Ops need it today." },
    ]);
    // Sent from an alias still counts as you (SENT label)
    expect(ctx.get("fu:t2")?.[0].fromYou).toBe(true);
    expect(ctx.has("missing")).toBe(false);
  });
});

describe("what Claude sees", () => {
  const thread: ThreadMessage[] = [
    { from: "Priya Shah", fromYou: false, at: "2026-11-21T09:00:00.000Z", text: "Can you sign off by Friday?" },
    { from: "You", fromYou: true, at: "2026-11-22T09:00:00.000Z", text: "Yes, by Thursday." },
    { from: "Priya Shah", fromYou: false, at: "2026-11-23T06:00:00.000Z", text: "Any news?" },
  ];
  const ranked = (i: WaitingItem): RankedItem => ({ item: i, score: 50, tier: "known", reasons: [] });

  beforeEach(() => {
    process.env.ANTHROPIC_API_KEY = "test-key";
  });

  it("sends the thread instead of the excerpt, and explains it in the prompt", async () => {
    await triageWithClaude([ranked(item("t1", { thread })), ranked(item("t2"))], now);
    const payload = JSON.parse(sent[0].content.slice(sent[0].content.indexOf("[")));
    expect(payload[0].thread).toEqual([
      { from: "Priya Shah", at: "2026-11-21T09:00:00.000Z", text: "Can you sign off by Friday?" },
      { from: "You (the founder)", at: "2026-11-22T09:00:00.000Z", text: "Yes, by Thursday." },
      { from: "Priya Shah", at: "2026-11-23T06:00:00.000Z", text: "Any news?" },
    ]);
    expect(payload[0].latest_message_excerpt).toBeUndefined();
    // A thread without context still gets the excerpt
    expect(payload[1].latest_message_excerpt).toBe("Any news?");
    expect(payload[1].thread).toBeUndefined();
    expect(sent[0].system).toContain('"thread"');
  });

  it("does the same for Waiting on them", async () => {
    await triageFollowUpsWithClaude([ranked(item("fu:t9", { thread }))], now);
    const payload = JSON.parse(sent[0].content.slice(sent[0].content.indexOf("[")));
    expect(payload[0].thread).toHaveLength(3);
    expect(payload[0].founders_message_excerpt).toBeUndefined();
  });
});

describe("buildBrief with thread context", () => {
  beforeEach(() => {
    process.env.ANTHROPIC_API_KEY = "test-key";
  });

  it("loads threads only for the items Claude reads, passes them on, and never returns them", async () => {
    const inbox = Array.from({ length: 20 }, (_, n) => item(`in${n}`, { lastMessageAt: new Date(now.getTime() - (n + 1) * 3_600_000).toISOString() }));
    const sentMail = [item("fu:s1", { lastMessageAt: new Date(now.getTime() - 80 * 3_600_000).toISOString() })];
    const loadThreads = vi.fn(async (items: WaitingItem[]) => new Map(items.map((i) => [i.id, [{ from: "Priya Shah", fromYou: false, at: i.lastMessageAt, text: `Thread for ${i.id}` }]])));

    const brief = await buildBrief({ items: inbox, sent: sentMail, meetings: [], keyContacts: [], mode: "live", now, loadThreads });

    const asked = loadThreads.mock.calls[0][0].map((i) => i.id);
    expect(loadThreads).toHaveBeenCalledOnce();
    expect(asked).toHaveLength(16); // top 15 of the main list + the one sent email
    expect(asked).toContain("fu:s1");
    // Both Claude calls got thread text
    expect(asked).not.toContain("in0"); // the newest email ranks low, so Claude doesn't read it
    expect(sent.map((s) => s.content).join("")).toContain(`Thread for ${asked[0]}`);
    expect(sent.map((s) => s.content).join("")).toContain("Thread for fu:s1");
    // Nothing from the thread goes back to the browser
    expect(JSON.stringify(brief)).not.toContain("Thread for");
  });

  it("doesn't read threads when Claude isn't used, and carries on if reading fails", async () => {
    const loadThreads = vi.fn(async () => new Map<string, ThreadMessage[]>());
    await buildBrief({ items: [item("a")], meetings: [], keyContacts: [], mode: "live", now, useClaude: false, loadThreads });
    expect(loadThreads).not.toHaveBeenCalled();

    const failing = vi.fn(async () => {
      throw new Error("Gmail down");
    });
    const brief = await buildBrief({ items: [item("a")], meetings: [], keyContacts: [], mode: "live", now, loadThreads: failing });
    expect(failing).toHaveBeenCalledOnce();
    expect(brief.ranked).toHaveLength(1);
    expect(sent.at(-1)!.content).toContain('"latest_message_excerpt": "Any news?"');
  });
});
