"use client";

import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { BriefView } from "@/components/BriefView";
import { Footer } from "@/components/Footer";
import { LoadingBars } from "@/components/LoadingBars";
import { splitLines, type ProgressEvent, type Stage, type StageTimes } from "@/lib/progress";
import type { Brief } from "@/lib/types";

/** Which sign-ins this deployment has set up, as reported by the server on a 401. */
type Providers = { google: boolean; microsoft: boolean };

type State =
  | { kind: "loading"; stages: Stage[]; times: StageTimes }
  | { kind: "ready"; brief: Brief }
  | { kind: "signed_out"; providers?: Providers }
  | { kind: "error"; message: string };

const SLACK_MESSAGES: Record<string, string> = {
  not_configured: "Slack isn't set up on this deployment yet. Add the Slack settings described in the README.",
  cancelled: "Slack wasn't connected. You can connect it any time.",
  failed: "Slack didn't connect. Try again, and check the redirect URL in your Slack app matches this site.",
};

/** Say plainly whether Claude ran, and if not, why. */
function claudeStatus(brief: Brief): string {
  if (brief.usedClaude) return "Urgency and replies by Claude.";
  if (!brief.claude?.configured) return "Rule-based urgency: no Claude key found. Add ANTHROPIC_API_KEY in Vercel and redeploy.";
  if (brief.claude.error) return `Rule-based urgency: Claude is set up but the request failed, because ${brief.claude.error}.`;
  return "Claude is ready; nothing needed its judgement this time.";
}

/** "you@gmail.com, you@outlook.com and Slack" */
function connectedLabel(brief: Brief): string {
  const parts = [brief.accounts?.google, brief.accounts?.microsoft].filter(Boolean) as string[];
  if (parts.length === 0 && brief.account) parts.push(brief.account);
  if (brief.sources?.slack) parts.push("Slack");
  return parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

function LivePage() {
  const [state, setState] = useState<State>({ kind: "loading", stages: [], times: {} });
  const params = useSearchParams();
  const slackNote = SLACK_MESSAGES[params.get("slack") ?? ""];
  // /live?demo=loading previews the loading screen with the sample inbox, no sign-in needed.
  const preview = params.get("demo") === "loading";

  async function load() {
    setState({ kind: "loading", stages: [], times: {} });
    try {
      const res = await fetch(preview ? "/api/demo/loading" : "/api/brief?stream=1", { cache: "no-store" });
      if (res.status === 401) {
        const body = await res.json().catch(() => null);
        return setState({ kind: "signed_out", providers: body?.providers });
      }
      if (res.ok && res.body && res.headers.get("content-type")?.includes("ndjson")) return await readStream(res.body);
      const body = await res.json().catch(() => null);
      if (!body) {
        return setState({
          kind: "error",
          message: `The server hit an error (${res.status}). If you've just deployed, check the environment variables in the README are all set, especially SESSION_SECRET.`,
        });
      }
      if (!res.ok) return setState({ kind: "error", message: body.message ?? "Couldn't load your inbox." });
      setState({ kind: "ready", brief: body });
    } catch {
      setState({ kind: "error", message: "Couldn't reach the server. Check your connection and refresh." });
    }
  }

  /** Follow the server's progress events until the brief arrives. */
  async function readStream(stream: ReadableStream<Uint8Array>) {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const apply = (e: ProgressEvent) => {
      if (e.type === "brief") return setState({ kind: "ready", brief: e.brief });
      if (e.type === "error") {
        return setState(e.status === 401 ? { kind: "signed_out" } : { kind: "error", message: e.message || "Couldn't load your inbox." });
      }
      setState((s) => {
        if (s.kind !== "loading") return s;
        if (e.type === "stages") return { ...s, stages: e.stages };
        const at = performance.now();
        const prev = s.times[e.stage] ?? {};
        const next = e.type === "start" ? { ...prev, startedAt: prev.startedAt ?? at } : { startedAt: prev.startedAt ?? at, doneAt: at };
        return { ...s, times: { ...s.times, [e.stage]: next } };
      });
    };
    let finished = false;
    for (;;) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const { events, rest } = splitLines(done ? `${buffer}\n` : buffer);
      buffer = rest;
      for (const e of events) {
        if (e.type === "brief" || e.type === "error") finished = true;
        apply(e);
      }
      if (done) break;
    }
    if (!finished) setState({ kind: "error", message: "The connection dropped before your list was ready. Refresh to try again." });
  }

  useEffect(() => { load(); }, []);

  return (
    <main className="page">
      <header className="mast">
        <h1 className="wordmark">HitList</h1>
        <div className="modes">
          {state.kind === "ready" && preview && (
            <>
              <button className="btn" onClick={load}>Replay loading</button>
              <span className="note">Loading screen preview with the sample inbox. Nothing is connected.</span>
            </>
          )}
          {state.kind === "ready" && !preview && (
            <>
              <button className="btn" onClick={load}>Refresh</button>
              {state.brief.sources?.gmailAvailable && !state.brief.sources.gmail && (
                <Link className="btn ghost" href="/api/auth/login" prefetch={false}>Connect Gmail</Link>
              )}
              {state.brief.sources?.outlookAvailable && !state.brief.sources.outlook && (
                <Link className="btn ghost" href="/api/microsoft/login" prefetch={false}>Connect Outlook</Link>
              )}
              {state.brief.sources?.outlook && state.brief.sources.gmail && (
                <form action="/api/microsoft/disconnect" method="post">
                  <button className="btn ghost" type="submit">Disconnect Outlook</button>
                </form>
              )}
              {state.brief.sources?.slackAvailable && !state.brief.sources.slack && (
                <Link className="btn ghost" href="/api/slack/login" prefetch={false}>Connect Slack</Link>
              )}
              {state.brief.sources?.slack && (
                <form action="/api/slack/disconnect" method="post">
                  <button className="btn ghost" type="submit">Disconnect Slack</button>
                </form>
              )}
              <form action="/api/auth/logout" method="post">
                <button className="btn ghost" type="submit">Disconnect all</button>
              </form>
              <span className="note">
                {connectedLabel(state.brief)}. {claudeStatus(state.brief)}
              </span>
            </>
          )}
          <Link className="note" href="/">See the sample inbox</Link>
        </div>
      </header>

      {slackNote && <p className="banner">{slackNote}</p>}
      {state.kind === "loading" && <LoadingBars stages={state.stages} times={state.times} />}
      {state.kind === "signed_out" && (
        <div className="banner connect">
          <p>Connect your email to rank your own inbox. You can connect Gmail, Outlook, or both.</p>
          <div className="modes">
            {(state.providers?.google ?? true) && (
              <Link className="btn" href="/api/auth/login" prefetch={false}>Connect Gmail</Link>
            )}
            {state.providers?.microsoft && (
              <Link className="btn" href="/api/microsoft/login" prefetch={false}>Connect Outlook</Link>
            )}
          </div>
        </div>
      )}
      {state.kind === "error" && <p className="banner error">{state.message}</p>}
      {state.kind === "ready" && <BriefView brief={state.brief} />}
      <Footer />
    </main>
  );
}

// useSearchParams needs a Suspense boundary in the App Router.
export default function Live() {
  return (
    <Suspense>
      <LivePage />
    </Suspense>
  );
}
