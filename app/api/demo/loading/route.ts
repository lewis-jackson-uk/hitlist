import { demoBrief } from "@/lib/demo-brief";
import { DEMO_TIMELINE, type ProgressEvent } from "@/lib/progress";

export const dynamic = "force-dynamic";

/**
 * Preview of the loading screen for /live?demo=loading. Streams the same progress events as
 * /api/brief?stream=1, on a timer, then the sample inbox. Touches no account and no API.
 */
export async function GET() {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (e: ProgressEvent) => controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
      const began = Date.now();
      for (const [at, event] of DEMO_TIMELINE) {
        const wait = at - (Date.now() - began);
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        send(event);
      }
      send({ type: "brief", brief: await demoBrief(new Date()) });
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
