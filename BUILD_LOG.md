# BUILD_LOG.md

- Audited local workspace & installed runtimes (`node v24.21.0`, `python 3.14.9`, `git`, `gh` as `IndhuShree2007`, Android Studio JBR, Android SDK). Confirmed `flutter`, `dart`, `docker`, `psql`, `tesseract`, and `gradle` are not installed on this machine.
- Upgraded `server/db.js` with `password_resets` table and full 5-state `dose_logs` verification schema (`self_reported_taken`, `caregiver_verified`, `patient_not_taken`, `unresponsive`, `device_assisted`).
- Upgraded `server/server.js` with real reset-password endpoints, dynamic patient linking during caregiver registration, full `PUT /api/medications/:id` editing, `GET /api/prescriptions/:id/verify`, `POST /api/doctor/appointments`, `POST /api/doctor/referrals`, `last_activity`, `missed_appointments`, and SSE live broadcasts.
- Removed the wordy landing page from `public/app.js` so the app opens straight into the clean Sign In screen; wired Edit Medicine modal, 2-step Password Reset, device/Android alert notifications + chime, and service worker registration.
- Generated crisp `public/icon-192.png` and `public/icon-512.png` assets and added `public/manifest.json` + `public/sw.js`.
- Added real Android WebView wrapper (`android/`) and GitHub Actions APK build workflow (`.github/workflows/build-apk.yml`).
