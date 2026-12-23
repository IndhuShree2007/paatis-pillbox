# Paati's Pillbox — CareTrail (Sprintathon H-II)

Full-stack, real-time medication adherence and caregiver verification app with **SQLite persistence (14 tables)**, **Server-Sent Events (SSE) live sync**, **honest 5-state verification**, **installable mobile PWA**, and an **Android APK wrapper** built automatically via GitHub Actions.

## Quick Start (Laptop & Mobile on Same WiFi)
1. Double-click **`start_paatis_pillbox.bat`** (or run `node server/server.js`).
2. Laptop opens **`http://localhost:3000`** directly to the Sign In screen.
3. Teammates on the same WiFi open the **`http://192.168.x.x:3000`** address printed in the black console window.

## Demo Accounts (Made-Up Data Only)
| Role | Email | Password |
|---|---|---|
| **Caregiver (Meena, Chennai)** | `meena@pillbox.in` | `Family@123` |
| **Patient (Paati, Madurai)** | `paati@pillbox.in` | `Paati@123` |
| **ASHA Worker (Rani, Ward 12)** | `rani@pillbox.in` | `Asha@123` |
| **Doctor (Dr. Kavitha)** | `dr.kavitha@pillbox.in` | `Doctor@123` *(consent code: `518294`)* |
| **Pharmacy (Sri Madurai)** | `pharmacy@pillbox.in` | `Pharma@123` *(consent code: `642807`)* |

## Download the Android APK (Built Automatically by GitHub Actions)
1. Open the **Actions** tab on GitHub for this repo.
2. Open the latest **Build Android APK** run.
3. Download **`PaatisPillbox-debug-apk`** and install it on your Android phone!
4. Tap the small **`URL`** button at the bottom-left inside the app to enter your laptop WiFi address (`http://192.168.x.x:3000`) or Render cloud URL (`https://...onrender.com`).

## Optional Live OCR
Copy `.env.example` to `.env` and add `GEMINI_API_KEY=your_key_here`.

## Honest Engineering Status
See [`PROJECT_STATUS.md`](PROJECT_STATUS.md), [`TASK_CHECKLIST.md`](TASK_CHECKLIST.md), [`BUILD_LOG.md`](BUILD_LOG.md), and [`KNOWN_ISSUES.md`](KNOWN_ISSUES.md).
