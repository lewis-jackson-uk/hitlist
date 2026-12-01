import { getIronSession } from "iron-session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mailboxFor } from "@/lib/mailbox";
import { mergeMeetings } from "@/lib/brief";
import { calendarUrl, londonToUtc } from "@/lib/calendar-link";
import { handoverUrl } from "@/lib/delegation";
import { lowValueKind } from "@/lib/low-value";
import {
  MICROSOFT_SCOPES,
  MicrosoftAuthError,
  exchangeCode,
  isPersonalMicrosoftAccount,
  microsoftAccessToken,
  microsoftAuthUrl,
  microsoftConfigured,
  needsRefresh,
} from "@/lib/microsoft";
import { sessionOptions, type HitListSession } from "@/lib/session";
import type { Brief, WaitingItem } from "@/lib/types";

const ENV = {
  MICROSOFT_CLIENT_ID: "client-123",
  MICROSOFT_CLIENT_SECRET: "secret-xyz",
  MICROSOFT_REDIRECT_URI: "https://hitlist.example/api/microsoft/callback",
};

beforeEach(() => {
  Object.assign(process.env, ENV);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const tokenResponse = (body: object, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Microsoft sign-in", () => {
  it("is only offered when all three settings are present", () => {
    expect(microsoftConfigured()).toBe(true);
    delete process.env.MICROSOFT_CLIENT_SECRET;
    expect(microsoftConfigured()).toBe(false);
  });

  it("asks for read-only scopes on the common endpoint, so personal and work accounts both work", () => {
    expect(MICROSOFT_SCOPES).toEqual(["offline_access", "User.Read", "Mail.Read", "Calendars.Read"]);
    const url = new URL(microsoftAuthUrl("state-1"));
    expect(url.origin + url.pathname).toBe("https://login.microsoftonline.com/common/oauth2/v2.0/authorize");
    expect(url.searchParams.get("client_id")).toBe("client-123");
    expect(url.searchParams.get("redirect_uri")).toBe(ENV.MICROSOFT_REDIRECT_URI);
    expect(url.searchParams.get("scope")).toBe("offline_access User.Read Mail.Read Calendars.Read");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("state")).toBe("state-1");
    // Nothing that could write: no Mail.Send, Mail.ReadWrite or Calendars.ReadWrite
    expect(url.searchParams.get("scope")).not.toMatch(/Write|Send/);
  });

  it("swaps the code for tokens and works out when the access token expires", async () => {
    const fetchMock = vi.fn().mockResolvedValue(tokenResponse({ access_token: "at-1", refresh_token: "rt-1", expires_in: 3600 }));
    vi.stubGlobal("fetch", fetchMock);
    const tokens = await exchangeCode("the-code", 1_000_000);
    expect(tokens).toEqual({ access_token: "at-1", refresh_token: "rt-1", expiry_date: 1_000_000 + 3_600_000 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://login.microsoftonline.com/common/oauth2/v2.0/token");
    const form = new URLSearchParams(init.body);
    expect(Object.fromEntries(form)).toMatchObject({
      grant_type: "authorization_code",
      code: "the-code",
      client_id: "client-123",
      client_secret: "secret-xyz",
      redirect_uri: ENV.MICROSOFT_REDIRECT_URI,
    });
  });
});

describe("Microsoft token refresh", () => {
  const now = 10_000_000;

  it("uses the saved access token while it's still good", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const out = await microsoftAccessToken({ access_token: "at", refresh_token: "rt", expiry_date: now + 30 * 60_000 }, now);
    expect(out).toEqual({ accessToken: "at" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refreshes when it's missing or within two minutes of expiring, and keeps the rotated refresh token", async () => {
    expect(needsRefresh({ access_token: "at", refresh_token: "rt", expiry_date: now + 60_000 }, now)).toBe(true);
    expect(needsRefresh({ refresh_token: "rt" }, now)).toBe(true);
    const fetchMock = vi.fn().mockResolvedValue(tokenResponse({ access_token: "at-2", refresh_token: "rt-2", expires_in: 3599 }));
    vi.stubGlobal("fetch", fetchMock);
    const out = await microsoftAccessToken({ access_token: "old", refresh_token: "rt-1", expiry_date: now - 1 }, now);
    expect(out).toEqual({ accessToken: "at-2", refreshed: { access_token: "at-2", refresh_token: "rt-2", expiry_date: now + 3_599_000 } });
    expect(Object.fromEntries(new URLSearchParams(fetchMock.mock.calls[0][1].body))).toMatchObject({ grant_type: "refresh_token", refresh_token: "rt-1" });
  });

  it("keeps the old refresh token if Microsoft doesn't send a new one", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(tokenResponse({ access_token: "at-3", expires_in: 3600 })));
    const out = await microsoftAccessToken({ refresh_token: "rt-keep" }, now);
    expect(out.refreshed?.refresh_token).toBe("rt-keep");
  });

  it("reports a revoked connection as invalid_grant", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(tokenResponse({ error: "invalid_grant", error_description: "AADSTS70000: The grant was revoked.\r\nTrace ID: abc" }, 400)),
    );
    const err = await microsoftAccessToken({ refresh_token: "rt" }, now).catch((e) => e);
    expect(err).toBeInstanceOf(MicrosoftAuthError);
    expect(err.code).toBe("invalid_grant");
    expect(err.message).toBe("Microsoft sign-in failed (invalid_grant): AADSTS70000: The grant was revoked.");
  });
});

