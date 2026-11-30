"use client";

import { useEffect, useState } from "react";
import { barFills, currentLabel, overallProgress, type Stage, type StageTimes } from "@/lib/progress";

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const on = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

/**
 * The loading screen: the app icon's three bars (red, amber, grey) filling as the server reports
 * each stage. With reduced motion, the bars only step forward when a stage finishes, without easing.
 */
export function LoadingBars({ stages, times }: { stages: Stage[]; times: StageTimes }) {
  const reduced = usePrefersReducedMotion();
  const [now, setNow] = useState(() => performance.now());

  useEffect(() => {
    if (reduced) return;
    const id = setInterval(() => setNow(performance.now()), 200);
    return () => clearInterval(id);
  }, [reduced]);

  const progress = overallProgress(stages, times, reduced ? 0 : now, !reduced);
  const fills = barFills(progress);
  const label = currentLabel(stages, times);
  const done = stages.filter((s) => times[s]?.doneAt !== undefined).length;

  return (
    <div className="loader">
      <div
        className="loader-bars"
        role="progressbar"
        aria-label="Loading your list"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(progress * 100)}
        aria-valuetext={label}
      >
        {fills.map((f, i) => (
          <span key={i} className={`loader-bar loader-bar-${i}`}>
            <span style={{ width: `${(f * 100).toFixed(1)}%` }} />
          </span>
        ))}
      </div>
      <p className="loader-text" aria-live="polite">
        {label}{" "}
        {stages.length > 0 && <span className="loader-step">{done} of {stages.length} done</span>}
      </p>
    </div>
  );
}
