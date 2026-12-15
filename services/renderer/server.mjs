import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

const PORT = Number(process.env.PORT || 80);
const HQ_MEDIA_UPLOAD_URL = process.env.HQ_MEDIA_UPLOAD_URL || "";
const HQ_MEDIA_DOWNLOAD_URL = process.env.HQ_MEDIA_DOWNLOAD_URL || (HQ_MEDIA_UPLOAD_URL ? HQ_MEDIA_UPLOAD_URL.replace(/media-upload(?:\\.js)?$/, "media-download") : "");
const POLLINATIONS_API_KEY = process.env.POLLINATIONS_API_KEY || process.env.POLLINATIONS_KEY || "";
const RENDER_SECRET = process.env.RENDER_WORKER_SECRET || "";
const ACESTEP_API_URL = (process.env.ACESTEP_API_URL || "").replace(/\/$/, "");
const ACESTEP_API_KEY = process.env.ACESTEP_API_KEY || "";
const HF_SPACE_URL = (process.env.HF_SPACE_URL || "https://ace-music-ace-step-v1-5.hf.space").replace(/\/$/, "");
const HF_TOKEN = process.env.HF_TOKEN || "";
const HF_API_NAME = process.env.HF_API_NAME || "/lambda_5";
const FFMPEG_PATH = process.env.FFMPEG_PATH || "/usr/bin/ffmpeg";
const SCENE_COUNT = 7;
const SCENE_SECONDS = 3;
const VIDEO_SECONDS = SCENE_COUNT * SCENE_SECONDS;

