import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProgressEvent } from "@/lib/progress";
import type { Brief, WaitingItem } from "@/lib/types";

// Session, Google, Graph and the token endpoint are all faked: this checks how the route combines
// Gmail and Outlook, refreshes and saves Microsoft tokens, and copes when one account fails.
const session: Record<string, any> & { save: ReturnType<typeof vi.fn> } = { save: vi.fn() };
vi.mock("@/lib/session", () => ({ getSession: async () => session }));
vi.mock("@/lib/google", async (orig) => ({
  ...(await orig<typeof import("@/lib/google")>()),
  googleConfigured: () => true,
  oauthClient: () => ({ setCredentials: () => undefined, on: () => undefined, getAccessToken: async () => ({ token: "t" }) }),
}));
const microsoftAccessToken = vi.fn();
vi.mock("@/lib/microsoft", async (orig) => ({
  ...(await orig<typeof import("@/lib/microsoft")>()),
  microsoftConfigured: () => true,
  microsoftAccessToken: (...args: unknown[]) => microsoftAccessToken(...args),
}));
vi.mock("@/lib/claude", () => ({ claudeConfigured: () => false, triageWithClaude: async () => new Map(), triageFollowUpsWithClaude: async () => new Map() }));

const now = Date.now();
const item = (id: string, channel: WaitingItem["channel"], email: string, hoursAgo = 30): WaitingItem => ({
  id,
  channel,
  from: { name: email.split("@")[0], email },
  subject: `Subject ${id}`,
  snippet: "Can you confirm by Friday?",
  lastMessageAt: new Date(now - hoursAgo * 3_600_000).toISOString(),
  messageCount: 2,
  knownContact: true,
  isDirect: true,
});

const gmail = { inbox: vi.fn(), sent: vi.fn(), meetings: vi.fn() };
const outlook = { inbox: vi.fn(), sent: vi.fn(), meetings: vi.fn() };
vi.mock("@/lib/sources/gmail", () => ({ fetchWaitingEmails: () => gmail.inbox() }));
vi.mock("@/lib/sources/gmail-sent", () => ({ fetchAwaitingReplies: () => gmail.sent() }));
vi.mock("@/lib/sources/calendar", () => ({ fetchMeetings: () => gmail.meetings() }));
vi.mock("@/lib/sources/gmail-thread", () => ({ fetchThreadContext: async () => new Map() }));
const graphTokens: string[] = [];
vi.mock("@/lib/sources/graph", () => ({ graphClient: (token: string) => (graphTokens.push(token), async () => ({})) }));
vi.mock("@/lib/sources/outlook", () => ({
  fetchOutlookWaiting: (_g: unknown, self: string[]) => outlook.inbox(self),
  fetchOutlookAwaiting: () => outlook.sent(),
  fetchOutlookMeetings: () => outlook.meetings(),
  fetchOutlookThreadContext: async () => new Map(),
}));

const { GET } = await import("@/app/api/brief/route");
const { MicrosoftAuthError } = await import("@/lib/microsoft");

async function events(res: Response): Promise<ProgressEvent[]> {
  return (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
}
const briefOf = (ev: ProgressEvent[]): Brief => {
  const last = ev.at(-1)!;
  if (last.type !== "brief") throw new Error(JSON.stringify(last));
  return last.brief;
};
const microsoft = (over = {}) => ({
  email: "lewis@outlook.com",
  tokens: { access_token: "ms-at", refresh_token: "ms-rt", expiry_date: now + 3_600_000 },
  ...over,
});

beforeEach(() => {
  for (const k of Object.keys(session)) if (k !== "save") delete session[k];
  session.save.mockReset();
  graphTokens.length = 0;
  microsoftAccessToken.mockReset().mockResolvedValue({ accessToken: "ms-at" });
  gmail.inbox.mockReset().mockResolvedValue([item("g1", "gmail", "priya@halcyon.co")]);
  gmail.sent.mockReset().mockResolvedValue([]);
  gmail.meetings.mockReset().mockResolvedValue([]);
  outlook.inbox.mockReset().mockResolvedValue([item("ms:o1", "outlook", "grace@meridian.co.uk")]);
  outlook.sent.mockReset().mockResolvedValue([{ ...item("fu:ms:o2", "outlook", "daniel@northgate.co.uk", 100), snippet: "Could you let me know by March?" }]);
  outlook.meetings.mockReset().mockResolvedValue([]);
});

describe("Microsoft only", () => {
  it("builds the whole list from Outlook, with Outlook stages", async () => {
    session.microsoft = microsoft();
    const ev = await events(await GET(new Request("http://x/api/brief?stream=1")));
    expect(ev[0]).toEqual({ type: "stages", stages: ["outlook", "outlookSent", "outlookCalendar"] });
    const brief = briefOf(ev);
    expect(brief.ranked.map((r) => r.item.id)).toEqual(["ms:o1"]);
    expect(brief.followUps?.map((r) => r.item.id)).toEqual(["fu:ms:o2"]);
    expect(brief.account).toBe("lewis@outlook.com");
    expect(brief.accounts).toEqual({ google: undefined, microsoft: "lewis@outlook.com" });
    expect(brief.sources).toMatchObject({ gmail: false, outlook: true, gmailAvailable: true, outlookAvailable: true });
    expect(gmail.inbox).not.toHaveBeenCalled();
    expect(outlook.inbox).toHaveBeenCalledWith(["lewis@outlook.com"]);
  });

  it("saves refreshed Microsoft tokens before streaming starts", async () => {
    session.microsoft = microsoft({ tokens: { refresh_token: "old-rt", expiry_date: now - 1 } });
    const fresh = { access_token: "new-at", refresh_token: "new-rt", expiry_date: now + 3_600_000 };
    microsoftAccessToken.mockResolvedValue({ accessToken: "new-at", refreshed: fresh });
    const res = await GET(new Request("http://x/api/brief?stream=1"));
    expect(session.save).toHaveBeenCalledOnce();
    expect(session.microsoft.tokens).toEqual(fresh);
    expect(graphTokens).toEqual(["new-at"]);
    await res.text();
  });

  it("refreshes in plain JSON mode too, since Microsoft rotates refresh tokens", async () => {
    session.microsoft = microsoft({ tokens: { refresh_token: "old-rt" } });
    microsoftAccessToken.mockResolvedValue({ accessToken: "a", refreshed: { access_token: "a", refresh_token: "rotated", expiry_date: now } });
    const res = await GET(new Request("http://x/api/brief"));
    expect((await res.json()).ranked).toHaveLength(1);
    expect(session.microsoft.tokens.refresh_token).toBe("rotated");
    expect(session.save).toHaveBeenCalled();
  });

  it("signs you out cleanly when Microsoft access was revoked", async () => {
    session.microsoft = microsoft();
    microsoftAccessToken.mockRejectedValue(new MicrosoftAuthError("invalid_grant", "revoked"));
    const res = await GET(new Request("http://x/api/brief?stream=1"));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "not_signed_in", providers: { google: true, microsoft: true } });
    expect(session.microsoft).toBeUndefined();
    expect(session.save).toHaveBeenCalled();
  });
});

