import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { microsoftAuthUrl, microsoftConfigured } from "@/lib/microsoft";
import { getSession } from "@/lib/session";

/** Start Microsoft sign-in (Outlook.com, Hotmail or Microsoft 365). Works alongside Gmail or on its own. */
export async function GET(req: Request) {
  if (!microsoftConfigured()) {
    return NextResponse.redirect(new URL("/?error=outlook_not_configured", req.url));
  }
  const session = await getSession();
  session.msState = randomBytes(16).toString("hex");
  await session.save();
  return NextResponse.redirect(microsoftAuthUrl(session.msState));
}
