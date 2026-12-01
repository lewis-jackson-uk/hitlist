import { describe, expect, it } from "vitest";
import { buildBrief } from "@/lib/brief";
import {
  STAGE_SECONDS,
  barFills,
  currentLabel,
  overallProgress,
  splitLines,
  stageFraction,
  type Stage,
  type StageTimes,
} from "@/lib/progress";

const stages: Stage[] = ["gmail", "sent", "calendar", "claude"];

describe("filling the bars", () => {
  it("fills red, then amber, then grey", () => {
    expect(barFills(0)).toEqual([0, 0, 0]);
    expect(barFills(0.5)).toEqual([1, 0.5, 0]);
    expect(barFills(1)).toEqual([1, 1, 1]);
    expect(barFills(1.4)).toEqual([1, 1, 1]);
  });

  it("only counts a stage as done when the server says so", () => {
    const times: StageTimes = { gmail: { startedAt: 0 } };
    // Even after a minute, a running stage stays under 90%
    expect(stageFraction("gmail", times, 60_000)).toBeLessThan(0.9);
    expect(stageFraction("gmail", times, 60_000)).toBeGreaterThan(0.85);
    expect(stageFraction("gmail", { gmail: { startedAt: 0, doneAt: 500 } }, 500)).toBe(1);
    expect(stageFraction("sent", times, 60_000)).toBe(0);
  });

  it("weights stages by how long they usually take, so Claude is a big share", () => {
    const allButClaude: StageTimes = {
      gmail: { startedAt: 0, doneAt: 1 },
      sent: { startedAt: 0, doneAt: 1 },
      calendar: { startedAt: 0, doneAt: 1 },
    };
    const total = stages.reduce((s, st) => s + STAGE_SECONDS[st], 0);
    expect(overallProgress(stages, allButClaude, 1)).toBeCloseTo((total - STAGE_SECONDS.claude) / total);
    expect(overallProgress(stages, { ...allButClaude, claude: { startedAt: 1, doneAt: 2 } }, 2)).toBe(1);
  });

  it("with reduced motion, moves only when a stage finishes", () => {
    const times: StageTimes = { gmail: { startedAt: 0 }, sent: { startedAt: 0, doneAt: 2_000 } };
    const still = overallProgress(stages, times, 5_000, false);
    expect(overallProgress(stages, times, 50_000, false)).toBe(still);
    expect(still).toBeCloseTo(STAGE_SECONDS.sent / stages.reduce((s, st) => s + STAGE_SECONDS[st], 0));
  });
});

describe("the line under the bars", () => {
  it("names the first stage still running", () => {
    expect(currentLabel([], {})).toBe("Connecting to Google");
    expect(currentLabel(stages, { gmail: { startedAt: 0 }, sent: { startedAt: 0 } })).toBe("Reading Gmail");
    expect(currentLabel(stages, { gmail: { startedAt: 0, doneAt: 1 }, sent: { startedAt: 0 } })).toBe("Reading your sent mail");
    expect(currentLabel(["gmail", "outlook"], { gmail: { startedAt: 0, doneAt: 1 }, outlook: { startedAt: 0 } })).toBe("Reading Outlook");
    expect(currentLabel(stages, { claude: { startedAt: 3 } })).toBe("Claude is ranking your list and drafting replies");
    expect(currentLabel(stages, {})).toBe("Getting started");
    expect(currentLabel(stages, { gmail: { startedAt: 0, doneAt: 1 } })).toBe("Ranking your list");
  });

  it("says it's finishing once every stage is done", () => {
    const done: StageTimes = Object.fromEntries(stages.map((s) => [s, { startedAt: 0, doneAt: 1 }]));
    expect(currentLabel(stages, done)).toBe("Putting your list together");
  });
});

describe("reading the stream", () => {
  it("parses complete lines and keeps a partial one for the next chunk", () => {
    const { events, rest } = splitLines('{"type":"start","stage":"gmail"}\n{"type":"done","stage":"gmail"}\n{"type":"st');
    expect(events).toEqual([
      { type: "start", stage: "gmail" },
      { type: "done", stage: "gmail" },
    ]);
    expect(rest).toBe('{"type":"st');
    expect(splitLines(`${rest}art","stage":"sent"}\n`).events).toEqual([{ type: "start", stage: "sent" }]);
  });
});

describe("the Claude stage", () => {
  it("isn't reported when Claude isn't used", async () => {
    const seen: string[] = [];
    await buildBrief({ items: [], meetings: [], keyContacts: [], mode: "live", useClaude: false, onStage: (s, p) => seen.push(`${s}:${p}`) });
    expect(seen).toEqual([]);
  });
});
