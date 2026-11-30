import { describe, expect, it } from "vitest";
import { buildBrief } from "@/lib/brief";
import { DEMO_ACCOUNT, demoData, demoSent } from "@/lib/demo-data";
import { isBookingPlatform, lowValueKind } from "@/lib/low-value";
import { sentByYou, sentToOwnAlias } from "@/lib/sources/parse";
import type { WaitingItem } from "@/lib/types";

const now = new Date("2026-11-23T11:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
const ME = "lewis@hitlist.app";

function email(from: string, subject: string, snippet: string, over: Partial<WaitingItem> = {}): WaitingItem {
  return {
    id: subject,
    channel: "gmail",
    from: { name: from, email: from },
    subject,
    snippet,
    lastMessageAt: hoursAgo(3),
    messageCount: 1,
    knownContact: false,
    isDirect: true,
    ...over,
  };
}

describe("sent to yourself", () => {
  it("flags mail from your own address or one of your aliases", () => {
    expect(lowValueKind(email(ME, "Note to self", "Buy milk"), ME)).toBe("self");
    expect(lowValueKind(email("Lewis@HitList.app", "Note", "Remember the deck"), ME)).toBe("self");
    expect(lowValueKind(email("lewis.j@gmail.com", "Fwd: deck", "For later", { sentToSelf: true }), ME)).toBe("self");
  });

  it("reads Gmail labels: SENT and INBOX together is to yourself, SENT alone is to someone else", () => {
    expect(sentByYou(["SENT", "INBOX", "UNREAD"])).toBe("to-self");
    expect(sentByYou(["SENT"])).toBe("to-others");
    expect(sentByYou(["INBOX", "IMPORTANT"])).toBeNull();
    expect(sentByYou(undefined)).toBeNull();
  });

  it("spots a sent email that went to one of your aliases, but not a Cc or Bcc to yourself", () => {
    expect(sentToOwnAlias(["SENT", "INBOX"], { to: "lewis.j@gmail.com" }, ME)).toBe(true);
    expect(sentToOwnAlias(["SENT", "INBOX"], { to: "ben@halcyon.co", bcc: ME }, ME)).toBe(false);
    expect(sentToOwnAlias(["SENT", "INBOX"], { to: "ben@halcyon.co", cc: `Lewis <${ME}>` }, ME)).toBe(false);
    expect(sentToOwnAlias(["SENT"], { to: "ben@halcyon.co" }, ME)).toBe(false);
  });
});

describe("bookings", () => {
  it("recognises booking platforms, including their subdomains", () => {
    expect(isBookingPlatform("lightbarlondon@partners.collinsbookings.com")).toBe(true);
    expect(isBookingPlatform("noreply@opentable.co.uk")).toBe(true);
    expect(isBookingPlatform("express@airbnb.com")).toBe(true);
    expect(isBookingPlatform("someone@notbooking.com")).toBe(false);
  });

  it("labels restaurant and hotel confirmations", () => {
    const cases = [
      email("lightbarlondon@partners.collinsbookings.com", "Light Bar London", "Secure your table for Friday."),
      email("hello@thecopperroom.co.uk", "Your reservation is confirmed", "Table for 6 on Thursday at 7:30pm."),
      email("stay@harbourhouse.co.uk", "See you soon", "Your booking reference is HH-2291. Check-in from 3pm."),
      email("reservations@thegrand.com", "Your stay at The Grand", "We look forward to welcoming you on 14 December."),
      email("bookings@dishoom.example", "Change of plans?", "You can cancel or amend your booking at any time."),
    ];
    for (const c of cases) expect(lowValueKind(c, ME), c.subject).toBe("booking");
  });

  it("labels your own chase to a hotel in Waiting on them", () => {
    expect(lowValueKind(email("reservations@harbourhouse.co.uk", "Two rooms", "Could you confirm the booking please?"), ME)).toBe("booking");
  });
});

describe("sign-in links", () => {
  it("labels magic links, sign-in alerts and password resets", () => {
    const cases = [
      email("hello@notion.example", "Your magic link", "Here's the link you asked for. It expires in 10 minutes."),
      email("no-reply@slack.example", "Sign in to Acme", "Click the button below to sign in to your workspace."),
      email("team@ledgerly.app", "Log in to Ledgerly", "Log in to Ledgerly with this link. It works once."),
      email("security@bank.example", "New sign-in to your account", "We noticed a new sign-in from Chrome on Mac."),
      email("support@tool.example", "Password help", "Use the link below to reset your password."),
    ];
    for (const c of cases) expect(lowValueKind(c, ME), c.subject).toBe("signin");
  });
});

describe("normal emails stay unlabelled", () => {
  it("does not label real work that mentions bookings, links or signing", () => {
    const cases = [
      email("priya@halcyonhotels.co.uk", "Pilot go-live", "Can you confirm the rota import mapping is final? We need your sign-off."),
      email("tom@northlight.vc", "Board pack", "Here's the link to the board deck. Can you sign the minutes before Thursday?"),
      email("marta@nowak.dev", "Login page", "I've pushed the new login page to staging. Thoughts on the copy?"),
      email("jess@studiolin.design", "Booking flow designs", "The new booking flow mockups are in Figma."),
    ];
    for (const c of cases) expect(lowValueKind(c, ME), c.subject).toBeUndefined();
  });
});

describe("in the brief", () => {
  it("labels items in both lists without removing them", async () => {
    const brief = await buildBrief({
      items: [
        email(ME, "Note to self", "Ideas for the update", { id: "self" }),
        email("priya@halcyonhotels.co.uk", "Pilot go-live", "Can you confirm by Monday?", { id: "real", knownContact: true }),
      ],
      sent: [email("reservations@harbourhouse.co.uk", "Two rooms", "Could you confirm the booking please?", { id: "hotel", lastMessageAt: hoursAgo(80) })],
      meetings: [],
      keyContacts: [],
      mode: "live",
      account: ME,
      now,
      useClaude: false,
    });
    const labels = Object.fromEntries(brief.ranked.map((r) => [r.item.id, r.item.lowValue]));
    expect(labels).toEqual({ self: "self", real: undefined });
    expect(brief.followUps!.map((r) => [r.item.id, r.item.lowValue])).toEqual([["hotel", "booking"]]);
  });

  it("shows the demo's note to self, booking and sign-in link, each labelled", async () => {
    const { items, meetings } = demoData(now);
    const brief = await buildBrief({ items, sent: demoSent(now), meetings, keyContacts: [], mode: "demo", account: DEMO_ACCOUNT, now, useClaude: false });
    const labelled = Object.fromEntries(brief.ranked.filter((r) => r.item.lowValue).map((r) => [r.item.id, r.item.lowValue]));
    expect(labelled).toEqual({ "d-note-to-self": "self", "d-booking": "booking", "d-signin": "signin" });
    expect(brief.followUps!.find((r) => r.item.id === "fu-hotel")?.item.lowValue).toBe("booking");
  });
});

describe("urgency rules and sign-in wording", () => {
  it("does not read 'sign in' as a request to sign something", async () => {
    const { ruleUrgency } = await import("@/lib/urgency-rules");
    expect(ruleUrgency({ subject: "Your sign-in link", snippet: "Click the link below to sign in." }).level).toBe(0);
    expect(ruleUrgency({ subject: "Contract", snippet: "Please sign the contract." }).level).toBe(1);
  });
});