function json(res, status, body) {
  res.writeHead(status, {"content-type":"application/json; charset=utf-8"});
  res.end(JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", chunk => {
      data += chunk;
      if (data.length > 100_000) {
        reject(new Error("Request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try { resolve(JSON.parse(data || "{}")); }
      catch { reject(new Error("Invalid JSON")); }
    });
    req.on("error", reject);
  });
}
async function downloadScene(prompt, file) {
  const query = new URLSearchParams({width:"720",height:"1280",nologo:"true"});
  if (POLLINATIONS_API_KEY) query.set("key", POLLINATIONS_API_KEY);
  const primary = "https://gen.pollinations.ai/image/" + encodeURIComponent(prompt) + "?" + query;
  const headers = {accept:"image/*"};
  if (POLLINATIONS_API_KEY) headers.authorization = "Bearer " + POLLINATIONS_API_KEY;
  let response = await fetch(primary, {headers, signal:AbortSignal.timeout(35_000)});
  if ([401,403,404].includes(response.status)) {
    const legacy = "https://image.pollinations.ai/prompt/" + encodeURIComponent(prompt) + "?width=720&height=1280&nologo=true&model=flux";
    response = await fetch(legacy, {headers:{accept:"image/*"}, signal:AbortSignal.timeout(35_000)});
  }
  if (!response.ok) throw new Error("Scene image HTTP " + response.status);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length) throw new Error("Scene image was empty");
  await fs.writeFile(file, bytes);
  return bytes.length;
}
function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG_PATH, args, {stdio:["ignore","ignore","pipe"]});
    let stderr = "";
    child.stderr.on("data", chunk => {
      stderr += chunk.toString();
      if (stderr.length > 12_000) stderr = stderr.slice(-12_000);
    });
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve() : reject(new Error("FFmpeg exited with code " + code + ": " + stderr.slice(-3500))));
  });
}
function createDjBrief(topic) {
  const t = topic.toLowerCase();
  if (/anime|fantasy|adventure|story|episode/.test(t)) return {mood:"cinematic uplifting fantasy",genre:"orchestral electronic",bpm:112,key:"D minor",instruments:"warm strings, soft piano, atmospheric pads, gentle taiko-style percussion"};
  if (/business|money|entrepreneur|success|motivation|technology|tech|ai/.test(t)) return {mood:"confident futuristic and motivational",genre:"melodic deep house",bpm:122,key:"A minor",instruments:"deep rounded bass, crisp electronic drums, shimmering synth arpeggios, warm analog pads"};
  if (/calm|study|focus|relax/.test(t)) return {mood:"calm focused and warm",genre:"ambient lo-fi electronic",bpm:88,key:"C major",instruments:"soft keys, mellow bass, brushed percussion, airy pads"};
  return {mood:"energetic positive and modern",genre:"instrumental electronic pop",bpm:118,key:"G major",instruments:"punchy drums, melodic synths, warm bass, subtle piano"};
}
function isAudioReference(candidate) {
  if (typeof candidate !== "string" || !candidate.trim()) return false;
  const value = candidate.trim();
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      return /\.(mp3|wav|flac|ogg|m4a|aac|opus)(?:$|[?#])/i.test(url.pathname + url.search) ||
        /\/gradio_api\/file=|\/file=/i.test(url.pathname);
    } catch { return false; }
  }
  return /^\/tmp\/gradio\/.+\.(mp3|wav|flac|ogg|m4a|aac|opus)$/i.test(value) ||
    /^\/gradio_api\/file=.+\.(mp3|wav|flac|ogg|m4a|aac|opus)$/i.test(value);
}
function findAudioPath(value) {
  if (!value) return null;
  // Gradio audio outputs may be URL strings or FileData objects. Never treat
  // arbitrary prompt/description text as a path: that caused HTTP 403 on
  // strings such as "Fill the audio semantic mask...".
  if (typeof value === "string") return isAudioReference(value) ? value.trim() : null;
  if (Array.isArray(value)) {
    for (const item of value) { const found=findAudioPath(item); if(found) return found; }
    return null;
  }
  if (typeof value === "object") {
    for (const key of ["first_audio_path","audio_path","audio_url","url","path"]) {
      if (isAudioReference(value[key])) return value[key].trim();
    }
    if (Array.isArray(value.audio_paths) && value.audio_paths.length) return findAudioPath(value.audio_paths);
    for (const item of Object.values(value)) { const found=findAudioPath(item); if(found) return found; }
  }
  return null;
}
async function generateFromHuggingFace(dir, topic, brief) {
  if (!HF_TOKEN) return {file:null,status:"not-configured",reason:"HF_TOKEN is required for the ACE-Step Space"};
  // Hugging Face Spaces/ZeroGPU expects X-HF-Authorization. The Gradio
  // client uses this header so the token is applied to the Space and its quota.
  const headers = {"x-hf-authorization":"Bearer "+HF_TOKEN,accept:"application/json"};
  const description = "Original instrumental soundtrack only, no vocals or speech. "+brief.genre+", "+brief.mood+". Instruments: "+brief.instruments+". Polished mix, memorable melodic hook, clean intro and outro. Video topic: "+topic.slice(0,400);

  // The hosted HF Space is a Gradio app. Its standalone /v1/music/generate
  // API belongs to the self-hosted API server and returns HTTP 405 on this Space.
  // Discover the live Gradio parameter schema before building the positional payload.
  const infoResponse = await fetch(HF_SPACE_URL+"/gradio_api/info", {
    headers, signal:AbortSignal.timeout(15_000)
  });
  const infoText = await infoResponse.text();
  let info = {};
  try { info = infoText ? JSON.parse(infoText) : {}; } catch { throw new Error("ACE-Step Gradio API schema was not valid JSON (HTTP "+infoResponse.status+")"); }
  if (!infoResponse.ok) throw new Error("ACE-Step Gradio API schema failed: HTTP "+infoResponse.status+" "+String(info.detail || infoText).slice(0,500));

  const endpoint = info.named_endpoints?.[HF_API_NAME] || info.named_endpoints?.[HF_API_NAME.replace(/^\//,"")];
  if (!endpoint || !Array.isArray(endpoint.parameters)) {
    const available = Object.keys(info.named_endpoints || {}).join(", ") || "none listed";
    throw new Error("ACE-Step Gradio endpoint "+HF_API_NAME+" not found. Available endpoints: "+available.slice(0,700));
  }
  const normalize = value => String(value || "").toLowerCase().replace(/[^a-z0-9]/g,"");
  const values = endpoint.parameters.map(parameter => {
    const key = normalize(parameter.parameter_name || parameter.label);
    const label = normalize(parameter.label);
    const name = key || label;
    let value = parameter.parameter_default ?? null;
    if (["caption","captions","prompt","description","samplequery","tags","musicprompt"].includes(name) || ["caption","captions","prompt","description"].includes(label)) value = description;
    else if (name.includes("lyrics")) value = "[instrumental]";
    else if (name.includes("duration")) value = VIDEO_SECONDS;
    else if (name === "bpm") value = brief.bpm;
    else if (name.includes("keyscale") || name === "key") value = brief.key;
    else if (name.includes("language")) value = "unknown";
    else if (name.includes("batchsize")) value = 1;
    else if (name.includes("inferencesteps") || name === "inferstep" || name === "steps") value = 8;
    else if (name.includes("guidancescale")) value = 3;
    else if (name.includes("instrumental")) value = true;
    else if (name.includes("think") || name.includes("autogen")) value = false;
    else if (name.includes("randomseed")) value = true;
    else if (name.includes("audioformat") || name === "format") value = "mp3";
    return value;
  });

  const submit = await fetch(HF_SPACE_URL+"/gradio_api/call/"+encodeURIComponent(HF_API_NAME.replace(/^\//,"")), {
    method:"POST",
    headers:{...headers,"content-type":"application/json"},
    body:JSON.stringify({data:values}),
    signal:AbortSignal.timeout(20_000)
  });
  const submitText = await submit.text();
  let submitted = {};
  try { submitted = submitText ? JSON.parse(submitText) : {}; } catch { submitted = {raw:submitText}; }
  if (!submit.ok || !submitted.event_id) {
    const detail = submitted.detail ?? submitted.error ?? submitted.message ?? submitted.raw ?? ("HTTP "+submit.status);
    const detailText = typeof detail === "string" ? detail : JSON.stringify(detail);
    console.error("[AI_DJ_SUBMIT_RESPONSE]", JSON.stringify({status:submit.status,host:HF_SPACE_URL,endpoint:HF_API_NAME,detail:detailText?.slice(0,1200)}));
    throw new Error("ACE-Step Gradio task submission failed (HTTP "+submit.status+"): "+String(detailText || "No event ID returned").slice(0,900));
  }

  const resultResponse = await fetch(HF_SPACE_URL+"/gradio_api/call/"+encodeURIComponent(HF_API_NAME.replace(/^\//,""))+"/"+encodeURIComponent(submitted.event_id), {
    headers:{...headers,accept:"text/event-stream"},
    signal:AbortSignal.timeout(150_000)
  });
  const resultText = await resultResponse.text();
  if (!resultResponse.ok) throw new Error("ACE-Step Gradio result failed: HTTP "+resultResponse.status+" "+resultText.slice(0,700));
  const dataLine = resultText.split(/\r?\n/).filter(line=>line.startsWith("data:")).pop();
  if (!dataLine) throw new Error("ACE-Step Gradio returned no result data: "+resultText.slice(0,700));
  let resultData;
  try { resultData = JSON.parse(dataLine.slice(5).trim()); } catch { throw new Error("ACE-Step Gradio returned invalid result data"); }
  const audioPath = findAudioPath(resultData);
  if (!audioPath) throw new Error("ACE-Step completed but returned no audio file. Result: "+JSON.stringify(resultData).slice(0,700));

  let audioUrl;
  if (audioPath.startsWith("http://") || audioPath.startsWith("https://")) audioUrl = new URL(audioPath);
  else if (audioPath.startsWith("/")) audioUrl = new URL(audioPath,HF_SPACE_URL);
  else audioUrl = new URL("/gradio_api/file="+audioPath.replace(/^\/+/,""),HF_SPACE_URL);
  // File outputs may be served by a separate signed CDN host. Never forward
  // the Hugging Face token to a different origin; only authenticate requests
  // to the Space itself. If a signed URL expires/is denied, retry the Space's
  // own Gradio file route using the returned local path when available.
  const spaceOrigin = new URL(HF_SPACE_URL).origin;
  const downloadHeaders = audioUrl.origin === spaceOrigin
    ? {"x-hf-authorization":"Bearer "+HF_TOKEN}
    : {};
  let audioResponse = await fetch(audioUrl,{headers:downloadHeaders,signal:AbortSignal.timeout(30_000)});
  if (!audioResponse.ok && audioResponse.status === 403 && !audioUrl.pathname.includes("/gradio_api/file=")) {
    const pathValue = typeof resultData === "string" ? resultData : JSON.stringify(resultData);
    const match = pathValue.match(/\/tmp\/gradio\/[^"\s]+/);
    if (match) {
      const fallbackUrl = new URL("/gradio_api/file="+match[0],HF_SPACE_URL);
      audioResponse = await fetch(fallbackUrl,{headers:{"x-hf-authorization":"Bearer "+HF_TOKEN},signal:AbortSignal.timeout(30_000)});
    }
  }
  if (!audioResponse.ok) {
    const detail = (await audioResponse.text()).slice(0,500);
    console.error("[AI_DJ_AUDIO_DOWNLOAD]",JSON.stringify({status:audioResponse.status,host:audioUrl.host,path:audioUrl.pathname.slice(0,180),detail}));
    throw new Error("ACE-Step audio download failed: HTTP "+audioResponse.status+" from "+audioUrl.host+": "+detail);
  }
  const audio = Buffer.from(await audioResponse.arrayBuffer());
  if (!audio.length || audio.length>30*1024*1024) throw new Error("Generated soundtrack is empty or exceeds 30 MB");
  const audioFile = path.join(dir,"ai-dj-instrumental.mp3");
  await fs.writeFile(audioFile,audio);
  return {file:audioFile,status:"generated",genre:brief.genre,bpm:brief.bpm,model:"ACE-Step 1.5 · Hugging Face Gradio"};
}
async function generateInstrumental(dir, topic) {
  const brief=createDjBrief(topic);
  if(HF_TOKEN) return generateFromHuggingFace(dir,topic,brief);
  if (!ACESTEP_API_URL) return {file:null,status:"not-configured",reason:"Add HF_TOKEN for the free ACE-Step ZeroGPU Space, or configure a self-hosted ACESTEP_API_URL"};
  const headers = {"content-type":"application/json"};
  if (ACESTEP_API_KEY) headers.authorization = "Bearer " + ACESTEP_API_KEY;
  const submit = await fetch(ACESTEP_API_URL + "/release_task", {
    method:"POST",headers,
    body:JSON.stringify({
      task_type:"text2music",prompt:"Original instrumental soundtrack only, no vocals, no speech. " + brief.genre + ", " + brief.mood + ". Instruments: " + brief.instruments + ". Polished professional production, clear melodic hook, smooth intro and outro, suitable under a short vertical video about: " + topic.slice(0,500),
      lyrics:"[instrumental]",thinking:false,audio_duration:VIDEO_SECONDS,audio_format:"wav",bpm:brief.bpm,key_scale:brief.key,
      model:"acestep-v15-turbo",inference_steps:8,batch_size:1,use_random_seed:true
    }),
    signal:AbortSignal.timeout(20_000)
  });
  const submitted = await submit.json().catch(()=>({}));
  if (!submit.ok || submitted.code && submitted.code !== 200 || !submitted.data?.task_id) throw new Error("ACE-Step task submission failed: " + (submitted.error || submit.status));
  const taskId = submitted.data.task_id;
  let task = null;
  for (let i=0;i<10;i++) {
    await new Promise(resolve=>setTimeout(resolve,3000));
    const poll = await fetch(ACESTEP_API_URL + "/query_result", {
      method:"POST",headers,body:JSON.stringify({task_id_list:[taskId]}),signal:AbortSignal.timeout(15_000)
    });
    const polled = await poll.json().catch(()=>({}));
    if (!poll.ok || polled.code && polled.code !== 200) throw new Error("ACE-Step status check failed: " + (polled.error || poll.status));
    task = Array.isArray(polled.data) ? polled.data[0] : null;
    if (task?.status === 1) break;
    if (task?.status === 2) throw new Error("ACE-Step music generation failed");
  }
  if (task?.status !== 1) throw new Error("ACE-Step music generation timed out after 30 seconds");
  let results;
  try { results = typeof task.result === "string" ? JSON.parse(task.result) : task.result; } catch { results = []; }
  const item = Array.isArray(results) ? results.find(x=>x.status === 1 && x.file) : null;
  if (!item?.file) throw new Error("ACE-Step completed without an audio file");
  const audioUrl = new URL(item.file, ACESTEP_API_URL);
  const audioResponse = await fetch(audioUrl,{headers:ACESTEP_API_KEY?{authorization:"Bearer "+ACESTEP_API_KEY}:{},signal:AbortSignal.timeout(30_000)});
  if (!audioResponse.ok) throw new Error("ACE-Step audio download failed: " + audioResponse.status);
  const audio = Buffer.from(await audioResponse.arrayBuffer());
  if (!audio.length || audio.length > 30*1024*1024) throw new Error("Generated soundtrack is empty or exceeds 30 MB");
  const audioFile = path.join(dir,"ai-dj-instrumental.wav");
  await fs.writeFile(audioFile,audio);
  return {file:audioFile,status:"generated",genre:brief.genre,bpm:brief.bpm,model:"ACE-Step 1.5"};
}
async function createVideo(dir, images, soundtrackFile = null) {
  const listFile = path.join(dir, "scenes.txt");
  const videoFile = path.join(dir, "rapsometeddy.mp4");
  const lines = [];
  for (const image of images) {
    lines.push("file '" + image.file + "'");
    lines.push("duration " + SCENE_SECONDS);
  }
  lines.push("file '" + images[images.length - 1].file + "'");
  await fs.writeFile(listFile, lines.join("\n") + "\n", "utf8");
  await runFfmpeg([
    "-hide_banner","-loglevel","error","-y",
    "-f","concat","-safe","0","-i",listFile,
    ...(soundtrackFile ? ["-i",soundtrackFile] : []),
    "-vf","scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2,fps=30,format=yuv420p",
    ...(soundtrackFile ? ["-filter:a","volume=0.22,afade=t=in:st=0:d=0.8,afade=t=out:st="+Math.max(0,VIDEO_SECONDS-1.2)+":d=1.2","-map","0:v:0","-map","1:a:0","-c:a","aac","-b:a","128k","-shortest"] : ["-an"]),
    "-t",String(VIDEO_SECONDS),
    "-c:v","libx264","-preset","veryfast","-crf","25","-movflags","+faststart",
    videoFile
  ]);
  const stat = await fs.stat(videoFile);
  if (!stat.size) throw new Error("FFmpeg produced an empty MP4");
  if (stat.size > 49 * 1024 * 1024) throw new Error("Rendered MP4 exceeds Telegram upload safety limit");
  return {file:videoFile,bytes:stat.size};
}
async function sendTelegramVideo(chatId, file, caption) {
  if (!HQ_MEDIA_UPLOAD_URL) throw new Error("HQ_MEDIA_UPLOAD_URL is not configured");
  if (!RENDER_SECRET) throw new Error("RENDER_WORKER_SECRET is not configured");
  const video = await fs.readFile(file);
  if (video.length > 4 * 1024 * 1024) throw new Error("MP4 exceeds the secure Vercel relay limit (4 MB)");
  const response = await fetch(HQ_MEDIA_UPLOAD_URL, {
    method: "POST",
    headers: {
      "content-type": "video/mp4",
      "x-render-secret": RENDER_SECRET,
      "x-telegram-chat-id": String(chatId),
      "x-video-caption-base64": Buffer.from(caption || "", "utf8").toString("base64url")
    },
    body: video,
    signal: AbortSignal.timeout(30_000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) throw new Error("HQ Bot video delivery failed: " + (result.error || response.status));
  return result.message || {};
}
async function sendTelegramAudio(chatId, file, caption) {
  if (!HQ_MEDIA_UPLOAD_URL) throw new Error("HQ_MEDIA_UPLOAD_URL is not configured");
  if (!RENDER_SECRET) throw new Error("RENDER_WORKER_SECRET is not configured");
  const audio = await fs.readFile(file);
  if (audio.length > 10 * 1024 * 1024) throw new Error("MP3 exceeds the secure 10 MB relay limit");
  const response = await fetch(HQ_MEDIA_UPLOAD_URL, {
    method: "POST",
    headers: {
      "content-type": "audio/mpeg",
      "x-media-type": "audio",
      "x-render-secret": RENDER_SECRET,
      "x-telegram-chat-id": String(chatId),
      "x-audio-caption-base64": Buffer.from(caption || "", "utf8").toString("base64url")
    },
    body: audio,
    signal: AbortSignal.timeout(30000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok || !result.message?.fileId) throw new Error("HQ Bot MP3 delivery failed: " + (result.error || response.status));
  return result.message;
}
async function downloadTelegramAudio(fileId, dir) {
  if (!HQ_MEDIA_DOWNLOAD_URL || !RENDER_SECRET) throw new Error("HQ Bot audio download relay is not configured");
  const response = await fetch(HQ_MEDIA_DOWNLOAD_URL, {
    method: "POST",
    headers: { "x-render-secret": RENDER_SECRET, "x-telegram-file-id": String(fileId) },
    signal: AbortSignal.timeout(35000)
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error("HQ Bot audio retrieval failed: HTTP " + response.status + " " + detail);
  }
  const audio = Buffer.from(await response.arrayBuffer());
  if (!audio.length || audio.length > 10 * 1024 * 1024) throw new Error("Retrieved MP3 is empty or exceeds 10 MB");
  const file = path.join(dir, "staged-ai-dj.mp3");
  await fs.writeFile(file, audio);
  return file;
}
async function createMusicStage(body) {
  const chatId = body.telegramChatId;
  if (!chatId) throw new Error("telegramChatId is required");
  const prompt = String(body.prompt || "Rapsometeddy original instrumental").trim().slice(0, 3000);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rapsometeddy-music-"));
  try {
    const music = await generateInstrumental(dir, prompt);
    if (!music.file) throw new Error(music.reason || "AI DJ did not return an MP3");
    const stat = await fs.stat(music.file);
    if (!stat.size) throw new Error("AI DJ produced an empty MP3");
    const sent = await sendTelegramAudio(chatId, music.file, "🎵 Rapsometeddy AI DJ instrumental · " + (music.genre || "original soundtrack") + "\\nReply to this MP3 with /video <topic> to add it to your video.");
    return {ok:true,status:"music-sent",media:"mp3",audioBytes:stat.size,audioFileId:sent.fileId,telegramMessageId:sent.messageId || null,genre:music.genre || null,bpm:music.bpm || null};
  } finally {
    await fs.rm(dir,{recursive:true,force:true}).catch(()=>{});
  }
}
async function createVideoStage(body) {
  const chatId = body.telegramChatId;
  const audioFileId = body.audioFileId;
  if (!chatId) throw new Error("telegramChatId is required");
  if (!audioFileId) throw new Error("Reply to the generated MP3 with /video <topic> so the bot can attach that soundtrack");
  const prompt = String(body.prompt || "Create a cinematic Rapsometeddy AI, tech and entrepreneurship visual.").trim().slice(0, 3000);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rapsometeddy-video-"));
  const images = [];
  try {
    const audioFile = await downloadTelegramAudio(audioFileId, dir);
    for (let start=0; start<SCENE_COUNT; start+=3) {
      const batch = await Promise.all(Array.from({length:Math.min(3,SCENE_COUNT-start)}, async (_,offset) => {
        const i = start + offset;
        const file = path.join(dir, "scene-" + (i+1) + ".png");
        const scenePrompt = prompt + ". Scene " + (i+1) + " of " + SCENE_COUNT + ". Vertical 9:16 social-media visual, polished Rapsometeddy visual identity, consistent characters and art direction, no readable text.";
        const bytes = await downloadScene(scenePrompt,file);
        return {file,bytes};
      }));
      images.push(...batch);
    }
    const video = await createVideo(dir, images, audioFile);
    const sent = await sendTelegramVideo(chatId, video.file, "🎬 Rapsometeddy final video · 7 scenes · " + VIDEO_SECONDS + " seconds · AI DJ soundtrack");
    return {ok:true,status:"video-sent",media:"mp4",sceneCount:images.length,durationSeconds:VIDEO_SECONDS,videoBytes:video.bytes,audioStatus:"generated",telegramMessageId:sent.messageId || null,telegramFileId:sent.fileId || null};
  } finally {
    await fs.rm(dir,{recursive:true,force:true}).catch(()=>{});
  }
}
async function render(body) {
  const prompt = String(body.prompt || "Create a Rapsometeddy AI, tech and entrepreneurship visual.").trim().slice(0,3000);
  const chatId = body.telegramChatId;
  if (!chatId) throw new Error("telegramChatId is required");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rapsometeddy-video-"));
  const images = [];
  try {
    // Start music generation alongside scene creation to fit the existing 60-second request window.
    const musicPromise = generateInstrumental(dir,prompt).catch(error => {
      console.error("[AI_DJ_GENERATION_FAILED]",error.message);
      return {file:null,status:"failed",reason:error.message};
    });
    for (let start=0; start<SCENE_COUNT; start+=3) {
      const batch = await Promise.all(Array.from({length:Math.min(3,SCENE_COUNT-start)}, async (_,offset) => {
        const i = start + offset;
        const file = path.join(dir, "scene-" + (i+1) + ".png");
        const scenePrompt = prompt + ". Scene " + (i+1) + " of " + SCENE_COUNT + ". Vertical 9:16 social-media visual, polished Rapsometeddy visual identity, consistent characters and art direction, no readable text.";
        const bytes = await downloadScene(scenePrompt,file);
        return {file,bytes};
      }));
      images.push(...batch);
    }
    const music = await musicPromise;
    // If AI DJ is configured, never deliver a silent file while claiming the requested soundtrack is pending.
    if ((HF_TOKEN || ACESTEP_API_URL) && !music.file) {
      throw new Error("AI soundtrack generation failed; video was not sent without the requested music: " + String(music.reason || "No audio file returned").slice(0,300));
    }
    const video = await createVideo(dir,images,music.file);
    const sent = await sendTelegramVideo(chatId,video.file,"🎬 Rapsometeddy video draft · 7 scenes · " + VIDEO_SECONDS + " seconds" + (music.file ? " · original AI DJ instrumental" : " · soundtrack pending"));
    return {ok:true,status:"video-sent",media:"mp4",sceneCount:images.length,durationSeconds:VIDEO_SECONDS,videoBytes:video.bytes,audioStatus:music.status,audioGenre:music.genre || null,audioBpm:music.bpm || null,audioReason:music.reason || null,telegramMessageId:sent.messageId || null,telegramFileId:sent.fileId || null};
  } finally {
    await fs.rm(dir,{recursive:true,force:true}).catch(()=>{});
  }
}
const server = http.createServer(async (req,res) => {
  if (req.method==="GET" && req.url==="/health") return json(res,200,{ok:true,service:"rapsometeddy-video-renderer",media:"mp4",configured:{hqVideoRelay:Boolean(HQ_MEDIA_UPLOAD_URL && RENDER_SECRET),hqAudioRelay:Boolean(HQ_MEDIA_DOWNLOAD_URL && RENDER_SECRET),pollinations:Boolean(POLLINATIONS_API_KEY),aiDjConfigured:Boolean(HF_TOKEN || ACESTEP_API_URL),aiDjProvider:HF_TOKEN?"huggingface-zero-gpu":ACESTEP_API_URL?"self-hosted-ace-step":"not-configured",ffmpeg:Boolean(FFMPEG_PATH)}});
  if (req.method!=="POST" || !["/render","/music","/video"].includes(req.url)) return json(res,404,{ok:false,error:"Not found"});
  if (!RENDER_SECRET) return json(res,503,{ok:false,error:"Renderer authentication is not configured"});
  if (req.headers["x-render-secret"]!==RENDER_SECRET) return json(res,401,{ok:false,error:"Unauthorized"});
  try { const body=await readBody(req); const result=req.url==="/music" ? await createMusicStage(body) : req.url==="/video" ? await createVideoStage(body) : await render(body); return json(res,200,result); }
  catch(e) { console.error("[RENDERER]",e); return json(res,500,{ok:false,error:String(e?.message || e),code:e?.code || null}); }
});
server.listen(PORT,"0.0.0.0",()=>console.log("[RENDERER] MP4 renderer listening on "+PORT));
