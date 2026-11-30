import { describe, expect, it } from "vitest";
import { buildBrief } from "@/lib/brief";
import { demoData, demoSent } from "@/lib/demo-data";
import { isLoginCode } from "@/lib/login-codes";
import type { WaitingItem } from "@/lib/types";

const now = new Date("2026-11-23T11:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();

function email(subject: string, snippet: string, over: Partial<WaitingItem> = {}): WaitingItem {
  return {
    id: subject,
    channel: "gmail",
    from: { name: "Someone", email: "someone@example.com" },
    subject,
    snippet,
    lastMessageAt: hoursAgo(1),
    messageCount: 1,
    knownContact: true,
    isDirect: true,
    ...over,
  };
}

const codes = [
  email("Your verification code is 482913", "Enter this code to finish signing in. It expires in 10 minutes."),
  email("Sign in to Northwind", "Your sign-in code is 7G2-K9P. If this wasn't you, ignore this email."),
  email("Your one-time passcode", "Use 551 204 to log in. Never share this with anyone, including our staff."),
  email("Security alert", "Your 2FA code for Ledgerly: 90311 (valid for 5 minutes)."),
  email("Confirm it's you", "308412 is your Acme confirmation code."),
  email("Login attempt", "Your OTP is 6620. Do not share it."),
];

const normal = email(
  "Rota import: code review",
  "Could you review the code for the rota import before Friday? The mapping logic is in the second commit.",
);

describe("login and verification codes", () => {
  it("recognises realistic code emails", () => {
    for (const c of codes) expect(isLoginCode(c), c.subject).toBe(true);
  });

  it("keeps a normal email that just mentions code", () => {
    expect(isLoginCode(normal)).toBe(false);
  });

  it("drops them from the main list and Waiting on them", async () => {
    const sent = [
      email("Your verification code is 482913", "Code inside.", { id: "sent-code", lastMessageAt: hoursAgo(72) }),
      { ...normal, id: "sent-normal", lastMessageAt: hoursAgo(72) },
    ];
    const brief = await buildBrief({
      items: [...codes, normal],
      sent,
      meetings: [],
      keyContacts: [],
      mode: "live",
      now,
      useClaude: false,
    });
    expect(brief.ranked.map((r) => r.item.id)).toEqual([normal.id]);
    expect(brief.followUps!.map((r) => r.item.id)).toEqual(["sent-normal"]);
  });

  it("hides the demo login-code email", async () => {
    const { items, meetings } = demoData(now);
    expect(items.some((i) => i.id === "d-login-code")).toBe(true);
    const brief = await buildBrief({ items, sent: demoSent(now), meetings, keyContacts: [], mode: "demo", now, useClaude: false });
    expect(brief.ranked.some((r) => r.item.id === "d-login-code")).toBe(false);
    expect(brief.ranked.length).toBe(items.length - 1);
  });
});
