import { describe, expect, it } from "vitest";
import { THREAD_CHARS, cleanBody, htmlToText, messageText, threadChars, trimThread } from "@/lib/thread-context";
import { gmailThreadId } from "@/lib/sources/gmail-thread";
import type { ThreadMessage } from "@/lib/types";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");

describe("what someone actually wrote", () => {
  it("drops quoted lines, the 'On ... wrote:' chain and the signature", () => {
    const body = [
      "Hi Lewis,",
      "",
      "Monday works.   Can you send the mapping by Friday?",
      "",
      "Thanks,",
      "Priya",
      "-- ",
      "Priya Shah | Head of Ops | Halcyon Hotels",
      "On Wed, 18 Nov 2026 at 09:12, Lewis <lewis@hitlist.app> wrote:",
      "> Does Monday still work for go-live?",
    ].join("\r\n");
    expect(cleanBody(body)).toBe("Hi Lewis,\nMonday works. Can you send the mapping by Friday?\nThanks,\nPriya");
  });

  it("cuts an Outlook reply chain", () => {
    expect(cleanBody("Agreed, go ahead.\n\n-----Original Message-----\nFrom: Ben\nSent: Monday")).toBe("Agreed, go ahead.");
  });

  it("turns HTML into text and stops at Gmail's quoted history", () => {
    const html =
      '<div dir="ltr">Sounds good &amp; thanks!<br>See you <b>Thursday</b>.</div><div class="gmail_quote">On Tue, Tom wrote:<blockquote>old stuff</blockquote></div>';
    expect(cleanBody(htmlToText(html))).toBe("Sounds good & thanks!\nSee you Thursday .");
  });
});

describe("reading a Gmail message", () => {
  it("prefers text/plain inside multipart/alternative, even nested under an attachment", () => {
    const payload = {
      mimeType: "multipart/mixed",
      parts: [
        {
          mimeType: "multipart/alternative",
          parts: [
            { mimeType: "text/plain", body: { data: b64("Plain version.\n> quoted") } },
            { mimeType: "text/html", body: { data: b64("<p>HTML version.</p>") } },
          ],
        },
        { mimeType: "application/pdf", body: { data: null } },
      ],
    };
    expect(messageText(payload)).toBe("Plain version.");
  });

  it("falls back to HTML, and copes with an empty message", () => {
    expect(messageText({ mimeType: "text/html", body: { data: b64("<p>Only HTML here.</p>") } })).toBe("Only HTML here.");
    expect(messageText({ mimeType: "multipart/mixed", parts: [] })).toBe("");
    expect(messageText(undefined)).toBe("");
  });
});

describe("trimming a thread for Claude", () => {
  const msg = (n: number, text: string): ThreadMessage => ({
    from: n % 2 ? "Priya" : "You",
    fromYou: n % 2 === 0,
    at: new Date(Date.UTC(2026, 10, n)).toISOString(),
    text,
  });

  it("keeps the last 5 messages, oldest first, and skips empty ones", () => {
    const thread = [1, 2, 3, 4, 5, 6, 7].map((n) => msg(n, `Message ${n}`));
    thread.splice(5, 0, msg(99, ""));
    expect(trimThread(thread).map((m) => m.text)).toEqual(["Message 3", "Message 4", "Message 5", "Message 6", "Message 7"]);
  });

  it("stays within about 3,000 characters, giving the newest messages room first", () => {
    const thread = [1, 2, 3, 4, 5].map((n) => msg(n, `${n}`.repeat(900)));
    const trimmed = trimThread(thread);
    expect(threadChars(trimmed)).toBe(THREAD_CHARS);
    // Newest three whole, the fourth shortened to fit, the oldest left out
    expect(trimmed.map((m) => m.text.length)).toEqual([300, 900, 900, 900]);
    expect(trimmed[0].text).toBe(`${"2".repeat(299)}…`);
    expect(trimmed.at(-1)!.text).toBe("5".repeat(900));
  });

  it("shortens one very long message rather than dropping it", () => {
    const trimmed = trimThread([msg(1, "x".repeat(10_000))]);
    expect(trimmed).toHaveLength(1);
    expect(trimmed[0].text.length).toBe(THREAD_CHARS);
  });

  it("leaves short threads as they are", () => {
    const thread = [msg(1, "Can you sign by Friday?"), msg(2, "Yes, will do."), msg(3, "Great, any news?")];
    expect(trimThread(thread)).toEqual(thread);
  });
});

describe("Gmail thread ids", () => {
  it("uses the thread id for inbox items and strips fu: for Waiting on them; Slack has none", () => {
    expect(gmailThreadId({ id: "18c2f", channel: "gmail" })).toBe("18c2f");
    expect(gmailThreadId({ id: "fu:18c2f", channel: "gmail" })).toBe("18c2f");
    expect(gmailThreadId({ id: "slack:C1:1700", channel: "slack" })).toBeNull();
  });
});
