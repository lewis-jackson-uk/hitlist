import { NextResponse } from "next/server";
import { buildBrief, keyContactsFromEnv } from "@/lib/brief";
import { claudeConfigured } from "@/lib/claude";
import { googleConfigured, oauthClient, type GoogleAuth } from "@/lib/google";
import { MicrosoftAuthError, microsoftAccessToken, microsoftConfigured } from "@/lib/microsoft";
import type { ProgressEvent, Stage } from "@/lib/progress";
import { getSession } from "@/lib/session";
import { fetchMeetings } from "@/lib/sources/calendar";
import { fetchWaitingEmails } from "@/lib/sources/gmail";
import { fetchAwaitingReplies } from "@/lib/sources/gmail-sent";
import { fetchThreadContext } from "@/lib/sources/gmail-thread";
import { graphClient, type GraphCall } from "@/lib/sources/graph";
import { fetchOutlookAwaiting, fetchOutlookMeetings, fetchOutlookThreadContext, fetchOutlookWaiting } from "@/lib/sources/outlook";
import { SlackError, fetchWaitingSlack, slackClient, slackConfigured } from "@/lib/sources/slack";
import type { Brief, Meeting, ThreadMessage, WaitingItem } from "@/lib/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const SLACK_GONE = ["invalid_auth", "token_revoked", "account_inactive"];

function failure(err: unknown): { status: number; error: string; message: string } {
  const message = err instanceof Error ? err.message : String(err);
  console.error("Brief failed:", message);
  const status = /invalid_grant|unauthori[sz]ed|401/i.test(message) ? 401 : 500;
  return { status, error: status === 401 ? "not_signed_in" : "fetch_failed", message };
}

/**
 * The live brief, from Gmail, Outlook (Microsoft), or both, plus Slack if connected. With `?stream=1`
 * it streams progress as newline-delimited JSON (see lib/progress.ts), ending with the brief itself,
 * so the page can show real loading stages. Without it, plain JSON.
 */
