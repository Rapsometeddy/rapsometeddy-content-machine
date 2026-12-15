# Rapsometeddy Content Machine

## Media pipeline

Telegram → Vercel API → renderer service → 7 generated scene images → FFmpeg MP4 slideshow → Telegram video draft.

The current renderer creates a **silent 21-second vertical MP4** from seven generated still scenes and sends the video draft back to the Telegram chat. It does not yet add a soundtrack, captions/subtitles, or provide a public media URL for Buffer or other distribution services. Those are separate integration steps and must be tested before describing the full publishing pipeline as ready.

The pipeline is stage-aware. A scene-generation, FFmpeg, upload, or worker error is returned with its error message; it is not silently reported as a successful video.

### Environment

- `BOT_TOKEN` — Telegram bot token, configured only on the renderer service.
- `POLLINATIONS_API_KEY` — optional if the image endpoint/account requires it.
- `RENDER_WORKER_SECRET` — optional shared secret used to authenticate the web app to the renderer.
- `MEDIA_RENDERER_URL` — Vercel service binding for the renderer.

### Runtime constraints

The API route has a 60-second maximum duration and currently allows up to 58 seconds for the renderer request. Seven scene requests are generated in small parallel batches to reduce waiting time, but provider delays or Telegram upload delays can still cause a timeout. This is a prototype, not an unlimited background queue.

### Endpoints

- `POST /api/telegram` — Telegram webhook.
- `POST /api/render` — direct pipeline test.

Test body:
`{"prompt":"Create a cinematic Rapsometeddy AI/business short","telegramChatId":"YOUR_TELEGRAM_CHAT_ID"}`

Do not put bot tokens or other secrets in request bodies, browser code, or public repositories.
