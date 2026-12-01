import type { Brief } from "./types";

/**
 * Loading progress for the live page. The server streams these events as newline-delimited
 * JSON while it works, and the page fills three bars (the app icon) from them.
 */
export type Stage = "gmail" | "sent" | "calendar" | "outlook" | "outlookSent" | "outlookCalendar" | "slack" | "threads" | "claude";

export type ProgressEvent =
  | { type: "stages"; stages: Stage[] }
  | { type: "start"; stage: Stage }
  | { type: "done"; stage: Stage }
  | { type: "brief"; brief: Brief }
  | { type: "error"; status: number; error: string; message: string };

/** What the page says while a stage is running. */
export const STAGE_LABELS: Record<Stage, string> = {
  gmail: "Reading Gmail",
  sent: "Reading your sent mail",
  calendar: "Checking your calendar",
  outlook: "Reading Outlook",
  outlookSent: "Reading your Outlook sent mail",
  outlookCalendar: "Checking your Outlook calendar",
  slack: "Reading Slack",
  threads: "Reading the top threads in full",
  claude: "Claude is ranking your list and drafting replies",
};

/**
 * Roughly how long each stage takes, in seconds. Used to weight the bars (Claude is the long
 * one) and to ease a running stage forward so the bars never sit still while real work happens.
 */
export const STAGE_SECONDS: Record<Stage, number> = {
  gmail: 6,
  sent: 4,
  calendar: 2,
  outlook: 6,
  outlookSent: 4,
  outlookCalendar: 2,
  slack: 5,
  threads: 2,
  claude: 15,
};

/** Where each stage is: when it started and finished, in ms since the page began loading. */
export type StageTimes = Partial<Record<Stage, { startedAt?: number; doneAt?: number }>>;

/**
 * How far through one stage is, 0 to 1. Done is 1. A running stage eases towards 90%
 * over about its usual duration, but never claims to be finished until the server says so.
 * With `creep` off (reduced motion), only finished stages count.
 */
export function stageFraction(stage: Stage, times: StageTimes, now: number, creep = true): number {
  const t = times[stage];
  if (t?.doneAt !== undefined) return 1;
  if (t?.startedAt === undefined || !creep) return 0;
  const elapsed = Math.max(0, now - t.startedAt) / 1000;
  return 0.9 * (1 - Math.exp(-elapsed / STAGE_SECONDS[stage]));
}

/** Overall progress, 0 to 1, weighted by how long each stage usually takes. */
export function overallProgress(stages: Stage[], times: StageTimes, now: number, creep = true): number {
  const total = stages.reduce((s, st) => s + STAGE_SECONDS[st], 0);
  if (total === 0) return 0;
  return stages.reduce((s, st) => s + STAGE_SECONDS[st] * stageFraction(st, times, now, creep), 0) / total;
}

/** The icon's three bars fill one after another: red, then amber, then grey. */
export function barFills(progress: number): [number, number, number] {
  const p = Math.max(0, Math.min(1, progress)) * 3;
  return [0, 1, 2].map((i) => Math.max(0, Math.min(1, p - i))) as [number, number, number];
}

/** The line under the bars: the first stage still running, in the order the stages were listed. */
export function currentLabel(stages: Stage[], times: StageTimes): string {
  if (stages.length === 0) return "Connecting to Google";
  const running = stages.find((s) => times[s]?.startedAt !== undefined && times[s]?.doneAt === undefined);
  if (running) return STAGE_LABELS[running];
  if (stages.every((s) => times[s]?.doneAt !== undefined)) return "Putting your list together";
  // Nothing running: either about to start, or between the fetches and Claude, ranking by the rules.
  return stages.some((s) => times[s]?.doneAt !== undefined) ? "Ranking your list" : "Getting started";
}

/** Split a streamed chunk into complete JSON lines, keeping any partial last line for the next chunk. */
export function splitLines(buffer: string): { events: ProgressEvent[]; rest: string } {
  const parts = buffer.split("\n");
  const rest = parts.pop() ?? "";
  const events = parts.filter((l) => l.trim()).map((l) => JSON.parse(l) as ProgressEvent);
  return { events, rest };
}

/**
 * A made-up run for previewing the loading screen without signing in (/live?demo=loading):
 * when each event is sent, in ms from the start. Fetches overlap like the real ones; Claude goes last.
 */
export const DEMO_TIMELINE: Array<[number, ProgressEvent]> = [
  [400, { type: "stages", stages: ["gmail", "sent", "calendar", "outlook", "outlookSent", "outlookCalendar", "slack", "threads", "claude"] }],
  [500, { type: "start", stage: "gmail" }],
  [500, { type: "start", stage: "sent" }],
  [500, { type: "start", stage: "calendar" }],
  [500, { type: "start", stage: "outlook" }],
  [500, { type: "start", stage: "outlookSent" }],
  [500, { type: "start", stage: "outlookCalendar" }],
  [500, { type: "start", stage: "slack" }],
  [1800, { type: "done", stage: "calendar" }],
  [2100, { type: "done", stage: "outlookCalendar" }],
  [3200, { type: "done", stage: "sent" }],
  [3900, { type: "done", stage: "outlookSent" }],
  [4800, { type: "done", stage: "gmail" }],
  [5300, { type: "done", stage: "outlook" }],
  [5600, { type: "done", stage: "slack" }],
  [5700, { type: "start", stage: "threads" }],
  [7200, { type: "done", stage: "threads" }],
  [7300, { type: "start", stage: "claude" }],
  [12800, { type: "done", stage: "claude" }],
];
