import { NextResponse } from "next/server";
import { buildBrief, keyContactsFromEnv } from "@/lib/brief";
import { claudeConfigured } from "@/lib/claude";
import { oauthClient } from "@/lib/google";
import type { ProgressEvent, Stage } from "@/lib/progress";
import { getSession } from "@/lib/session";
import { fetchMeetings } from "@/lib/sources/calendar";
import { fetchWaitingEmails } from "@/lib/sources/gmail";
import { fetchAwaitingReplies } from "@/lib/sources/gmail-sent";
import { fetchThreadContext } from "@/lib/sources/gmail-thread";
import { SlackError, fetchWaitingSlack, slackClient, slackConfigured } from "@/lib/sources/slack";
import type { Brief, WaitingItem } from "@/lib/types";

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
 * The live brief. With `?stream=1` it streams progress as newline-delimited JSON (see lib/progress.ts),
 * ending with the brief itself, so the page can show real loading stages. Without it, plain JSON.
 */
export async function GET(req: Request) {
  const stream = new URL(req.url).searchParams.get("stream") === "1";
  const session = await getSession();
  if (!session.tokens || !session.email) {
    return NextResponse.json({ error: "not_signed_in" }, { status: 401 });
  }
  const email = session.email;

  const auth = oauthClient();
  auth.setCredentials(session.tokens);
  // Google refreshes expired access tokens automatically; persist the new one.
  let refreshed = false;
  auth.on("tokens", (t) => {
    session.tokens = { ...session.tokens, ...t, refresh_token: t.refresh_token ?? session.tokens?.refresh_token };
    refreshed = true;
  });

  const warnings: string[] = [];
  let sessionChanged = false;
  const slackGone = () => {
    session.slack = undefined;
    sessionChanged = true;
    warnings.push("Slack was disconnected. Connect it again to include Slack messages.");
  };

  // A streamed response sends its headers (and so the session cookie) straight away. So refresh
  // the Google token and check Slack is still connected first, while the cookie can still change.
  if (stream) {
    try {
      await auth.getAccessToken();
    } catch (err) {
      const f = failure(err);
      return NextResponse.json({ error: f.error, message: f.message }, { status: f.status });
    }
    if (session.slack) {
      await slackClient(session.slack.token)("auth.test").catch((err) => {
        if (err instanceof SlackError && SLACK_GONE.includes(err.code)) slackGone();
      });
    }
    if (refreshed || sessionChanged) await session.save();
    refreshed = sessionChanged = false;
  }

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
    const stages: Stage[] = ["gmail", "sent", "calendar"];
    if (session.slack) stages.push("slack");
    if (claudeConfigured()) stages.push("threads", "claude");
    report({ type: "stages", stages });

    const track = <T>(stage: Stage, work: () => Promise<T>): Promise<T> => {
      report({ type: "start", stage });
      return work().finally(() => report({ type: "done", stage }));
    };

    const [emails, slack, sent, meetings] = await Promise.all([
      track("gmail", () => fetchWaitingEmails(auth, email)),
      session.slack ? track("slack", slackItems) : Promise.resolve([]),
      track("sent", () =>
        fetchAwaitingReplies(auth, email).catch((err) => {
          console.error("Sent mail failed:", err);
          warnings.push("Couldn't check your sent mail this time, so Waiting on them is empty. Try refreshing.");
          return [];
        }),
      ),
      track("calendar", () => fetchMeetings(auth, email)),
    ]);
    const brief = await buildBrief({
      items: [...emails, ...slack],
      sent,
      meetings,
      keyContacts: keyContactsFromEnv(),
      mode: "live",
      account: email,
      onStage: (stage, phase) => report({ type: phase, stage }),
      loadThreads: (items) => fetchThreadContext(auth, email, items),
    });
    brief.sources = { gmail: true, slack: Boolean(session.slack), slackAvailable: slackConfigured() };
    brief.warnings = warnings;
    return brief;
  }

  if (!stream) {
    try {
      const brief = await run(() => undefined);
      if (refreshed || sessionChanged) await session.save();
      return NextResponse.json(brief);
    } catch (err) {
      const f = failure(err);
      return NextResponse.json({ error: f.error, message: f.message }, { status: f.status });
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