describe("storing Microsoft tokens in the encrypted cookie", () => {
  /** A cookie jar like Next's, for running iron-session outside a request. */
  function jar(initial: Record<string, string> = {}) {
    const values = new Map(Object.entries(initial));
    return {
      values,
      get: (name: string) => (values.has(name) ? { name, value: values.get(name)! } : undefined),
      getAll: () => [...values].map(([name, value]) => ({ name, value })),
      set: (name: string, value: string, opts?: { maxAge?: number }) => {
        if (opts?.maxAge === 0) values.delete(name);
        else values.set(name, value);
      },
    };
  }

  it("fits Google, Microsoft and Slack tokens together by splitting across cookies, and reads them back", async () => {
    process.env.SESSION_SECRET = "x".repeat(40);
    const cookies = jar();
    const session = await getIronSession<HitListSession>(cookies as never, sessionOptions());
    session.email = "lewis@gmail.com";
    session.tokens = { access_token: "g".repeat(250), refresh_token: "1//" + "r".repeat(100), expiry_date: 1 };
    session.slack = { token: "xoxp-" + "s".repeat(70), userId: "U1", teamId: "T1", teamUrl: "https://x.slack.com" };
    // Real Microsoft tokens: access tokens are often 1.5 to 2.5 KB, refresh tokens over 1 KB
    session.microsoft = { email: "lewis@outlook.com", tokens: { access_token: "a".repeat(2400), refresh_token: "M.C5" + "b".repeat(1400), expiry_date: 2 } };
    await session.save();
    expect(cookies.values.size).toBeGreaterThan(1); // too big for one 4 KB cookie
    for (const v of cookies.values.values()) expect(v.length).toBeLessThan(4096);

    const again = await getIronSession<HitListSession>(cookies as never, sessionOptions());
    expect(again.microsoft?.tokens.refresh_token).toBe(session.microsoft.tokens.refresh_token);
    expect(again.tokens?.access_token).toBe(session.tokens.access_token);
  });
});

