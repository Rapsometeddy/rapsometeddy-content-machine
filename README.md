# Rapsometeddy Content Machine

## Media pipeline

Telegram → Vercel API → renderer service → 7 generated scene images → FFmpeg MP4 slideshow → Telegram video draft.

The current renderer creates a **silent 21-second vertical MP4** from seven generated still scenes and relays it through the authenticated HQ Bot upload endpoint to the requesting Telegram chat. The bot token stays in HQ Bot. It does not yet add a soundtrack, captions/subtitles, or provide a public media URL for Buffer or other distribution services. Those are separate integration steps and must be tested before describing the full publishing pipeline as ready.

The pipeline is stage-aware. A scene-generation, FFmpeg, upload, or worker error is returned with its error message; it is not silently reported as a successful video.

### Environment

- `HQ_MEDIA_UPLOAD_URL` — authenticated HQ Bot endpoint that sends the finished MP4 to the requesting Telegram chat. The Telegram bot token remains stored only in HQ Bot.
- `POLLINATIONS_API_KEY` — optional if the image endpoint/account requires it.
- `RENDER_WORKER_SECRET` — required shared secret used for both web-to-renderer and renderer-to-HQ Bot authentication; requests fail closed when it is missing.
- `MEDIA_RENDERER_URL` — Vercel service binding for the renderer.

### Runtime constraints

The API route has a 60-second maximum duration and currently allows up to 58 seconds for the renderer request. Seven scene requests are generated in small parallel batches to reduce waiting time, but provider delays or Telegram upload delays can still cause a timeout. This is a prototype, not an unlimited background queue.

### Endpoints

- `POST /api/telegram` — legacy Telegram webhook handler (the active command webhook is HQ Bot).
- `GET /api/render` — renderer health check (reports service and configuration status, not a full render test).
- `POST /api/render` — protected direct pipeline test; requires the `x-render-secret` header matching `RENDER_WORKER_SECRET`.

Test body:
`{"prompt":"Create a cinematic Rapsometeddy AI/business short","telegramChatId":"YOUR_TELEGRAM_CHAT_ID"}`

Do not put bot tokens or other secrets in request bodies, browser code, or public repositories.
