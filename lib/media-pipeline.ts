import { createHash } from "node:crypto";

type RenderInput = {
  prompt: string;
  telegramChatId?: string | number;
  action?: "render" | "music" | "video";
  audioFileId?: string;
};

function err(stage:string, message:string, extra:Record<string,unknown> = {}) {
  const e = new Error(message) as Error & { stage?:string; details?:unknown };
  e.stage = stage; e.details = extra; return e;
}

export async function renderContent(input:RenderInput) {
  const action = input.action || "render";
  const traceId = createHash("sha256").update(action+":"+String(input.prompt)+":"+Date.now()+":"+Math.random()).digest("hex").slice(0,12);
  const stages:any[] = [{stage:action+"-dispatch",status:"started"}];
  const workerUrl = process.env.MEDIA_RENDERER_URL;
  if (!workerUrl) throw err(action+"-dispatch","MEDIA_RENDERER_URL service binding is missing");
  if (!input.telegramChatId) throw err(action+"-dispatch","telegramChatId is required");
  try {
    const url = new URL("/"+action,workerUrl);
    const headers:Record<string,string> = {"content-type":"application/json"};
    const renderSecret = process.env.RENDER_WORKER_SECRET;
    if (!renderSecret) throw err(action+"-dispatch","RENDER_WORKER_SECRET is missing; refusing an unauthenticated renderer request.");
    headers["x-render-secret"] = renderSecret;
    const response = await fetch(url,{
      method:"POST",
      headers,
      body:JSON.stringify({prompt:input.prompt,telegramChatId:input.telegramChatId,audioFileId:input.audioFileId}),
      signal:AbortSignal.timeout(58_000)
    });
    const raw = await response.text();
    let result:any = null; try { result = JSON.parse(raw); } catch {}
    if (!response.ok || !result?.ok) {
      const message = typeof result?.error === "string" ? result.error : result?.error?.message || raw.slice(0,1500) || "Renderer returned an error";
      stages[0]={stage:action+"-dispatch",status:"failed",error:message};
      throw err(action,message,{status:response.status,workerUrl:String(url),traceId});
    }
    stages[0]={stage:action+"-dispatch",status:"ok",media:result.media || null,telegramMessageId:result.telegramMessageId || null,sceneCount:result.sceneCount || 0,durationSeconds:result.durationSeconds || 0};
    const message = action==="music"
      ? "The AI DJ instrumental MP3 was generated and sent to Telegram. Reply to that MP3 with /video <topic> to add it to a video."
      : action==="video"
        ? "The seven-scene MP4 was assembled with your selected MP3 soundtrack and sent to Telegram."
        : "The existing video render request completed.";
    return {ok:true,traceId,status:result.status || action+"-sent",message,stages,media:result.media || action};
  } catch(e:any) {
    console.error("[MEDIA_PIPELINE]",JSON.stringify({traceId,action,stage:e.stage || action,message:e.message,details:e.details,stages}));
    throw e;
  }
}
