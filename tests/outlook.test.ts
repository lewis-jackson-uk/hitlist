import { describe, expect, it, vi } from "vitest";
import { GraphError, type GraphCall } from "@/lib/sources/graph";
import {
  agendaText,
  fetchOutlookAwaiting,
  fetchOutlookMeetings,
  fetchOutlookThreadContext,
  fetchOutlookWaiting,
  outlookConversationId,
  type GraphMessage,
} from "@/lib/sources/outlook";
import type { WaitingItem } from "@/lib/types";

const ME = "lewis@hitlist.onmicrosoft.com";
const now = new Date("2026-11-23T11:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
const addr = (address: string, name = "") => ({ emailAddress: { address, name } });

function msg(over: Partial<GraphMessage> & { conv: string; from: string; at: number; fromName?: string }): GraphMessage {
  const { conv, from, at, fromName, ...rest } = over;
  return {
    id: `${conv}-${at}`,
    conversationId: conv,
    subject: "Subject",
    bodyPreview: "Preview",
    from: addr(from, fromName ?? from.split("@")[0]),
    toRecipients: [addr(from === ME ? "someone@else.co" : ME)],
    receivedDateTime: hoursAgo(at),
    sentDateTime: hoursAgo(at),
    webLink: `https://outlook.office.com/mail/item/${conv}`,
    inferenceClassification: "focused",
    ...rest,
  };
}

/** A fake Graph: answers by path, records every call. */
function fakeGraph(answer: (path: string, params: Record<string, string>, headers: Record<string, string>) => unknown) {
  const calls: Array<{ path: string; params: Record<string, string>; headers: Record<string, string> }> = [];
  const graph = (async (path: string, params: Record<string, string> = {}, headers: Record<string, string> = {}) => {
    calls.push({ path, params, headers });
    const r = answer(path, params, headers);
    if (r instanceof Error) throw r;
    return r;
  }) as GraphCall;
  return { graph, calls };
}

/** Conversation lookups: `/me/messages?$filter=conversationId eq 'x'`. */
const convOf = (params: Record<string, string>) => params.$filter?.match(/conversationId eq '(.+)'/)?.[1].replace(/''/g, "'");

describe("Outlook inbox: waiting on you", () => {
  const conversations: Record<string, GraphMessage[] | Error> = {
    c1: [
      msg({ conv: "c1", from: "priya@halcyon.co", fromName: "Priya Shah", at: 60 }),
      msg({ conv: "c1", from: ME, at: 40 }),
      msg({
        conv: "c1",
        from: "priya@halcyon.co",
        fromName: "Priya Shah",
        at: 5,
        subject: "RE: Go-live",
        bodyPreview: "Can you sign off the mapping today? From: Lewis Sent: Monday To: Priya",
      }),
    ],
    c2: [msg({ conv: "c2", from: "tom@northlight.vc", at: 30 }), msg({ conv: "c2", from: ME, at: 10 })],
    c6: [msg({ conv: "c6", from: "new@prospect.io", fromName: "Nia", at: 8 })],
    c7: [msg({ conv: "c7", from: "cold@sales.io", at: 9 })],
    c8: new GraphError(500, "ServiceUnavailable", "Microsoft Graph 500"),
    "it's": [msg({ conv: "it's", from: "quote@x.co", at: 12 })],
  };
  const inbox = [
    (conversations.c1 as GraphMessage[])[2], // Priya's latest
    msg({ conv: "c1", from: "priya@halcyon.co", at: 60 }), // older message in the same conversation
    msg({ conv: "c2", from: "tom@northlight.vc", at: 30 }), // you've replied since
    msg({ conv: "c3", from: "news@brand.com", at: 7, internetMessageHeaders: [{ name: "List-Unsubscribe", value: "<mailto:x>" }] }),
    msg({ conv: "c4", from: "deals@shop.com", at: 6, inferenceClassification: "other" }),
    msg({ conv: "c5", from: "no-reply@service.com", at: 4 }),
    msg({ conv: "c6", from: "new@prospect.io", fromName: "Nia", at: 8 }),
    msg({ conv: "c7", from: "cold@sales.io", at: 9 }),
    msg({ conv: "c8", from: "ben@halcyon.co", fromName: "Ben", at: 20, bodyPreview: "Fallback works" }),
    msg({ conv: "c9", from: ME, at: 3 }), // a note to yourself landing in your inbox
    msg({ conv: "it's", from: "quote@x.co", at: 12 }),
  ];

  const { graph, calls } = fakeGraph((path, params) => {
    if (path === "/me/mailFolders/inbox/messages") return { value: inbox };
    if (path === "/me/messages") return conversations[convOf(params)!] ?? { value: [] };
    if (path === "/me/mailFolders/sentitems/messages") return { value: params.$search === '"to:new@prospect.io"' ? [{ id: "s" }] : [] };
    throw new Error(`unexpected ${path}`);
  });
  // conversations are returned as { value }
  const wrapped: GraphCall = (async (path: string, params?: Record<string, string>, headers?: Record<string, string>) => {
    const r = await graph(path, params, headers);
    return Array.isArray(r) ? { value: r } : r;
  }) as GraphCall;

  it("keeps conversations where someone else wrote last, shaped like Gmail items", async () => {
    const items = await fetchOutlookWaiting(wrapped, [ME], now);
    const byId = Object.fromEntries(items.map((i) => [i.id, i]));
    expect(Object.keys(byId).sort()).toEqual(["ms:c1", "ms:c6", "ms:c7", "ms:c8", "ms:it's"].sort());
    expect(byId["ms:c1"]).toEqual({
      id: "ms:c1",
      channel: "outlook",
      url: "https://outlook.office.com/mail/item/c1",
      from: { name: "Priya Shah", email: "priya@halcyon.co" },
      subject: "RE: Go-live",
      snippet: "Can you sign off the mapping today?",
      lastMessageAt: hoursAgo(5),
      messageCount: 3,
      knownContact: true, // you're in the conversation
      isDirect: true,
    });
  });

  it("checks sent mail for people you've written to before, and falls back when a conversation fails", async () => {
    const items = await fetchOutlookWaiting(wrapped, [ME], now);
    const byId = Object.fromEntries(items.map((i) => [i.id, i]));
    expect(byId["ms:c6"].knownContact).toBe(true);
    expect(byId["ms:c7"].knownContact).toBe(false);
    expect(byId["ms:c8"]).toMatchObject({ messageCount: 1, snippet: "Fallback works", from: { name: "Ben" } });
  });

  it("asks Graph for the last two weeks of the inbox with the headers it needs", async () => {
    calls.length = 0;
    await fetchOutlookWaiting(wrapped, [ME], now);
    const list = calls.find((c) => c.path === "/me/mailFolders/inbox/messages")!;
    expect(list.params.$filter).toBe(`receivedDateTime ge ${hoursAgo(14 * 24)}`);
    expect(list.params.$orderby).toBe("receivedDateTime desc");
    expect(list.params.$select).toContain("internetMessageHeaders");
    // Quotes in ids are escaped for OData
    expect(calls.some((c) => c.params.$filter === "conversationId eq 'it''s'")).toBe(true);
    // Each conversation is looked up once, not once per inbox message
    expect(calls.filter((c) => c.path === "/me/messages" && convOf(c.params) === "c1")).toHaveLength(1);
  });
});

describe("Outlook sent mail: waiting on them", () => {
  const conversations: Record<string, GraphMessage[]> = {
    s1: [
      msg({ conv: "s1", from: "ben@halcyon.co", fromName: "Ben Ashworth", at: 200 }),
      msg({ conv: "s1", from: ME, at: 100, toRecipients: [addr("ben@halcyon.co", "Ben Ashworth")], bodyPreview: "Could you confirm the sites?" }),
    ],
    s2: [msg({ conv: "s2", from: ME, at: 90, toRecipients: [addr("tom@x.co")] }), msg({ conv: "s2", from: "tom@x.co", at: 50 })],
    s3: [msg({ conv: "s3", from: ME, at: 80, toRecipients: [addr(ME)] })],
    s4: [msg({ conv: "s4", from: ME, at: 70, toRecipients: [addr(ME), addr("zoe@board.co", "Zoe")] })],
  };
  const sent = Object.values(conversations).map((c) => c.find((m) => m.from?.emailAddress?.address === ME)!);
  const { graph, calls } = fakeGraph((path, params) => {
    if (path === "/me/mailFolders/sentitems/messages") return { value: sent };
    if (path === "/me/messages") return { value: conversations[convOf(params)!] };
    throw new Error(path);
  });

  it("keeps threads where your message is still the latest, addressed to the first other recipient", async () => {
    const items = await fetchOutlookAwaiting(graph, [ME], now);
    expect(items.map((i) => i.id).sort()).toEqual(["fu:ms:s1", "fu:ms:s4"]);
    const s1 = items.find((i) => i.id === "fu:ms:s1")!;
    expect(s1).toMatchObject({
      channel: "outlook",
      from: { name: "Ben Ashworth", email: "ben@halcyon.co" },
      snippet: "Could you confirm the sites?",
      lastMessageAt: hoursAgo(100),
      messageCount: 2,
      knownContact: true,
    });
    expect(items.find((i) => i.id === "fu:ms:s4")!.from.email).toBe("zoe@board.co");
    expect(calls[0].params.$filter).toBe(`sentDateTime ge ${hoursAgo(21 * 24)}`);
  });
});

describe("Outlook calendar", () => {
  const events = [
    {
      id: "e1",
      subject: "Halcyon pilot review",
      start: { dateTime: "2026-11-24T10:00:00.0000000", timeZone: "UTC" },
      attendees: [
        { ...addr("priya@halcyon.co", "Priya Shah"), type: "required" },
        { ...addr(ME, "Lewis"), type: "required" },
        { ...addr("room-3@halcyon.co", "Room 3"), type: "resource" },
      ],
      organizer: addr("ben@halcyon.co", "Ben Ashworth"),
      bodyPreview: "________________________________________________ Microsoft Teams meeting Join on your computer",
      webLink: "https://outlook.office.com/calendar/item/e1",
    },
    { id: "e2", subject: "Board prep", start: { dateTime: "2026-11-25T14:30:00.0000000", timeZone: "UTC" }, attendees: [addr("zoe@board.co", "Zoe")], organizer: addr(ME), bodyPreview: "1. Numbers 2. Hiring" },
    { id: "e3", subject: "Holiday", isAllDay: true, start: { dateTime: "2026-11-26T00:00:00.0000000" }, attendees: [addr("x@y.co")] },
    { id: "e4", subject: "Declined", start: { dateTime: "2026-11-26T09:00:00.0000000" }, attendees: [addr("x@y.co")], responseStatus: { response: "declined" } },
    { id: "e5", subject: "Cancelled", isCancelled: true, start: { dateTime: "2026-11-26T09:00:00.0000000" }, attendees: [addr("x@y.co")] },
    { id: "e6", subject: "Focus time", start: { dateTime: "2026-11-26T09:00:00.0000000" }, attendees: [], organizer: addr(ME) },
  ];
  const { graph, calls } = fakeGraph(() => ({ value: events }));

  it("keeps timed meetings with other people, in UTC, and reads Teams boilerplate as no agenda", async () => {
    const meetings = await fetchOutlookMeetings(graph, [ME], now);
    expect(meetings).toEqual([
      {
        id: "ms:e1",
        title: "Halcyon pilot review",
        start: "2026-11-24T10:00:00.000Z",
        attendees: [
          { name: "Priya Shah", email: "priya@halcyon.co" },
          { name: "Ben Ashworth", email: "ben@halcyon.co" },
        ],
        hasAgenda: false,
        url: "https://outlook.office.com/calendar/item/e1",
      },
      { id: "ms:e2", title: "Board prep", start: "2026-11-25T14:30:00.000Z", attendees: [{ name: "Zoe", email: "zoe@board.co" }], hasAgenda: true, url: undefined },
    ]);
    expect(calls[0].path).toBe("/me/calendarView");
    expect(calls[0].headers.Prefer).toBe('outlook.timezone="UTC"');
    expect(calls[0].params.endDateTime).toBe(new Date(now.getTime() + 7 * 86_400_000).toISOString());
  });

  it("separates a real agenda from joining instructions", () => {
    expect(agendaText("Agenda: pricing, then rollout. ________________ Microsoft Teams meeting")).toBe("Agenda: pricing, then rollout.");
    expect(agendaText("Join Zoom Meeting https://zoom.us/j/1")).toBe("");
    expect(agendaText(null)).toBe("");
  });
});

describe("Outlook thread context for Claude", () => {
  it("uses each message's own text (uniqueBody), marks yours, and skips other channels", async () => {
    const { graph, calls } = fakeGraph(() => ({
      value: [
        { ...msg({ conv: "c1", from: "priya@halcyon.co", fromName: "Priya Shah", at: 50 }), uniqueBody: { content: "Can you sign by Friday?\r\n\r\nPriya" } },
        { ...msg({ conv: "c1", from: ME, at: 30 }), uniqueBody: { content: "Yes, Thursday." } },
        { ...msg({ conv: "c1", from: ME, at: 20 }), isDraft: true, uniqueBody: { content: "unsent draft" } },
        { ...msg({ conv: "c1", from: "priya@halcyon.co", fromName: "Priya Shah", at: 5 }), uniqueBody: { content: "Any news?" } },
      ],
    }));
    const items = [
      { id: "ms:c1", channel: "outlook" },
      { id: "fu:ms:c1", channel: "outlook" },
      { id: "gmail-thread", channel: "gmail" },
    ] as WaitingItem[];
    const ctx = await fetchOutlookThreadContext(graph, [ME], items);
    expect(ctx.get("ms:c1")).toEqual([
      { from: "Priya Shah", fromYou: false, at: hoursAgo(50), text: "Can you sign by Friday?\nPriya" },
      { from: "You", fromYou: true, at: hoursAgo(30), text: "Yes, Thursday." },
      { from: "Priya Shah", fromYou: false, at: hoursAgo(5), text: "Any news?" },
    ]);
    expect(ctx.has("fu:ms:c1")).toBe(true);
    expect(ctx.has("gmail-thread")).toBe(false);
    expect(calls).toHaveLength(2);
    expect(calls[0].headers.Prefer).toBe('outlook.body-content-type="text"');
    expect(calls[0].params.$select).toContain("uniqueBody");
  });

  it("maps item ids back to conversation ids", () => {
    expect(outlookConversationId({ id: "ms:AAQk=", channel: "outlook" })).toBe("AAQk=");
    expect(outlookConversationId({ id: "fu:ms:AAQk=", channel: "outlook" })).toBe("AAQk=");
    expect(outlookConversationId({ id: "t1", channel: "gmail" })).toBeNull();
  });
});

describe("graph client", () => {
  it("sends the token, encodes spaces as %20, keeps $ in names, and retries once when throttled", async () => {
    const { graphClient } = await import("@/lib/sources/graph");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 429, headers: { "retry-after": "0" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ value: [1] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await graphClient("tok")("/me/messages", { $filter: "conversationId eq 'a b'" });
    expect(res).toEqual({ value: [1] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe("https://graph.microsoft.com/v1.0/me/messages?$filter=conversationId%20eq%20'a%20b'");
    expect(init.headers.Authorization).toBe("Bearer tok");
    vi.unstubAllGlobals();
  });

  it("turns Graph errors into GraphError with the status and code", async () => {
    const { graphClient } = await import("@/lib/sources/graph");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: "InvalidAuthenticationToken", message: "expired" } }), { status: 401 })));
    await expect(graphClient("tok")("/me")).rejects.toMatchObject({ status: 401, code: "InvalidAuthenticationToken" });
    vi.unstubAllGlobals();
  });
});
