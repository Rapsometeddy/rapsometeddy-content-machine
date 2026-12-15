import { createHash } from "node:crypto";

type RenderInput = { prompt: string; telegramChatId?: string | number; };

function err(stage:string, message:string, extra:Record<string,unknown> = {}) {
  const e = new Error(message) as Error & { stage?:string; details?:unknown };
  e.stage = stage; e.details = extra; return e;
}

export async function renderContent(input:RenderInput) {
  const traceId = createHash("sha256").update(String(input.prompt)+":"+Date.now()+":"+Math.random()).digest("hex").slice(0,12);
  const stages:any[] = [{stage:"renderer-dispatch",status:"started"}];
  const workerUrl = process.env.MEDIA_RENDERER_URL;
  if (!workerUrl) throw err("renderer-dispatch","MEDIA_RENDERER_URL service binding is missing",{hint:"Set MEDIA_RENDERER_URL to the MP4 renderer service."});
  if (!input.telegramChatId) throw err("renderer-dispatch","telegramChatId is required");
  try {
    const url = new URL("/render",workerUrl);
    const headers:Record<string,string> = {"content-type":"application/json"};
    const renderSecret = process.env.RENDER_WORKER_SECRET;
    if (!renderSecret) throw err("renderer-dispatch","RENDER_WORKER_SECRET is missing; refusing an unauthenticated renderer request.");
    headers["x-render-secret"] = renderSecret;
    const response = await fetch(url,{method:"POST",headers,body:JSON.stringify({prompt:input.prompt,telegramChatId:input.telegramChatId}),signal:AbortSignal.timeout(58_000)});
    const raw = await response.text();
    let result:any = null; try { result = JSON.parse(raw); } catch {}
    if (!response.ok || !result?.ok) {
      stages[0]={stage:"renderer-dispatch",status:"failed",error:{stage:"renderer",message:result?.error || raw.slice(0,1500) || "Renderer returned an error",code:result?.code || null}};
      throw err("renderer",result?.error || raw.slice(0,1500) || "Renderer returned an error",{status:response.status,workerUrl:String(url),traceId});
    }
    stages[0]={stage:"renderer-dispatch",status:"ok",renderer:"mp4",sceneCount:result.sceneCount || 0,durationSeconds:result.durationSeconds || 0,videoBytes:result.videoBytes || 0,audioStatus:result.audioStatus || "unknown",audioGenre:result.audioGenre || null,audioBpm:result.audioBpm || null,telegramMessageId:result.telegramMessageId || null,telegramFileId:result.telegramFileId || null};
    const hasMusic = result.audioStatus === "generated";
    return {ok:true,traceId,status:"video-sent",audioStatus:result.audioStatus || "unknown",audioGenre:result.audioGenre || null,message:hasMusic ? "A rendered MP4 video draft with an original AI DJ instrumental was sent to Telegram." : "A rendered MP4 video draft was sent to Telegram; its AI soundtrack is pending configuration or generation.",stages,media:"mp4"};
  } catch(e:any) {
    console.error("[MEDIA_PIPELINE]",JSON.stringify({traceId,stage:e.stage || "renderer",message:e.message,details:e.details,stages}));
    throw e;
  }
}
