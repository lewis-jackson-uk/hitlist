import type { Brief, WaitingItem } from "./types";

/** Where to open drafts and links for an item: Outlook items in your Microsoft account, others in Google. */
export interface Mailbox {
  account?: string;
  mailer: "gmail" | "outlook";
}

export function mailboxFor(brief: Brief, item: WaitingItem): Mailbox {
  if (brief.mode !== "live") return { mailer: item.channel === "outlook" ? "outlook" : "gmail" };
  const google = brief.accounts?.google ?? (brief.accounts ? undefined : brief.account);
  const microsoft = brief.accounts?.microsoft;
  if (item.channel === "outlook") return { account: microsoft, mailer: "outlook" };
  if (item.channel === "gmail" || google || !microsoft) return { account: google, mailer: "gmail" };
  return { account: microsoft, mailer: "outlook" }; // Slack with only Outlook connected
}
