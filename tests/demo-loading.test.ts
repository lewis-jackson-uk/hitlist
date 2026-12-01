import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/demo/loading/route";
import { DEMO_TIMELINE, splitLines, type ProgressEvent } from "@/lib/progress";

describe("the loading preview timeline", () => {
  it("lists the stages first, runs in time order, and starts each stage before finishing it", () => {
    const times = DEMO_TIMELINE.map(([t]) => t);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    const [, first] = DEMO_TIMELINE[0];
    expect(first.type).toBe("stages");
    const stages = first.type === "stages" ? first.stages : [];
    for (const s of stages) {
      const start = DEMO_TIMELINE.findIndex(([, e]) => e.type === "start" && e.stage === s);
      const done = DEMO_TIMELINE.findIndex(([, e]) => e.type === "done" && e.stage === s);
      expect(start, s).toBeGreaterThan(0);
      expect(done, s).toBeGreaterThan(start);
    }
  });

  it("starts Claude only after every other stage is done, like the real run", () => {
    const claude = DEMO_TIMELINE.findIndex(([, e]) => e.type === "start" && e.stage === "claude");
    const [, first] = DEMO_TIMELINE[0];
    const stageCount = first.type === "stages" ? first.stages.length : 0;
    expect(DEMO_TIMELINE.slice(0, claude).filter(([, e]) => e.type === "done")).toHaveLength(stageCount - 1);
  });
});

describe("GET /api/demo/loading", () => {
  afterEach(() => vi.useRealTimers());

  it("streams the timeline on a timer, then the sample inbox", async () => {
    vi.useFakeTimers();
    const res = await GET();
    expect(res.headers.get("content-type")).toContain("ndjson");
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const seen: Array<{ at: number; e: ProgressEvent }> = [];
    let buffer = "";
    const start = Date.now();
    const read = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const { events, rest } = splitLines(buffer + decoder.decode(value, { stream: true }));
        buffer = rest;
        for (const e of events) seen.push({ at: Date.now() - start, e });
      }
    })();
    await vi.runAllTimersAsync();
    await read;

    expect(seen.map((s) => s.e.type)).toEqual([...DEMO_TIMELINE.map(([, e]) => e.type), "brief"]);
    // Each event arrives at its time, not all at once
    DEMO_TIMELINE.forEach(([t], i) => expect(seen[i].at).toBe(t));
    const last = seen.at(-1)!.e;
    expect(last.type === "brief" && last.brief.mode).toBe("demo");
    expect(last.type === "brief" && last.brief.ranked.length).toBeGreaterThan(5);
  });
});
