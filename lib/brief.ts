import { claudeConfigured, triageFollowUpsWithClaude, triageWithClaude } from "./claude";
import { rankFollowUps } from "./followups";
import { withoutLoginCodes } from "./login-codes";
import { labelLowValue } from "./low-value";
import { prepFlags, rank } from "./scoring";
import type { Stage } from "./progress";
import type { Brief, Meeting, RankedItem, ThreadMessage, WaitingItem } from "./types";

/** How many of the top-ranked items get a Claude read and a draft. Keeps cost to pennies per run. */
const CLAUDE_TOP_N = 15;

export function keyContactsFromEnv(): string[] {
  return (process.env.KEY_CONTACTS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

/**
 * The pipeline: rank with rules, ask Claude to read the top of the list, then
 * re-rank with Claude's urgency. Two passes so Claude only reads what is likely to matter.
 */
export async function buildBrief(opts: {
  items: WaitingItem[];
  /** Sent emails with no reply yet (the "Waiting on them" list) */
  sent?: WaitingItem[];
  meetings: Meeting[];
  keyContacts: string[];
  mode: Brief["mode"];
  account?: string;
  /** All your own addresses (Gmail and Outlook), if more than `account` */
  selfAddresses?: string[];
  now?: Date;
  useClaude?: boolean;
  /** Told when the thread-reading and Claude stages start and finish, for the loading screen */
  onStage?: (stage: Extract<Stage, "threads" | "claude">, phase: "start" | "done") => void;
  /**
   * Reads the last few messages of each thread Claude is about to see (keyed by item id).
   * Only called when Claude will run. The thread text goes to Claude and is never returned in the brief.
   */
  loadThreads?: (items: WaitingItem[]) => Promise<Map<string, ThreadMessage[]>>;
}): Promise<Brief> {
  const now = opts.now ?? new Date();
  // Login and verification codes never need a reply: drop them before anything is scored.
  // Notes to self, bookings and sign-in links stay, but get a label and a one-tap Clear.
  const own = [...new Set([...(opts.selfAddresses ?? []), ...(opts.account ? [opts.account] : [])])];
  opts = {
    ...opts,
    items: labelLowValue(withoutLoginCodes(opts.items), own),
    sent: labelLowValue(withoutLoginCodes(opts.sent ?? []), own),
    // With Google and Microsoft calendars both connected, the same invite can appear in each.
    meetings: mergeMeetings(opts.meetings),
  };
  const first = rank(opts.items, opts.meetings, opts.keyContacts, now);

  let items = opts.items;
  let usedClaude = false;
  let claudeError: string | undefined;
  const onError = (reason: string) => (claudeError ??= reason);
  const claudeStage = opts.useClaude !== false && claudeConfigured();
  const topMain = first.slice(0, CLAUDE_TOP_N);
  const topSent = opts.useClaude !== false ? followUpCandidates(opts.sent ?? [], opts.meetings, opts.keyContacts, now) : [];

  // Give Claude the recent back-and-forth, not just the latest message, for exactly the threads it will read.
  let threads = new Map<string, ThreadMessage[]>();
  if (claudeStage) {
    opts.onStage?.("threads", "start");
    const wanted = [...topMain, ...topSent].map((r) => r.item);
    if (opts.loadThreads && wanted.length > 0) {
      threads = await opts.loadThreads(wanted).catch((err) => {
        console.error("Thread context failed, using latest messages only:", err instanceof Error ? err.message : err);
        return new Map<string, ThreadMessage[]>();
      });
    }
    opts.onStage?.("threads", "done");
  }
  const withThread = (r: RankedItem): RankedItem => {
    const thread = threads.get(r.item.id);
    return thread ? { ...r, item: { ...r.item, thread } } : r;
  };

  if (claudeStage) opts.onStage?.("claude", "start");
  // The main list and Waiting on them are independent Claude calls, so run them side by side.
  const [triage, followUps] = await Promise.all([
    opts.useClaude !== false ? triageWithClaude(topMain.map(withThread), now, onError) : Promise.resolve(new Map() as Awaited<ReturnType<typeof triageWithClaude>>),
    buildFollowUps(opts.sent ?? [], topSent.map(withThread), opts.meetings, opts.keyContacts, now, opts.useClaude !== false, onError),
  ]);
  if (triage.size > 0) {
    usedClaude = true;
    items = opts.items.map((i) => {
      const t = triage.get(i.id);
      return t ? { ...i, urgency: t.urgency, draft: t.draft } : i;
    });
  }
  if (claudeStage) opts.onStage?.("claude", "done");

  return {
    generatedAt: now.toISOString(),
    followUps: followUps.ranked,
    mode: opts.mode,
    account: opts.account,
    ranked: usedClaude ? rank(items, opts.meetings, opts.keyContacts, now) : first,
    prep: prepFlags(opts.meetings, items, now, opts.account),
    usedClaude: usedClaude || followUps.usedClaude,
    claude: { configured: claudeConfigured(), error: claudeError },
  };
}

/**
 * Same two-pass shape as the main list. With Claude, it decides which sent emails deserve
 * a chase (it sees every candidate, since "thanks!" emails are common). Without Claude,
 * rules keep only emails where you asked a question or made a request.
 */
/** One copy of each meeting: the same title at the same start time counts as the same meeting. */
export function mergeMeetings(meetings: Meeting[]): Meeting[] {
  const seen = new Set<string>();
  return meetings.filter((m) => {
    const key = `${m.title.trim().toLowerCase()}|${new Date(m.start).getTime()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The sent emails Claude reads for Waiting on them: everything due a nudge, scored as if you'd asked something. */
function followUpCandidates(sent: WaitingItem[], meetings: Meeting[], keyContacts: string[], now: Date): RankedItem[] {
  // Score everything first (rules would hide "no question asked" emails Claude might still flag).
  const asAsked = sent.map((i) => ({ ...i, urgency: i.urgency ?? { level: 1 as const, source: "rules" as const } }));
  return rankFollowUps(asAsked, meetings, keyContacts, now).slice(0, 15);
}

async function buildFollowUps(
  sent: WaitingItem[],
  candidates: RankedItem[],
  meetings: Meeting[],
  keyContacts: string[],
  now: Date,
  useClaude: boolean,
  onError?: (reason: string) => void,
): Promise<{ ranked: ReturnType<typeof rankFollowUps>; usedClaude: boolean }> {
  if (sent.length === 0) return { ranked: [], usedClaude: false };
  if (useClaude) {
    const triage = await triageFollowUpsWithClaude(candidates, now, onError);
    if (triage.size > 0) {
      const judged = sent
        .filter((i) => triage.get(i.id)?.needsFollowUp)
        .map((i) => ({ ...i, urgency: triage.get(i.id)!.urgency, draft: triage.get(i.id)!.draft }));
      return { ranked: rankFollowUps(judged, meetings, keyContacts, now), usedClaude: true };
    }
  }
  return { ranked: rankFollowUps(sent, meetings, keyContacts, now), usedClaude: false };
}
