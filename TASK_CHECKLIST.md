# TASK_CHECKLIST.md

- [x] Remove verbose landing page (opens directly to Sign In)
- [x] H-II: Meena sets up, edits, and deletes medicines & exact `HH:MM` times (SQLite persisted)
- [x] H-II: Paati single-tap `Taken`, `Not Taken` (with reason), `Need Help`, snooze 15m
- [x] H-II: Honest 5-state adherence verification (`self_reported_taken`, `caregiver_verified`, `patient_not_taken`, `unresponsive`, `device_assisted`)
- [x] H-II: Real 30-minute overdue escalation scheduler + live SSE push + device/Android notification chime
- [x] H-II: Weekly %, 7-day bar chart, 4-week rolling trend & per-tablet % analytics
- [x] Real password reset flow (`password_resets` table with 6-digit expiring code)
- [x] Caregiver & patient registration onboarding with SQLite linking
- [x] Prescription OCR upload, unclear-field highlighting, human confirmation & original document archive
- [x] Voice as a Vital Sign live Web Audio API recording + baseline comparison + trend chart
- [x] Doctor Workbench: High-Risk Inbox, consent-gated 30s brief, Duplicate MRI/CT/Lab Guard, Allergy override gate, SHA-256 signed e-Rx verification, Break-Glass ER
- [x] ASHA Ward Queue: BP/Sugar red flags, referrals, visit notes
- [x] Pharmacy DPDP Portal: medicines-only view (blocks MRI `403`)
- [x] PWA icons (`icon-192.png`, `icon-512.png`), `manifest.json`, `sw.js`
- [x] Android WebView wrapper project (`android/`) with native `AndroidBridge.notify`
- [x] GitHub Actions workflow to build `PaatisPillbox-debug-apk`
- [ ] Optional future migration (requires local install): Flutter + Dart + PostgreSQL + Prisma + Docker + Tesseract (`eng`/`tam`/`hin`)
