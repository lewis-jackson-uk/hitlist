import type { Meeting, WaitingItem } from "./types";

/**
 * A realistic founder inbox and Slack for the public demo, so reviewers can see HitList work
 * without connecting an account. All people and companies are fictional.
 * Times are relative to "now", so the demo always looks current.
 * Urgency reasons and drafts here were written by Claude using the same prompt as live mode.
 */
export const DEMO_ACCOUNT = "you@yourstartup.co";
/** The demo founder also has a Microsoft 365 mailbox connected, to show Outlook alongside Gmail. */
export const DEMO_MICROSOFT_ACCOUNT = "you@yourstartup.onmicrosoft.com";
export const DEMO_KEY_CONTACTS = ["northlight.vc", "halcyonhotels.co.uk", "zoe.marsh@gmail.com"];

const H = 3_600_000;

function ago(now: Date, hours: number): string {
  return new Date(now.getTime() - hours * H).toISOString();
}

/** A wall-clock time in London, `days` from today. */
function londonAt(now: Date, days: number, hour: number, minute = 0): string {
  const day = new Date(now.getTime() + days * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  const guess = new Date(`${day}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00Z`);
  const offset = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", timeZoneName: "shortOffset" })
    .formatToParts(guess)
    .find((p) => p.type === "timeZoneName")?.value; // "GMT" or "GMT+1"
  const hoursAhead = Number(offset?.replace("GMT", "") || 0);
  return new Date(guess.getTime() - hoursAhead * H).toISOString();
}

export function demoData(now: Date): { items: WaitingItem[]; meetings: Meeting[] } {
  const priya = { name: "Priya Shah", email: "priya@halcyonhotels.co.uk" };
  const tom = { name: "Tom Reid", email: "tom@northlight.vc" };
  const zoe = { name: "Zoe Marsh", email: "zoe.marsh@gmail.com" };
  const marta = { name: "Marta Nowak", email: "marta@nowak.dev" };
  const grace = { name: "Grace Okoye", email: "grace.okoye@meridianleisure.co.uk" };

  const meetings: Meeting[] = [
    {
      id: "m-standup",
      title: "Dev check-in",
      start: new Date(now.getTime() + 3 * H).toISOString(),
      attendees: [marta],
      hasAgenda: true,
    },
    {
      id: "m-halcyon",
      title: "Halcyon pilot review",
      start: londonAt(now, 1, 10),
      attendees: [priya, { name: "Ben Ashworth", email: "ben@halcyonhotels.co.uk" }],
      hasAgenda: false,
    },
    {
      id: "m-board",
      title: "Q4 board meeting",
      start: londonAt(now, 3, 14),
      attendees: [tom, zoe],
      hasAgenda: true,
    },
    {
      // From the Outlook calendar
      id: "ms:m-meridian",
      title: "Meridian renewal call",
      start: londonAt(now, 2, 15),
      attendees: [grace],
      hasAgenda: true,
      url: "https://outlook.office.com/calendar/",
    },
    {
      id: "m-coffee",
      title: "Coffee with Callum",
      start: londonAt(now, 5, 8, 30),
      attendees: [{ name: "Callum Grant", email: "callum.grant@outlook.com" }],
      hasAgenda: false,
    },
  ];

  const items: WaitingItem[] = [
    {
      id: "d-halcyon",
      channel: "gmail",
      from: priya,
      subject: "Pilot go-live: rota import sign-off",
      snippet:
        "Hi, our ops team is ready to switch the three London sites over on Monday. Can you confirm the rota import mapping is final? Without your sign-off we'll have to push go-live a week.",
      lastMessageAt: ago(now, 50),
      messageCount: 4,
      knownContact: true,
      isDirect: true,
      urgency: { level: 3, reason: "Monday go-live blocked on your sign-off", source: "claude" },
      draft:
        "Hi Priya, thanks for chasing. The rota import mapping is final from our side, so you're clear to go live on Monday. I'll bring a one-page summary of the mapping to tomorrow's review so Ben has it too. Shout if anything looks off before then.",
    },
    {
      id: "d-staging",
      channel: "slack",
      from: marta,
      subject: "Migration failed halfway on staging. I can roll back or push a fix…",
      location: "DM",
      snippet:
        "Migration failed halfway on staging. I can roll back or push a fix, but need you to pick before I touch prod. Which do you want?",
      lastMessageAt: ago(now, 3),
      messageCount: 2,
      knownContact: true,
      isDirect: true,
      urgency: { level: 3, reason: "Developer blocked until you choose", source: "claude" },
      draft: "Roll back first so staging is stable, then push the fix once it's tested. Hold prod until our check-in this afternoon.",
    },
    {
      id: "d-launch",
      channel: "slack",
      from: { name: "Sam Patel", email: "sam@yourstartup.co" },
      subject: "Mentioned you in #product",
      location: "#product",
      snippet:
        "@you onboarding copy is ready. Do we ship it now or wait for Priya's feedback from the pilot? Need your call before I merge.",
      lastMessageAt: ago(now, 5),
      messageCount: 1,
      knownContact: true,
      isDirect: true,
      urgency: { level: 3, reason: "Release blocked on your call", source: "claude" },
      draft: "Ship it now. If Priya has edits after the pilot review we'll fold them into the next release.",
    },
    {
      id: "d-board",
      channel: "gmail",
      from: tom,
      subject: "Board pack for Thursday?",
      snippet:
        "Could you get the board pack over by Tuesday evening so Zoe and I have time to read it? Mainly keen to see pilot numbers and runway.",
      lastMessageAt: ago(now, 74),
      messageCount: 1,
      knownContact: true,
      isDirect: true,
      urgency: { level: 2, reason: "Board pack due Tuesday evening", source: "claude" },
      draft:
        "Hi Tom, yes, you'll have the pack by Tuesday evening. It'll lead with the Halcyon pilot numbers and an updated runway view. If there's anything else you want covered, let me know by [day] and I'll fold it in.",
    },
    {
      id: "d-legal",
      channel: "gmail",
      from: { name: "Daniel Price", email: "daniel@pricelegal.co.uk" },
      subject: "Updated SaaS terms: comments by Friday",
      snippet:
        "Attached is the revised customer agreement with the liability cap changes we discussed. Comments by Friday please, otherwise I'll treat this version as final.",
      lastMessageAt: ago(now, 26),
      messageCount: 3,
      knownContact: true,
      isDirect: true,
      urgency: { level: 2, reason: "Becomes final Friday without comments", source: "claude" },
      draft:
        "Thanks Daniel. I'll review the revised agreement and send any comments by Friday. If I have nothing to add, I'll confirm so you can treat this version as final.",
    },
    {
      id: "d-intro",
      channel: "gmail",
      from: { name: "Callum Grant", email: "callum.grant@outlook.com" },
      subject: "Intro: Sophie at Brightside Retail",
      snippet:
        "Sophie runs people ops for 40 stores and is struggling with seasonal hiring. Told her you'd be in touch. Over to you!",
      lastMessageAt: ago(now, 190),
      messageCount: 1,
      knownContact: true,
      isDirect: true,
      urgency: { level: 1, reason: "Warm intro going cold after a week", source: "claude" },
      draft:
        "Thanks Callum, much appreciated (moving you to BCC). Sophie, great to meet you. Seasonal hiring across 40 stores is exactly the problem we work on. Would a 20-minute call next week suit? I'm free [day/time options].",
    },
    {
      id: "d-vat",
      channel: "gmail",
      from: { name: "Mo Siddiqui", email: "mo@ledgerline.co.uk" },
      subject: "VAT return: two receipts missing",
      snippet:
        "Nearly there on the quarter. Just missing receipts for the two AWS invoices in October. Can you send them over before the end of the month?",
      lastMessageAt: ago(now, 140),
      messageCount: 2,
      knownContact: true,
      isDirect: true,
      urgency: { level: 2, reason: "Receipts needed before month end", source: "claude" },
      draft:
        "Hi Mo, sorry for the delay. I'll send both October AWS receipts over by [day]. Let me know if anything else is outstanding for the quarter.",
    },
    {
      id: "d-candidate",
      channel: "gmail",
      from: { name: "Hannah Okafor", email: "hannah.okafor@gmail.com" },
      subject: "Following up: Operations Lead role",
      snippet:
        "Really enjoyed our chat last week. I wanted to check on timelines, as I have another process moving to final round. Is there anything else you need from me?",
      lastMessageAt: ago(now, 98),
      messageCount: 3,
      knownContact: true,
      isDirect: true,
      urgency: { level: 2, reason: "Strong candidate has a competing offer", source: "claude" },
      draft:
        "Hi Hannah, thanks for the nudge and for being upfront about the other process. We'd like to move you to the next stage. Could you do [day/time] for a final conversation? I'll confirm timelines on that call.",
    },
    {
      id: "d-zoe",
      channel: "gmail",
      from: zoe,
      subject: "Re: Hiring plan for Q1",
      snippet: "Looks sensible. Do you want me to make an intro to the recruiter I mentioned, or hold until after the board?",
      lastMessageAt: ago(now, 30),
      messageCount: 5,
      knownContact: true,
      isDirect: true,
      urgency: { level: 1, reason: "Offer of a recruiter intro", source: "claude" },
      draft:
        "Thanks Zoe. Hold until after the board on Thursday, then I'd love the intro once the Q1 plan is signed off.",
    },
    {
      id: "d-brand",
      channel: "gmail",
      from: { name: "Jess Lin", email: "jess@studiolin.design" },
      subject: "Re: Brand refresh feedback",
      snippet: "Round two of the logo options attached. Happy to go with whichever the team prefers.",
      lastMessageAt: ago(now, 20),
      messageCount: 6,
      knownContact: true,
      isDirect: false,
      urgency: { level: 0, reason: "Waiting on the team's choice", source: "claude" },
      draft: "Thanks Jess, these are great. I'll let the team weigh in first and we'll come back with one choice by [day].",
    },
    {
      id: "d-podcast",
      channel: "gmail",
      from: { name: "Ella Brooks", email: "ella@thehiringshow.fm" },
      subject: "Podcast invite: hospitality hiring episode",
      snippet: "We'd love to have you on to talk about hiring in hospitality. Recording slots open in January if you're interested?",
      lastMessageAt: ago(now, 52),
      messageCount: 1,
      knownContact: false,
      isDirect: true,
      urgency: { level: 1, reason: "Optional invite, no deadline", source: "claude" },
      draft: "Hi Ella, thanks for thinking of me. I'd be glad to join. Could you send over the January slots and I'll pick one?",
    },
    {
      id: "d-cold",
      channel: "gmail",
      from: { name: "Alex Moreno", email: "alex@growthly.io" },
      subject: "Quick question about your outbound",
      snippet: "Saw you're hiring. We help startups 3x outbound pipeline in 30 days. Worth a quick call?",
      lastMessageAt: ago(now, 96),
      messageCount: 1,
      knownContact: false,
      isDirect: true,
      urgency: { level: 0, reason: "Sales pitch, safe to ignore", source: "claude" },
      draft: "Hi Alex, thanks for reaching out. Not a priority for us right now, but I'll get in touch if that changes.",
    },
    {
      // From Outlook (Microsoft 365): ranks, drafts, delegates and clears exactly like Gmail.
      id: "ms:d-meridian",
      channel: "outlook",
      url: "https://outlook.office.com/mail/",
      from: grace,
      subject: "Renewal: revised order form for 2027",
      snippet:
        "Hi, attached is the revised order form with the 40-site tier we discussed. Our procurement team needs your approval by Thursday to get it into January's budget. Could you confirm the start date too?",
      lastMessageAt: ago(now, 22),
      messageCount: 3,
      knownContact: true,
      isDirect: true,
      urgency: { level: 2, reason: "Needs approval by Thursday for January budget", source: "claude" },
      draft:
        "Hi Grace, thanks for sending this over. The 40-site tier looks right to me and I'm happy to approve it. For the start date, [date] works on our side. Shall we confirm the details on our call on [day]?",
    },
    // Rarely worth acting on: these show with a label and a one-tap Clear.
    {
      id: "d-note-to-self",
      channel: "gmail",
      from: { name: "You", email: "you.personal@gmail.com" },
      subject: "Ideas for the investor update",
      snippet: "Lead with the Halcyon pilot numbers. Mention the two new hires. Ask Tom about bridge timing.",
      lastMessageAt: ago(now, 15),
      messageCount: 1,
      knownContact: true,
      isDirect: true,
      sentToSelf: true,
    },
    {
      id: "d-booking",
      channel: "gmail",
      from: { name: "The Copper Room", email: "reservations@thecopperroom.co.uk" },
      subject: "Your reservation is confirmed",
      snippet: "Your table for 6 on Thursday at 7:30pm is confirmed. Booking reference CR-48213. To cancel or amend your booking, use the link below.",
      lastMessageAt: ago(now, 28),
      messageCount: 1,
      knownContact: false,
      isDirect: true,
    },
    {
      id: "d-signin",
      channel: "gmail",
      from: { name: "Ledgerly", email: "hello@ledgerly.app" },
      subject: "Your Ledgerly sign-in link",
      snippet: "Click the link below to sign in to Ledgerly. This link expires in 15 minutes.",
      lastMessageAt: ago(now, 6),
      messageCount: 1,
      knownContact: false,
      isDirect: true,
    },
    {
      // A one-time login code, so it never shows: proves the login-code filter works.
      id: "d-login-code",
      channel: "gmail",
      from: { name: "Ledgerly", email: "security@ledgerly.app" },
      subject: "Your Ledgerly verification code",
      snippet: "Your verification code is 482913. It expires in 10 minutes. If you didn't try to sign in, you can ignore this email.",
      lastMessageAt: ago(now, 0.2),
      messageCount: 1,
      knownContact: false,
      isDirect: true,
    },
  ];

  return { items, meetings };
}

/** Emails "you" sent that got no reply, for the Waiting on them list. */
export function demoSent(now: Date): WaitingItem[] {
  return [
    {
      id: "fu-halcyon",
      channel: "gmail",
      from: { name: "Ben Ashworth", email: "ben@halcyonhotels.co.uk" },
      subject: "Proposal: rolling out to all 12 sites",
      snippet:
        "Attached is the proposal for the full rollout. Could you confirm which sites you'd want in phase two, and whether the per-site price works for your finance team?",
      lastMessageAt: ago(now, 98),
      messageCount: 3,
      knownContact: true,
      isDirect: true,
      urgency: { level: 3, reason: "Pricing sign-off blocks the full rollout", source: "claude" },
      draft:
        "Hi Ben, I know the pilot review is tomorrow, so happy to pick up the rollout proposal there if easier. The main thing I need is which sites you'd want in phase two and whether the per-site price works for finance.",
    },
    {
      id: "fu-westbridge",
      channel: "gmail",
      from: { name: "Ravi Mehta", email: "ravi.mehta@westbridgegroup.co.uk" },
      subject: "Pilot for Westbridge pubs",
      snippet:
        "Great to meet at the Hospitality Show. Would you be open to a 30-minute call next week to see if a pilot fits your spring hiring?",
      lastMessageAt: ago(now, 196),
      messageCount: 1,
      knownContact: false,
      isDirect: true,
      urgency: { level: 2, reason: "Prospect with a spring hiring push", source: "claude" },
      draft:
        "Hi Ravi, following up on my note after the Hospitality Show. If spring hiring is on your radar, I could do [two time options] for a quick call. If the timing's wrong, no problem, just let me know.",
    },
    {
      id: "fu-reference",
      channel: "gmail",
      from: { name: "Rachel Moore", email: "rachel.moore@brightsidehotels.com" },
      subject: "Reference for Hannah Okafor",
      snippet: "Hannah has given your name as a referee. Would you be able to share a quick reference by Friday?",
      lastMessageAt: ago(now, 74),
      messageCount: 1,
      knownContact: false,
      isDirect: true,
      urgency: { level: 2, reason: "Hiring decision is waiting on it", source: "claude" },
      draft:
        "Hi Rachel, sorry to chase. We're hoping to make a decision on Hannah this week, so a few lines on her time with you by Friday would really help. A 10-minute call works too if that's easier.",
    },
    {
      // Sent from Outlook (Microsoft 365)
      id: "fu:ms:d-northgate",
      channel: "outlook",
      url: "https://outlook.office.com/mail/",
      from: { name: "Daniel Hughes", email: "d.hughes@northgatepubs.co.uk" },
      subject: "Pilot pricing for Northgate's 9 sites",
      snippet:
        "Following our call, here's the pilot pricing for all nine sites. Could you let me know whether you'd like to start in February or March?",
      lastMessageAt: ago(now, 120),
      messageCount: 2,
      knownContact: true,
      isDirect: true,
      urgency: { level: 2, reason: "Prospect deciding on a February start", source: "claude" },
      draft:
        "Hi Daniel, following up on the pilot pricing for Northgate's nine sites. If a February start is still on the cards, it would help to know this week so we can book onboarding. Happy to jump on a quick call if easier.",
    },
    {
      // A booking chase: shows with a Booking label and a one-tap Clear.
      id: "fu-hotel",
      channel: "gmail",
      from: { name: "Harbour House Hotel", email: "reservations@harbourhousehotel.co.uk" },
      subject: "Two rooms, 14 to 16 December",
      snippet: "Hi, I booked two rooms online last week but haven't had an email. Could you confirm the booking please?",
      lastMessageAt: ago(now, 80),
      messageCount: 1,
      knownContact: false,
      isDirect: true,
    },
    {
      // No ask in it, so it never shows: proves the filter works.
      id: "fu-drinks",
      channel: "gmail",
      from: { name: "Jamie Clarke", email: "jamie.clarke@gmail.com" },
      subject: "Re: Drinks Thursday",
      snippet: "Brilliant, see you there.",
      lastMessageAt: ago(now, 72),
      messageCount: 4,
      knownContact: true,
      isDirect: true,
    },
  ];
}