describe("Gmail and Microsoft together", () => {
  beforeEach(() => {
    session.email = "lewis@gmail.com";
    session.tokens = { access_token: "g-at", refresh_token: "g-rt" };
    session.microsoft = microsoft();
  });

  it("merges both inboxes and both sent lists into one ranking", async () => {
    const ev = await events(await GET(new Request("http://x/api/brief?stream=1")));
    expect(ev[0]).toEqual({ type: "stages", stages: ["gmail", "sent", "calendar", "outlook", "outlookSent", "outlookCalendar"] });
    const brief = briefOf(ev);
    expect(brief.ranked.map((r) => r.item.id).sort()).toEqual(["g1", "ms:o1"]);
    expect(brief.followUps?.map((r) => r.item.id)).toEqual(["fu:ms:o2"]);
    expect(brief.account).toBe("lewis@gmail.com"); // unchanged, so saved clears and delegations still match
    expect(brief.accounts).toEqual({ google: "lewis@gmail.com", microsoft: "lewis@outlook.com" });
    // Outlook is told about both of your addresses
    expect(outlook.inbox).toHaveBeenCalledWith(["lewis@gmail.com", "lewis@outlook.com"]);
  });

  it("keeps Gmail when Outlook fails, with a warning", async () => {
    outlook.inbox.mockRejectedValue(new Error("Microsoft Graph 503"));
    outlook.meetings.mockRejectedValue(new Error("Microsoft Graph 503"));
    const brief = briefOf(await events(await GET(new Request("http://x/api/brief?stream=1"))));
    expect(brief.ranked.map((r) => r.item.id)).toEqual(["g1"]);
    expect(brief.warnings).toEqual(["Couldn't read Outlook this time, so this list leaves it out. Try refreshing."]);
  });

  it("keeps Outlook when Gmail fails, with a warning", async () => {
    gmail.inbox.mockRejectedValue(new Error("Gmail 500"));
    const brief = briefOf(await events(await GET(new Request("http://x/api/brief?stream=1"))));
    expect(brief.ranked.map((r) => r.item.id)).toEqual(["ms:o1"]);
    expect(brief.warnings).toContain("Couldn't read Gmail this time, so this list leaves it out. Try refreshing.");
  });

  it("drops a revoked Microsoft connection but still shows Gmail", async () => {
    microsoftAccessToken.mockRejectedValue(new MicrosoftAuthError("invalid_grant", "revoked"));
    const brief = briefOf(await events(await GET(new Request("http://x/api/brief?stream=1"))));
    expect(session.microsoft).toBeUndefined();
    expect(brief.ranked.map((r) => r.item.id)).toEqual(["g1"]);
    expect(brief.sources?.outlook).toBe(false);
    expect(brief.warnings).toContain("Outlook was disconnected. Connect it again to include Outlook.");
  });
});

describe("signed out", () => {
  it("tells the page which sign-ins are available", async () => {
    const res = await GET(new Request("http://x/api/brief?stream=1"));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "not_signed_in", providers: { google: true, microsoft: true } });
  });
});
