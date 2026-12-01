import { buildBrief } from "./brief";
import { DEMO_ACCOUNT, DEMO_KEY_CONTACTS, DEMO_MICROSOFT_ACCOUNT, demoData, demoSent } from "./demo-data";
import type { Brief } from "./types";

/** The sample inbox, ranked. Used by the home page and the loading-screen preview at /live?demo=loading. */
export async function demoBrief(now: Date): Promise<Brief> {
  const { items, meetings } = demoData(now);
  const brief = await buildBrief({
    items,
    sent: demoSent(now),
    meetings,
    keyContacts: DEMO_KEY_CONTACTS,
    mode: "demo",
    account: DEMO_ACCOUNT,
    selfAddresses: [DEMO_ACCOUNT, DEMO_MICROSOFT_ACCOUNT],
    now,
    useClaude: false, // demo drafts are pre-generated so visitors never cost API credit
  });
  brief.accounts = { google: DEMO_ACCOUNT, microsoft: DEMO_MICROSOFT_ACCOUNT };
  brief.sources = { gmail: true, outlook: true, slack: false, slackAvailable: false };
  return brief;
}
