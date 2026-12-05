import { ORCHESTRA_PASS } from "@/lib/config";
import { store } from "@/lib/store";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);

  if (body?.pass !== ORCHESTRA_PASS) {
    return NextResponse.json({ error: "Invalid password" }, { status: 401 });
  }

  await store.reset();
  return NextResponse.json({ ok: true, serverNow: Date.now() });
}
