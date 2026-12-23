# KNOWN_ISSUES.md

1. **Local APK compilation:** Standalone `gradle` and Flutter SDK are not installed on this laptop. The included `.github/workflows/build-apk.yml` workflow builds `PaatisPillbox-debug-apk` automatically on GitHub Actions upon every push to `main`.
2. **PostgreSQL / Prisma / Docker / Tesseract:** Not installed in this environment. The current working backend uses Node.js 24 built-in SQLite (`node:sqlite`, zero install, full ACID relational persistence across restarts) and supports optional Gemini 2.5 Flash OCR via `GEMINI_API_KEY` in `.env` (with safe fallback when unset).
3. **Background OS push when app is completely closed:** Real-time alerts work live over SSE while open (plus native Android notification via `AndroidBridge.notify`). True background push when the Android process is killed requires Firebase Cloud Messaging (FCM) or an SMS/WhatsApp provider (e.g., Twilio/DLT).
4. **Device TTS voices:** Tamil (`ta-IN`) and Hindi (`hi-IN`) speech quality depends on the voices installed on the user's phone or browser.
5. **Doctor license verification:** New doctor/pharmacy accounts start as `pending_verification`; live NMC/HPR registry API verification requires government credentials.
