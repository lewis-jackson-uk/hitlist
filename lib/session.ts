import { getIronSession, type SessionOptions } from "iron-session";
import { cookies } from "next/headers";
import type { MicrosoftTokens } from "./microsoft";

export interface HitListSession {
  /** The connected Google account (Gmail and Google Calendar) */
  email?: string;
  /** OAuth CSRF state, set during login */
  oauthState?: string;
  tokens?: {
    access_token?: string | null;
    refresh_token?: string | null;
    expiry_date?: number | null;
  };
  /** OAuth CSRF state for the Slack connection */
  slackState?: string;
  slack?: {
    token: string;
    userId: string;
    teamId: string;
    teamName?: string;
    teamUrl: string;
  };
  /** OAuth CSRF state for the Microsoft connection */
  msState?: string;
  /** The connected Microsoft account (Outlook, Hotmail or Microsoft 365 mail and calendar) */
  microsoft?: {
    email: string;
    name?: string;
    tokens: MicrosoftTokens;
  };
}

export function sessionOptions(): SessionOptions {
  const password = process.env.SESSION_SECRET;
  if (!password || password.length < 32) {
    throw new Error("SESSION_SECRET must be set to at least 32 characters. See .env.example.");
  }
  return {
    password,
    cookieName: "hitlist_session",
    // Microsoft tokens are long, so with both accounts connected the encrypted session can pass
    // the 4 KB cookie limit. Chunking splits it across up to 4 cookies; existing cookies still read.
    chunk: true,
    cookieOptions: {
      secure: process.env.NODE_ENV === "production",
      httpOnly: true,
      sameSite: "lax",
      maxAge: 60 * 60 * 24 * 30,
    },
  };
}

/** Tokens (Google, Microsoft, Slack) live only in an encrypted, httpOnly cookie. HitList has no database and stores no email content. */
export async function getSession() {
  return getIronSession<HitListSession>(await cookies(), sessionOptions());
}
