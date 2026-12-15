# Rapsometeddy Content Machine

## Media pipeline

Telegram → HQ Bot → AI DJ MP3 stage → Telegram audio file → 7 generated scenes → FFmpeg audio/video merge → Telegram MP4 draft.

The renderer supports three independent actions: `POST /music` generates an original instrumental MP3 and sends it to Telegram; `POST /video` takes the Telegram audio `file_id`, generates seven still scenes, retrieves the MP3 through the authenticated HQ Bot relay, and merges both with FFmpeg into a 21-second vertical MP4; `POST /render` remains available as the legacy all-in-one flow. This means an MP3 can be generated and kept even if video production later fails. The Telegram bot token stays only in HQ Bot. Captions/subtitles and a public media URL for Buffer remain separate work.

The pipeline is stage-aware. A scene-generation, FFmpeg, upload, or worker error is returned with its error message; it is not silently reported as a successful video.

### Environment

- `HQ_MEDIA_UPLOAD_URL` — authenticated HQ Bot endpoint that sends the MP3 or finished MP4 to the requesting Telegram chat. The Telegram bot token remains stored only in HQ Bot.\n- `HQ_MEDIA_DOWNLOAD_URL` — optional authenticated HQ Bot endpoint used to retrieve a previously delivered Telegram MP3 by `file_id`; defaults to the matching `/api/media-download` route.
- `POLLINATIONS_API_KEY` — optional if the image endpoint/account requires it.
- `ACESTEP_API_URL` — base URL of a separately hosted ACE-Step 1.5 REST API service (must expose /release_task, /query_result, and /v1/audio). Vercel does not host the music model itself.
- `ACESTEP_API_KEY` — optional bearer key if the ACE-Step service has API authentication enabled. Keep it server-side as a sensitive environment variable.
- `RENDER_WORKER_SECRET` — required shared secret used for both web-to-renderer and renderer-to-HQ Bot authentication; requests fail closed when it is missing.
- `MEDIA_RENDERER_URL` — Vercel service binding for the renderer.

### Runtime constraints

The API route has a 60-second maximum duration. Each stage is a separate request; Hugging Face generation and scene providers can still time out or be rate-limited. Telegram acts as the temporary hand-off store for the MP3, so the audio survives between separate Vercel requests without requiring the inactive Supabase project. This is a prototype, not an unlimited background queue.

### Endpoints

- `POST /api/telegram` — legacy Telegram webhook handler (the active command webhook is HQ Bot).
- `GET /api/render` — renderer health check (reports service and configuration status, not a full render test).
- `POST /api/render` — protected direct pipeline test; requires the `x-render-secret` header matching `RENDER_WORKER_SECRET`.

Test body:
`{"prompt":"Create a cinematic Rapsometeddy AI/business short","telegramChatId":"YOUR_TELEGRAM_CHAT_ID"}`

Do not put bot tokens or other secrets in request bodies, browser code, or public repositories.


### AI DJ / Producer

The soundtrack director selects an instrumental brief from the topic (cinematic fantasy, melodic deep house, ambient lo-fi, or modern electronic pop), with a target tempo and key. ACE-Step 1.5 is called through the official Hugging Face Gradio queue API in instrumental-only mode. The `/music` action sends the generated MP3 to Telegram. To create the final video, reply directly to that MP3 in Telegram with `/video <topic>`; HQ Bot passes the Telegram file ID to the renderer, which retrieves it through the authenticated media-download relay and FFmpeg mixes it into the MP4.

**Important deployment dependency:** `HF_TOKEN` must be configured in Vercel before the Hugging Face adapter can generate music. Hugging Face documents a 5-minute daily ZeroGPU allowance for free accounts; queue availability and generation speed are not guaranteed. If the Space is unavailable or the quota is exhausted, the MP3 stage reports a failure and does not claim an audio file was created. The video stage can be retried independently when a valid MP3 is available. No paid music API is used by this adapter.