export async function GET(req: Request) {
  const stream = new URL(req.url).searchParams.get("stream") === "1";
  const session = await getSession();
  const providers = { google: googleConfigured(), microsoft: microsoftConfigured() };
  const googleConnected = () => Boolean(session.tokens && session.email);
  const microsoftConnected = () => Boolean(session.microsoft?.tokens?.refresh_token && session.microsoft.email);
  if (!googleConnected() && !microsoftConnected()) {
    return NextResponse.json({ error: "not_signed_in", providers }, { status: 401 });
  }

  const warnings: string[] = [];
  let sessionChanged = false;
  const slackGone = () => {
    session.slack = undefined;
    sessionChanged = true;
    warnings.push("Slack was disconnected. Connect it again to include Slack messages.");
  };

  // Google refreshes expired access tokens automatically; persist the new one.
  let auth: GoogleAuth | undefined;
  let refreshed = false;
  if (googleConnected()) {
    auth = oauthClient();
    auth.setCredentials(session.tokens!);
    auth.on("tokens", (t) => {
      session.tokens = { ...session.tokens, ...t, refresh_token: t.refresh_token ?? session.tokens?.refresh_token };
      refreshed = true;
    });
  }

  // A streamed response sends its headers (and so the session cookie) straight away. So refresh
  // the Google token and check Slack is still connected first, while the cookie can still change.
  if (stream && auth) {
    try {
      await auth.getAccessToken();
    } catch (err) {
      const f = failure(err);
      if (!microsoftConnected()) return NextResponse.json({ error: f.error, message: f.message, providers }, { status: f.status });
      // With Outlook connected too, carry on without Gmail rather than failing the whole list.
      if (f.status === 401) {
        session.tokens = undefined;
        session.email = undefined;
        sessionChanged = true;
        warnings.push("Gmail was disconnected. Connect it again to include Gmail.");
      } else {
        warnings.push("Couldn't reach Gmail this time, so this list is Outlook only. Try refreshing.");
      }
      auth = undefined;
    }
  }

  // Microsoft rotates its refresh token every time it's used, so refresh before any work in both
  // modes, and save the new tokens before the response starts.
  let graph: GraphCall | undefined;
  if (microsoftConnected()) {
    try {
      const { accessToken, refreshed: tokens } = await microsoftAccessToken(session.microsoft!.tokens);
      if (tokens) {
        session.microsoft = { ...session.microsoft!, tokens };
        sessionChanged = true;
      }
      graph = graphClient(accessToken);
    } catch (err) {
      const revoked = err instanceof MicrosoftAuthError && ["invalid_grant", "interaction_required"].includes(err.code);
      console.error("Microsoft token refresh failed:", err instanceof Error ? err.message : err);
      if (revoked) {
        session.microsoft = undefined;
        sessionChanged = true;
        warnings.push("Outlook was disconnected. Connect it again to include Outlook.");
      } else {
        warnings.push("Couldn't reach Outlook this time, so this list leaves it out. Try refreshing.");
      }
      if (!auth) {
        if (sessionChanged) await session.save();
        return revoked
          ? NextResponse.json({ error: "not_signed_in", providers }, { status: 401 })
          : NextResponse.json({ error: "fetch_failed", message: "Couldn't reach Outlook. Try refreshing.", providers }, { status: 500 });
      }
    }
  }

  if (stream && session.slack) {
    await slackClient(session.slack.token)("auth.test").catch((err) => {
      if (err instanceof SlackError && SLACK_GONE.includes(err.code)) slackGone();
    });
  }
  if (refreshed || sessionChanged) await session.save();
  refreshed = sessionChanged = false;

  const googleEmail = auth ? session.email! : undefined;
  const microsoftEmail = graph ? session.microsoft!.email : undefined;
  const selfAddresses = [session.email, session.microsoft?.email].filter((e): e is string => Boolean(e));

  // Slack is an add-on: if it fails, you still get your email and calendar.
  async function slackItems(): Promise<WaitingItem[]> {
    if (!session.slack) return [];
    try {
      return await fetchWaitingSlack(slackClient(session.slack.token), session.slack);
    } catch (err) {
      if (err instanceof SlackError && SLACK_GONE.includes(err.code)) {
        slackGone();
      } else {
        console.error("Slack failed:", err);
        warnings.push("Couldn't read Slack this time, so this list is email only. Try refreshing.");
      }
      return [];
    }
  }

  async function run(report: (e: ProgressEvent) => void): Promise<Brief> {
    const stages: Stage[] = [];
    if (auth) stages.push("gmail", "sent", "calendar");
    if (graph) stages.push("outlook", "outlookSent", "outlookCalendar");
    if (session.slack) stages.push("slack");
    if (claudeConfigured()) stages.push("threads", "claude");
    report({ type: "stages", stages });

    const track = <T>(stage: Stage, work: () => Promise<T>): Promise<T> => {
      report({ type: "start", stage });
      return work().finally(() => report({ type: "done", stage }));
    };
    // With both accounts connected, one failing shouldn't sink the other: its part is left out with a warning.
    const both = Boolean(auth && graph);
    const soft =
      <T>(source: "Gmail" | "Outlook", fallback: T, work: () => Promise<T>) =>
      (): Promise<T> =>
        both
          ? work().catch((err) => {
              console.error(`${source} failed:`, err instanceof Error ? err.message : err);
              warnings.push(`Couldn't read ${source} this time, so this list leaves it out. Try refreshing.`);
              return fallback;
            })
          : work();
    const none = Promise.resolve([] as WaitingItem[]);
    const noMeetings = Promise.resolve([] as Meeting[]);

    const [gInbox, gSent, gMeetings, mInbox, mSent, mMeetings, slack] = await Promise.all([
      auth ? track("gmail", soft("Gmail", [], () => fetchWaitingEmails(auth!, googleEmail!))) : none,
      auth
        ? track("sent", () =>
            fetchAwaitingReplies(auth!, googleEmail!).catch((err) => {
              console.error("Sent mail failed:", err);
              warnings.push("Couldn't check your sent mail this time, so Waiting on them is empty. Try refreshing.");
              return [];
            }),
          )
        : none,
      auth ? track("calendar", soft("Gmail", [] as Meeting[], () => fetchMeetings(auth!, googleEmail!))) : noMeetings,
      graph ? track("outlook", soft("Outlook", [], () => fetchOutlookWaiting(graph!, selfAddresses))) : none,
      graph
        ? track("outlookSent", () =>
            fetchOutlookAwaiting(graph!, selfAddresses).catch((err) => {
              console.error("Outlook sent mail failed:", err);
              warnings.push("Couldn't check your Outlook sent mail this time, so Waiting on them leaves it out. Try refreshing.");
              return [];
            }),
          )
        : none,
      graph ? track("outlookCalendar", soft("Outlook", [] as Meeting[], () => fetchOutlookMeetings(graph!, selfAddresses))) : noMeetings,
      session.slack ? track("slack", slackItems) : none,
    ]);

    const brief = await buildBrief({
      items: [...gInbox, ...mInbox, ...slack],
      sent: [...gSent, ...mSent],
      meetings: [...gMeetings, ...mMeetings],
      keyContacts: keyContactsFromEnv(),
      mode: "live",
      account: session.email ?? session.microsoft?.email,
      selfAddresses,
      onStage: (stage, phase) => report({ type: phase, stage }),
      loadThreads: async (items) => {
        const [g, m] = await Promise.all([
          auth ? fetchThreadContext(auth, googleEmail!, items) : new Map<string, ThreadMessage[]>(),
          graph ? fetchOutlookThreadContext(graph, selfAddresses, items) : new Map<string, ThreadMessage[]>(),
        ]);
        return new Map([...g, ...m]);
      },
    });
    brief.accounts = { google: googleEmail, microsoft: microsoftEmail };
    brief.sources = {
      gmail: googleConnected(),
      outlook: microsoftConnected(),
      slack: Boolean(session.slack),
      gmailAvailable: providers.google,
      outlookAvailable: providers.microsoft,
      slackAvailable: slackConfigured(),
    };
    brief.warnings = [...new Set(warnings)];
    return brief;
  }

  if (!stream) {
    try {
      const brief = await run(() => undefined);
      if (refreshed || sessionChanged) await session.save();
      return NextResponse.json(brief);
    } catch (err) {
      const f = failure(err);
      return NextResponse.json({ error: f.error, message: f.message, providers }, { status: f.status });
    }
  }

  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (e: ProgressEvent) => controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
      try {
        send({ type: "brief", brief: await run(send) });
      } catch (err) {
        send({ type: "error", ...failure(err) });
      }
      controller.close();
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
