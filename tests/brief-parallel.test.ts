import { describe, expect, it, vi } from "vitest";
import type { WaitingItem } from "@/lib/types";

// Fake Claude calls that log when they start and finish, each taking 50ms.
const log: string[] = [];
const slow = <T>(name: string, value: T) => async () => {
  log.push(`${name}:start`);
  await new Promise((r) => setTimeout(r, 50));
  log.push(`${name}:done`);
  return value;
};
vi.mock("@/lib/claude", () => ({
  claudeConfigured: () => true,
  triageWithClaude: vi.fn(),
  triageFollowUpsWithClaude: vi.fn(),
}));

const claude = await import("@/lib/claude");
const { buildBrief } = await import("@/lib/brief");

const now = new Date("2026-11-23T11:00:00Z");
const item = (id: string, hoursAgo: number): WaitingItem => ({
  id,
  channel: "gmail",
  from: { name: "Ben", email: "ben@halcyon.co" },
  subject: "Rollout",
  snippet: "Could you confirm which sites go first?",
  lastMessageAt: new Date(now.getTime() - hoursAgo * 3_600_000).toISOString(),
  messageCount: 1,
  knownContact: true,
  isDirect: true,
});

describe("Claude calls", () => {
  it("reads the main list and Waiting on them at the same time, and uses both results", async () => {
    vi.mocked(claude.triageWithClaude).mockImplementation(
      slow("main", new Map([["in", { urgency: { level: 3 as const, reason: "Blocking", source: "claude" as const }, draft: "Yes" }]])),
    );
    vi.mocked(claude.triageFollowUpsWithClaude).mockImplementation(
      slow("followups", new Map([["out", { needsFollowUp: true, urgency: { level: 2 as const, reason: "Deadline", source: "claude" as const }, draft: "Nudge" }]])),
    );
    const stages: string[] = [];
    const brief = await buildBrief({
      items: [item("in", 5)],
      sent: [item("out", 80)],
      meetings: [],
      keyContacts: [],
      mode: "live",
      now,
      onStage: (s, p) => stages.push(`${s}:${p}`),
    });

    // Both started before either finished
    expect(log.slice(0, 2).sort()).toEqual(["followups:start", "main:start"]);
    expect(brief.ranked[0].item.draft).toBe("Yes");
    expect(brief.followUps?.[0].item.draft).toBe("Nudge");
    expect(brief.usedClaude).toBe(true);
    // Thread reading comes first, then one Claude stage covers both calls
    expect(stages).toEqual(["threads:start", "threads:done", "claude:start", "claude:done"]);
  });
});
