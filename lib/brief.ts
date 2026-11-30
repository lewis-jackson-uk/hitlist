import { claudeConfigured, triageFollowUpsWithClaude, triageWithClaude } from "./claude";
import { rankFollowUps } from "./followups";
import { withoutLoginCodes } from "./login-codes";
import { labelLowValue } from "./low-value";
import { prepFlags, rank } from "./scoring";
import type { Stage } from "./progress";
import type { Brief, Meeting, WaitingItem } from "./types";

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
  now?: Date;
  useClaude?: boolean;
  /** Told when the Claude stage starts and finishes, for the loading screen */
  onStage?: (stage: Extract<Stage, "claude">, phase: "start" | "done") => void;
}): Promise<Brief> {
  const now = opts.now ?? new Date();
  // Login and verification codes never need a reply: drop them before anything is scored.
  // Notes to self, bookings and sign-in links stay, but get a label and a one-tap Clear.
  opts = {
    ...opts,
    items: labelLowValue(withoutLoginCodes(opts.items), opts.account),
    sent: labelLowValue(withoutLoginCodes(opts.sent ?? []), opts.account),
  };
  const first = rank(opts.items, opts.meetings, opts.keyContacts, now);

  let items = opts.items;
  let usedClaude = false;
  let claudeError: string | undefined;
  const onError = (reason: string) => (claudeError ??= reason);
  const claudeStage = opts.useClaude !== false && claudeConfigured();
  if (claudeStage) opts.onStage?.("claude", "start");
  // The main list and Waiting on them are independent Claude calls, so run them side by side.
  const [triage, followUps] = await Promise.all([
    opts.useClaude !== false ? triageWithClaude(first.slice(0, CLAUDE_TOP_N), now, onError) : Promise.resolve(new Map() as Awaited<ReturnType<typeof triageWithClaude>>),
    buildFollowUps(opts.sent ?? [], opts.meetings, opts.keyContacts, now, opts.useClaude !== false, onError),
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
async function buildFollowUps(
  sent: WaitingItem[],
  meetings: Meeting[],
  keyContacts: string[],
  now: Date,
  useClaude: boolean,
  onError?: (reason: string) => void,
): Promise<{ ranked: ReturnType<typeof rankFollowUps>; usedClaude: boolean }> {
  if (sent.length === 0) return { ranked: [], usedClaude: false };
  if (useClaude) {
    // Score everything first (rules would hide "no question asked" emails Claude might still flag).
    const asAsked = sent.map((i) => ({ ...i, urgency: i.urgency ?? { level: 1 as const, source: "rules" as const } }));
    const candidates = rankFollowUps(asAsked, meetings, keyContacts, now).slice(0, 15);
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
