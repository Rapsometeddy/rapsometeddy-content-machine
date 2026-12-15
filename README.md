# Rapsometeddy Content Machine

## Media pipeline

Telegram → Vercel API → renderer service → 7 generated scene images + AI DJ instrumental → FFmpeg MP4 mix → Telegram video draft.

The renderer can create a 21-second vertical MP4 from seven generated still scenes. An optional ACE-Step 1.5 adapter supports either a self-hosted REST API or the official Hugging Face ZeroGPU Gradio Space, then FFmpeg mixes the original instrumental under the video with a low music level and fade-in/fade-out. If no ACE-Step endpoint is configured or generation fails, the video still completes silently and the returned audioStatus explains why. The bot token stays in HQ Bot. Captions/subtitles and a public media URL for Buffer remain separate work.

The pipeline is stage-aware. A scene-generation, FFmpeg, upload, or worker error is returned with its error message; it is not silently reported as a successful video.

### Environment

- `HQ_MEDIA_UPLOAD_URL` — authenticated HQ Bot endpoint that sends the finished MP4 to the requesting Telegram chat. The Telegram bot token remains stored only in HQ Bot.
- `POLLINATIONS_API_KEY` — optional if the image endpoint/account requires it.
- `ACESTEP_API_URL` — base URL of a separately hosted ACE-Step 1.5 REST API service (must expose /release_task, /query_result, and /v1/audio). Vercel does not host the music model itself.
- `ACESTEP_API_KEY` — optional bearer key if the ACE-Step service has API authentication enabled. Keep it server-side as a sensitive environment variable.
- `RENDER_WORKER_SECRET` — required shared secret used for both web-to-renderer and renderer-to-HQ Bot authentication; requests fail closed when it is missing.
- `MEDIA_RENDERER_URL` — Vercel service binding for the renderer.

### Runtime constraints

The API route has a 60-second maximum duration and currently allows up to 58 seconds for the renderer request. Seven scene requests are generated in small parallel batches, while music generation runs concurrently. Hugging Face queue waiting is bounded to 42 seconds to fit the existing 60-second API request window. Provider delays or Telegram upload delays can still cause a timeout. This is a prototype, not an unlimited background queue.

### Endpoints

- `POST /api/telegram` — legacy Telegram webhook handler (the active command webhook is HQ Bot).
- `GET /api/render` — renderer health check (reports service and configuration status, not a full render test).
- `POST /api/render` — protected direct pipeline test; requires the `x-render-secret` header matching `RENDER_WORKER_SECRET`.

Test body:
`{"prompt":"Create a cinematic Rapsometeddy AI/business short","telegramChatId":"YOUR_TELEGRAM_CHAT_ID"}`

Do not put bot tokens or other secrets in request bodies, browser code, or public repositories.


### AI DJ / Producer

The soundtrack director selects an instrumental brief from the video topic (cinematic fantasy, melodic deep house, ambient lo-fi, or modern electronic pop), with a target tempo and key. ACE-Step 1.5 is called through the official Hugging Face Gradio queue API in instrumental-only mode for a 21-second WAV. The adapter discovers the published `/lambda_5` schema at runtime, submits to the queue, reads the completed result, downloads the generated audio, and FFmpeg mixes it at 22% volume with short fades before AAC encoding.

**Important deployment dependency:** `HF_TOKEN` must be configured in Vercel before the Hugging Face adapter can generate music. Hugging Face documents a 5-minute daily ZeroGPU allowance for free accounts; queue availability and generation speed are not guaranteed. The renderer preserves the silent-video fallback if the Space is unavailable or the quota is exhausted. No paid music API is used by this adapter.
