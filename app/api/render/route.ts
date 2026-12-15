import { NextRequest, NextResponse } from "next/server";
import { renderContent } from "../../../lib/media-pipeline";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

export async function GET() {
  const workerUrl = process.env.MEDIA_RENDERER_URL;
  if (!workerUrl) return NextResponse.json({ok:false,error:"Renderer service binding is missing"},{status:503});
  try {
    const response = await fetch(new URL("/health",workerUrl),{signal:AbortSignal.timeout(5000),cache:"no-store"});
    const health = await response.json();
    return NextResponse.json({ok:response.ok && health.ok===true,renderer:health},{status:response.ok?200:503});
  } catch (error) {
    return NextResponse.json({ok:false,error:"Renderer health check failed"},{status:503});
  }
}

export async function POST(req: NextRequest) {
  const startedAt = Date.now();
  const expected = process.env.RENDER_WORKER_SECRET;
  if (!expected || req.headers.get("x-render-secret") !== expected) {
    return NextResponse.json({ok:false,error:"Unauthorized"},{status:401});
  }
  try {
    const body = await req.json();
    const result = await renderContent({
      prompt: String(body.prompt || "Create a short motivational tech/business video for Rapsometeddy"),
      telegramChatId: body.telegramChatId ?? body.chatId,
      action: body.action === "music" || body.action === "video" ? body.action : "render",
      audioFileId: typeof body.audioFileId === "string" ? body.audioFileId : undefined
    });
    return NextResponse.json({ ok: true, elapsedMs: Date.now()-startedAt, ...result });
  } catch (error) {
    const e = error as Error & { code?: string; cause?: unknown };
    console.error("[MEDIA_PIPELINE_FATAL]", {
      message:e.message, code:e.code, cause:e.cause, elapsedMs:Date.now()-startedAt
    });
    return NextResponse.json({
      ok:false,
      error:{stage:"pipeline", name:e.name, message:e.message, code:e.code || null},
      elapsedMs:Date.now()-startedAt
    },{status:500});
  }
}
