/**
 * Microsoft accounts (Outlook.com, Hotmail, Microsoft 365) through Microsoft's identity platform
 * and Microsoft Graph. Read-only: HitList asks for Mail.Read, Calendars.Read and User.Read, plus
 * offline_access so it can refresh the access token without asking you to sign in again.
 */
export const MICROSOFT_SCOPES = ["offline_access", "User.Read", "Mail.Read", "Calendars.Read"];

/** "common" accepts both personal Microsoft accounts and work or school accounts. */
const AUTHORITY = "https://login.microsoftonline.com/common/oauth2/v2.0";
/** Refresh a little before expiry, so a token doesn't run out partway through a refresh. */
const REFRESH_MARGIN_MS = 2 * 60_000;

export interface MicrosoftTokens {
  /** Left out when it wouldn't fit in the cookie; a fresh one is fetched with the refresh token. */
  access_token?: string;
  refresh_token: string;
  /** When the access token expires, in ms since epoch */
  expiry_date?: number;
}

/** A failed token request. `code` is Microsoft's error code, e.g. "invalid_grant" when access was revoked. */
export class MicrosoftAuthError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export function microsoftConfigured(): boolean {
  return Boolean(process.env.MICROSOFT_CLIENT_ID && process.env.MICROSOFT_CLIENT_SECRET && process.env.MICROSOFT_REDIRECT_URI);
}

function config() {
  if (!microsoftConfigured()) {
    throw new Error("Microsoft sign-in is not configured. Set MICROSOFT_CLIENT_ID, MICROSOFT_CLIENT_SECRET and MICROSOFT_REDIRECT_URI.");
  }
  return {
    clientId: process.env.MICROSOFT_CLIENT_ID!,
    clientSecret: process.env.MICROSOFT_CLIENT_SECRET!,
    redirectUri: process.env.MICROSOFT_REDIRECT_URI!,
  };
}

export function microsoftAuthUrl(state: string): string {
  const { clientId, redirectUri } = config();
  const url = new URL(`${AUTHORITY}/authorize`);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_mode", "query");
  url.searchParams.set("scope", MICROSOFT_SCOPES.join(" "));
  url.searchParams.set("state", state);
  url.searchParams.set("prompt", "select_account");
  return url.toString();
}

async function tokenRequest(params: Record<string, string>, now: number): Promise<MicrosoftTokens> {
  const { clientId, clientSecret } = config();
  const res = await fetch(`${AUTHORITY}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, scope: MICROSOFT_SCOPES.join(" "), ...params }),
    cache: "no-store",
  });
  const body = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !body.access_token) {
    const code = body.error ?? `http_${res.status}`;
    // Microsoft's descriptions include trace ids and timestamps; the first line is the useful part.
    throw new MicrosoftAuthError(code, `Microsoft sign-in failed (${code}): ${(body.error_description ?? "").split(/\r?\n/)[0]}`);
  }
  return {
    access_token: body.access_token,
    // Microsoft usually sends a new refresh token each time; keep the old one if it doesn't.
    refresh_token: body.refresh_token ?? params.refresh_token ?? "",
    expiry_date: now + (body.expires_in ?? 3600) * 1000,
  };
}

/** Swap the code from the sign-in redirect for tokens. */
export function exchangeCode(code: string, now = Date.now()): Promise<MicrosoftTokens> {
  return tokenRequest({ grant_type: "authorization_code", code, redirect_uri: config().redirectUri }, now);
}

export function needsRefresh(tokens: MicrosoftTokens, now = Date.now()): boolean {
  return !tokens.access_token || !tokens.expiry_date || tokens.expiry_date - now < REFRESH_MARGIN_MS;
}

/**
 * A usable access token. Refreshes it when it's missing or about to expire, and returns the new
 * tokens so the caller can save them (Microsoft rotates the refresh token on every use).
 */
export async function microsoftAccessToken(
  tokens: MicrosoftTokens,
  now = Date.now(),
): Promise<{ accessToken: string; refreshed?: MicrosoftTokens }> {
  if (!needsRefresh(tokens, now)) return { accessToken: tokens.access_token! };
  if (!tokens.refresh_token) throw new MicrosoftAuthError("invalid_grant", "No Microsoft refresh token saved");
  const refreshed = await tokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refresh_token }, now);
  return { accessToken: refreshed.access_token!, refreshed };
}

/** Personal accounts use outlook.live.com; work and school accounts use outlook.office.com. */
export function isPersonalMicrosoftAccount(email: string | undefined): boolean {
  return /@(outlook|hotmail|live|msn|passport)\.[a-z.]+$/i.test(email ?? "");
}

/** Base URL for Outlook on the web for this account, for compose and calendar links. */
export function outlookWebBase(email: string | undefined): string {
  return isPersonalMicrosoftAccount(email) ? "https://outlook.live.com" : "https://outlook.office.com";
}

/** Query string with %20 for spaces: Outlook on the web shows "+" literally. */
export function outlookQuery(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("&");
}

/** Outlook on the web's "new email" page with fields filled in. Personal accounts live under /mail/0/. */
export function outlookComposeUrl(account: string | undefined, fields: { to: string; subject: string; body: string }): string {
  const path = isPersonalMicrosoftAccount(account) ? "/mail/0/deeplink/compose" : "/mail/deeplink/compose";
  return `${outlookWebBase(account)}${path}?${outlookQuery(fields)}`;
}
