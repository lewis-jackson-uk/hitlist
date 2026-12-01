import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProgressEvent } from "@/lib/progress";

// Everything that touches Google, Slack or cookies is faked, so this checks the route's own work:
// which stages it reports, in what order, and that the brief comes last.
const session: Record<string, unknown> & { save: ReturnType<typeof vi.fn> } = { save: vi.fn() };
vi.mock("@/lib/session", () => ({ getSession: async () => session }));
vi.mock("@/lib/google", () => ({
  googleConfigured: () => true,
  oauthClient: () => ({ setCredentials: () => undefined, on: () => undefined, getAccessToken: async () => ({ token: "t" }) }),
}));
const slackCall = vi.fn();
vi.mock("@/lib/sources/slack", async (orig) => ({
  ...(await orig<typeof import("@/lib/sources/slack")>()),
  slackClient: () => slackCall,
  fetchWaitingSlack: async () => [],
  slackConfigured: () => true,
}));
vi.mock("@/lib/sources/gmail", () => ({ fetchWaitingEmails: async () => [] }));
vi.mock("@/lib/sources/gmail-sent", () => ({ fetchAwaitingReplies: async () => [] }));
vi.mock("@/lib/sources/calendar", () => ({ fetchMeetings: async () => [] }));
vi.mock("@/lib/sources/gmail-thread", () => ({ fetchThreadContext: async () => new Map() }));
vi.mock("@/lib/claude", () => ({
  claudeConfigured: () => true,
  triageWithClaude: async () => new Map(),
  triageFollowUpsWithClaude: async () => new Map(),
}));

const { GET } = await import("@/app/api/brief/route");
const { SlackError } = await import("@/lib/sources/slack");

async function events(res: Response): Promise<ProgressEvent[]> {
  return (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
}

beforeEach(() => {
  for (const k of Object.keys(session)) if (k !== "save") delete session[k];
  Object.assign(session, { email: "me@x.co", tokens: { access_token: "a" } });
  session.save.mockReset();
  slackCall.mockReset();
});

describe("streamed brief", () => {
  it("reports each stage starting and finishing, threads then Claude last, then the brief", async () => {
    const res = await GET(new Request("http://x/api/brief?stream=1"));
    expect(res.headers.get("content-type")).toContain("ndjson");
    const ev = await events(res);
    expect(ev[0]).toEqual({ type: "stages", stages: ["gmail", "sent", "calendar", "threads", "claude"] });
    for (const s of ["gmail", "sent", "calendar", "threads", "claude"]) {
      const start = ev.findIndex((e) => e.type === "start" && e.stage === s);
      const done = ev.findIndex((e) => e.type === "done" && e.stage === s);
      expect(start, s).toBeGreaterThan(0);
      expect(done, s).toBeGreaterThan(start);
    }
    const claudeStart = ev.findIndex((e) => e.type === "start" && e.stage === "claude");
    expect(ev.slice(0, claudeStart).filter((e) => e.type === "done")).toHaveLength(4);
    expect(ev.at(-1)?.type).toBe("brief");
  });

  it("includes Slack only when it's connected, and checks it before streaming", async () => {
    session.slack = { token: "xoxp", userId: "U1", teamId: "T1", teamUrl: "https://x.slack.com" };
    slackCall.mockResolvedValue({ ok: true });
    const ev = await events(await GET(new Request("http://x/api/brief?stream=1")));
    expect(ev[0]).toEqual({ type: "stages", stages: ["gmail", "sent", "calendar", "slack", "threads", "claude"] });
    expect(slackCall).toHaveBeenCalledWith("auth.test");
  });

  it("drops a revoked Slack connection and saves that before streaming", async () => {
    session.slack = { token: "xoxp", userId: "U1", teamId: "T1", teamUrl: "https://x.slack.com" };
    slackCall.mockRejectedValue(new SlackError("token_revoked"));
    const ev = await events(await GET(new Request("http://x/api/brief?stream=1")));
    expect(session.save).toHaveBeenCalledOnce();
    expect(ev[0]).toEqual({ type: "stages", stages: ["gmail", "sent", "calendar", "threads", "claude"] });
    const brief = ev.at(-1);
    expect(brief?.type === "brief" && brief.brief.warnings).toContain("Slack was disconnected. Connect it again to include Slack messages.");
  });

  it("answers signed-out visitors with a plain 401 and still serves plain JSON without ?stream", async () => {
    delete session.tokens;
    expect((await GET(new Request("http://x/api/brief?stream=1"))).status).toBe(401);
    session.tokens = { access_token: "a" };
    const res = await GET(new Request("http://x/api/brief"));
    expect(res.headers.get("content-type")).toContain("application/json");
    expect((await res.json()).mode).toBe("live");
  });
});
