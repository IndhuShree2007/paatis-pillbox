# PROJECT_STATUS.md — Paati's Pillbox (CareTrail)

- **Active Working App:** Full-stack Node.js + built-in SQLite (`node:sqlite`, 14 normalized tables) + real-time Server-Sent Events (`/api/events`) + responsive installable PWA + Android WebView APK wrapper project + GitHub Actions APK build workflow.
- **Official Sprintathon H-II Status:** ALL 4 core requirements built, database-persisted, and E2E tested.
- **First verbose landing page:** REMOVED — app opens directly into the clean Sign In screen.
- **Environment Audit (Honest):**
  - Available locally: Node.js `v24.21.0`, Python `3.14.9`, Git `2.55`, Android SDK (`build-tools 36.0.0`, `android-37.0`), Android Studio JBR (`Java 25`), `gh` connected as `IndhuShree2007`.
  - Not installed locally: Flutter, Dart, Docker, PostgreSQL (`psql`), Tesseract OCR, standalone Gradle.
  - Because standalone Gradle is not installed locally, the Android APK is compiled automatically in the cloud via `.github/workflows/build-apk.yml` on GitHub Actions!
