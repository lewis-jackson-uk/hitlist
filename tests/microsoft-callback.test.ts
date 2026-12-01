import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const session: Record<string, any> & { save: ReturnType<typeof vi.fn> } = { save: vi.fn() };
vi.mock("@/lib/session", () => ({ getSession: async () => session }));
const { GET: login } = await import("@/app/api/microsoft/login/route");
const { GET: callback } = await import("@/app/api/microsoft/callback/route");
const { POST: disconnect } = await import("@/app/api/microsoft/disconnect/route");

beforeEach(() => {
  Object.assign(process.env, {
    MICROSOFT_CLIENT_ID: "client-123",
    MICROSOFT_CLIENT_SECRET: "secret",
    MICROSOFT_REDIRECT_URI: "http://localhost:3000/api/microsoft/callback",
  });
  for (const k of Object.keys(session)) if (k !== "save") delete session[k];
  session.save.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

/** Fake Microsoft: the token endpoint and Graph /me. */
function fakeMicrosoft(me: object) {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.startsWith("https://login.microsoftonline.com/")) {
      return new Response(JSON.stringify({ access_token: "at", refresh_token: "rt", expires_in: 3600 }));
    }
    if (url.startsWith("https://graph.microsoft.com/v1.0/me")) return new Response(JSON.stringify(me));
    throw new Error(url);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("Microsoft sign-in routes", () => {
  it("starts sign-in with a fresh state, or explains when it isn't set up", async () => {
    const res = await login(new Request("http://localhost:3000/api/microsoft/login"));
    const to = new URL(res.headers.get("location")!);
    expect(to.host).toBe("login.microsoftonline.com");
    expect(to.searchParams.get("state")).toBe(session.msState);
    expect(session.msState).toMatch(/^[0-9a-f]{32}$/);

    delete process.env.MICROSOFT_CLIENT_ID;
    const off = await login(new Request("http://localhost:3000/api/microsoft/login"));
    expect(off.headers.get("location")).toBe("http://localhost:3000/?error=outlook_not_configured");
  });

  it("saves the account and tokens, keeping Gmail connected alongside", async () => {
    session.email = "lewis@gmail.com";
    session.tokens = { access_token: "g" };
    session.msState = "abc";
    const fetchMock = fakeMicrosoft({ displayName: "Lewis", mail: null, userPrincipalName: "Lewis@Outlook.com" });
    const res = await callback(new Request("http://localhost:3000/api/microsoft/callback?code=c0de&state=abc"));
    expect(res.headers.get("location")).toBe("http://localhost:3000/live");
    expect(session.microsoft).toMatchObject({ email: "lewis@outlook.com", name: "Lewis", tokens: { access_token: "at", refresh_token: "rt" } });
    expect(session.email).toBe("lewis@gmail.com");
    expect(session.msState).toBeUndefined();
    expect(fetchMock.mock.calls[1][0]).toBe("https://graph.microsoft.com/v1.0/me?$select=displayName%2Cmail%2CuserPrincipalName");
  });

  it("rejects a mismatched state or a cancelled sign-in without calling Microsoft", async () => {
    session.msState = "abc";
    const fetchMock = fakeMicrosoft({});
    const res = await callback(new Request("http://localhost:3000/api/microsoft/callback?code=c0de&state=evil"));
    expect(res.headers.get("location")).toBe("http://localhost:3000/?error=outlook_failed");
    const cancelled = await callback(new Request("http://localhost:3000/api/microsoft/callback?error=access_denied&state=abc"));
    expect(cancelled.headers.get("location")).toBe("http://localhost:3000/?error=outlook_failed");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(session.microsoft).toBeUndefined();
  });

  it("disconnecting Outlook leaves Gmail and Slack alone", async () => {
    session.email = "lewis@gmail.com";
    session.slack = { token: "x" };
    session.microsoft = { email: "lewis@outlook.com", tokens: { refresh_token: "rt" } };
    const res = await disconnect(new Request("http://localhost:3000/api/microsoft/disconnect", { method: "POST" }));
    expect(res.status).toBe(303);
    expect(session.microsoft).toBeUndefined();
    expect(session.email).toBe("lewis@gmail.com");
    expect(session.slack).toEqual({ token: "x" });
  });
});
