import { NextResponse } from "next/server";
import { exchangeCode } from "@/lib/microsoft";
import { getSession } from "@/lib/session";
import { graphClient } from "@/lib/sources/graph";

interface GraphMe {
  displayName?: string | null;
  mail?: string | null;
  userPrincipalName?: string | null;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const session = await getSession();

  // Cancelled at Microsoft's consent screen, or the state doesn't match the one we set.
  if (!code || !state || state !== session.msState) {
    session.msState = undefined;
    await session.save();
    return NextResponse.redirect(new URL("/?error=outlook_failed", req.url));
  }

  try {
    const tokens = await exchangeCode(code);
    const me = await graphClient(tokens.access_token!)<GraphMe>("/me", { $select: "displayName,mail,userPrincipalName" });
    // Personal accounts often have no `mail`; their sign-in name is the address.
    const email = (me.mail || me.userPrincipalName || "").toLowerCase();
    if (!email) throw new Error("Microsoft didn't return an email address for this account");

    session.msState = undefined;
    session.microsoft = { email, name: me.displayName ?? undefined, tokens };
    await session.save();
    return NextResponse.redirect(new URL("/live", req.url));
  } catch (err) {
    console.error("Microsoft sign-in failed:", err instanceof Error ? err.message : err);
    session.msState = undefined;
    await session.save();
    return NextResponse.redirect(new URL("/?error=outlook_failed", req.url));
  }
}