describe("Outlook links: delegation and calendar", () => {
  const item: WaitingItem = {
    id: "ms:c1",
    channel: "outlook",
    from: { name: "The Copper Room", email: "reservations@copper.co.uk" },
    subject: "Your reservation is confirmed",
    snippet: "Your table for 6 on Thursday at 7:30pm is confirmed.",
    lastMessageAt: "2026-11-23T11:00:00Z",
    messageCount: 1,
    knownContact: false,
    isDirect: true,
  };

  it("opens the handover as an Outlook draft, in the right Outlook for the account", () => {
    const work = new URL(handoverUrl(item, "sam@team.co", "Can you book it?", "lewis@startup.onmicrosoft.com"));
    expect(work.origin + work.pathname).toBe("https://outlook.office.com/mail/deeplink/compose");
    expect(work.searchParams.get("to")).toBe("sam@team.co");
    expect(work.searchParams.get("subject")).toBe("Can you take this? Your reservation is confirmed");
    expect(work.searchParams.get("body")).toContain("Could you pick this up for me? Can you book it?");
    // Spaces as %20: Outlook shows "+" literally
    expect(work.search).not.toContain("+");
    const personal = new URL(handoverUrl(item, "sam@team.co", "", "lewis@hotmail.co.uk"));
    expect(personal.origin + personal.pathname).toBe("https://outlook.live.com/mail/0/deeplink/compose");
    // Gmail items still go to Gmail
    expect(handoverUrl({ ...item, channel: "gmail" }, "sam@team.co", "", "me@gmail.com")).toContain("https://mail.google.com/mail/?");
  });

  it("adds an Outlook booking to the Outlook calendar, at the right instant", () => {
    const url = new URL(calendarUrl(item, "lewis@outlook.com"));
    expect(url.origin + url.pathname).toBe("https://outlook.live.com/calendar/0/deeplink/compose");
    expect(url.searchParams.get("subject")).toBe("Table for 6 at The Copper Room");
    // Thursday 26 November, 7:30pm in London (GMT) is 19:30 UTC
    expect(url.searchParams.get("startdt")).toBe("2026-11-26T19:30:00.000Z");
    expect(url.searchParams.get("enddt")).toBe("2026-11-26T21:30:00.000Z");
    // A summer date shifts by an hour (BST)
    expect(londonToUtc({ y: 2027, m: 7, d: 1 }, 19, 30)).toBe("2027-07-01T18:30:00.000Z");
  });

  it("picks the account and mail app for each item", () => {
    const brief = { mode: "live", accounts: { google: "me@gmail.com", microsoft: "me@outlook.com" } } as Brief;
    expect(mailboxFor(brief, item)).toEqual({ account: "me@outlook.com", mailer: "outlook" });
    expect(mailboxFor(brief, { ...item, channel: "gmail" })).toEqual({ account: "me@gmail.com", mailer: "gmail" });
    expect(mailboxFor(brief, { ...item, channel: "slack" })).toEqual({ account: "me@gmail.com", mailer: "gmail" });
    // Outlook only: Slack handovers go through Outlook too
    const outlookOnly = { mode: "live", account: "me@outlook.com", accounts: { microsoft: "me@outlook.com" } } as Brief;
    expect(mailboxFor(outlookOnly, { ...item, channel: "slack" })).toEqual({ account: "me@outlook.com", mailer: "outlook" });
    // The demo never points at a real account
    expect(mailboxFor({ ...brief, mode: "demo" }, item)).toEqual({ mailer: "outlook" });
  });

  it("recognises personal Microsoft addresses", () => {
    expect(isPersonalMicrosoftAccount("a@outlook.com")).toBe(true);
    expect(isPersonalMicrosoftAccount("a@hotmail.co.uk")).toBe(true);
    expect(isPersonalMicrosoftAccount("a@live.com")).toBe(true);
    expect(isPersonalMicrosoftAccount("a@contoso.com")).toBe(false);
  });
});

describe("both accounts at once", () => {
  it("treats mail from either of your addresses as a note to self", () => {
    const own = ["me@gmail.com", "me@outlook.com"];
    const from = (email: string) => ({ from: { name: email, email }, subject: "Ideas", snippet: "For later" });
    expect(lowValueKind(from("me@outlook.com"), own)).toBe("self");
    expect(lowValueKind(from("me@gmail.com"), own)).toBe("self");
    expect(lowValueKind(from("zoe@board.co"), own)).toBeUndefined();
  });

  it("shows a meeting in both calendars once", () => {
    const m = (id: string, title: string, start: string) => ({ id, title, start, attendees: [], hasAgenda: false });
    const merged = mergeMeetings([
      m("g1", "Board sync", "2026-11-24T10:00:00.000Z"),
      m("ms:e1", "Board Sync ", "2026-11-24T10:00:00Z"),
      m("ms:e2", "Board sync", "2026-11-25T10:00:00.000Z"),
    ]);
    expect(merged.map((x) => x.id)).toEqual(["g1", "ms:e2"]);
  });
});
