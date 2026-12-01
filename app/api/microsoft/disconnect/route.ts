import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";

/**
 * Forget the Microsoft account. Microsoft has no endpoint for an app to revoke its own refresh token,
 * so HitList deletes it; you can also remove HitList's access at myaccount.microsoft.com (personal)
 * or myapps.microsoft.com (work or school).
 */
export async function POST(req: Request) {
  const session = await getSession();
  session.microsoft = undefined;
  await session.save();
  return NextResponse.redirect(new URL("/live", req.url), { status: 303 });
}
