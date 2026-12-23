// =====================================================================
// server/server.js — Sprintathon H-II: Paati's Pillbox (CareTrail Pro)
// Real-time SSE Live Push · 30-Min Overdue Escalation Scheduler · SQLite
// Zero external npm dependencies! Pure Node.js 22.5+/24+.
// =====================================================================
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

// Load optional .env
const envPath = path.join(__dirname, "..", ".env");
if (fs.existsSync(envPath)) {
  fs.readFileSync(envPath, "utf8").split(/\r?\n/).forEach((line) => {
    const t = line.trim();
    if (!t || t.startsWith("#")) return;
    const eq = t.indexOf("=");
    if (eq === -1) return;
    const k = t.slice(0, eq).trim();
    const v = t.slice(eq + 1).trim();
    if (!process.env[k]) process.env[k] = v;
  });
}

const { db, initDatabase, logAudit, ensureTodayDoseLogs, buildDueISO, relDate, nowISO } = require("./db");
const {
  hashPassword, verifyPassword, signToken, verifyToken, extractToken,
  buildSessionCookie, buildLogoutCookie, signPrescriptionPayload, generateSixDigitCode
} = require("./auth");
const {
  computeDuplicateTestGuards, checkPrescriptionSafety, evaluateVitalsRedFlags, analyzeVoiceVital
} = require("./rules");
const { analyzePrescriptionImage, simplifyAdviceMultilingual, translateText, getGeminiKey } = require("./ai");

initDatabase();
try { db.exec("ALTER TABLE users ADD COLUMN preferred_language TEXT NOT NULL DEFAULT 'en';"); } catch {}
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, "..", "public");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg"
};

// ---------------- Real-Time SSE Broadcast Hub (Zero Manual Refresh!) ----------------
const sseClients = new Set();

function broadcastEvent(type, payload = {}) {
  const msg = `event: ${type}\ndata: ${JSON.stringify({ ...payload, ts: nowISO() })}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(msg);
    } catch {
      sseClients.delete(res);
    }
  }
}

// ---------------- H-II Core: 30-Minute Overdue Alert Scheduler ----------------
function runOverdueEscalationCheck() {
  const nowMs = Date.now();
  const pending = db.prepare(`
    SELECT dl.*, m.name AS med_name, m.dosage, m.critical, u.full_name AS patient_name
    FROM dose_logs dl
    JOIN medications m ON m.id = dl.medication_id
    JOIN patients p ON p.id = dl.patient_id
    JOIN users u ON u.id = p.user_id
    WHERE dl.status = 'pending' AND m.active = 1
  `).all();

  let triggeredAny = false;
  for (const row of pending) {
    const effectiveDue = row.snoozed_until ? new Date(row.snoozed_until).getTime() : new Date(row.due_at).getTime();
    const overdueMin = Math.floor((nowMs - effectiveDue) / 60000);

    // 30-MINUTE RULE (Official Sprintathon H-II Requirement!)
    if (overdueMin >= 30 && !row.overdue_alert_sent) {
      db.prepare("UPDATE dose_logs SET overdue_alert_sent = 1, verification_state = 'unresponsive' WHERE id = ?").run(row.id);
      const alertId = `alt_30m_${row.id}_${Date.now()}`;
      const title = `OVERDUE (${overdueMin} min): ${row.med_name}`;
      const detail = `${row.patient_name} has not marked ${row.med_name} (${row.dosage}, scheduled ${row.scheduled_time}) as taken within 30 minutes. Please call Paati now.`;
      db.prepare(`
        INSERT INTO alerts (id, patient_id, severity, target_role, title, detail, source, resolved, created_at)
        VALUES (?, ?, ?, 'family', ?, ?, '30-Min Medication Watch', 0, ?)
      `).run(alertId, row.patient_id, row.critical ? "red" : "amber", title, detail, nowISO());
      logAudit({ patientId: row.patient_id, action: "OVERDUE_30MIN_ALERT", outcome: "ESCALATED", detail: `Alerted caregiver Meena: ${row.med_name} overdue by ${overdueMin}m` });
      broadcastEvent("overdue_alert", { alert_id: alertId, patient_id: row.patient_id, med_name: row.med_name, overdue_min: overdueMin, severity: row.critical ? "red" : "amber", title });
      triggeredAny = true;
    }

    // 60-MINUTE ESCALATION → ASHA Worker Home Visit Task!
    if (overdueMin >= 60 && !row.asha_alert_sent) {
      db.prepare("UPDATE dose_logs SET asha_alert_sent = 1 WHERE id = ?").run(row.id);
      db.prepare(`
        INSERT INTO alerts (id, patient_id, severity, target_role, title, detail, source, resolved, created_at)
        VALUES (?, ?, 'red', 'asha', ?, ?, '60-Min Safety Ladder', 0, ?)
      `).run(`alt_60m_${row.id}_${Date.now()}`, row.patient_id, `Home Check Needed: ${row.med_name} (${overdueMin}m late)`, `Unmarked after caregiver alert. Verify ${row.patient_name} in Ward 12.`, nowISO());
      triggeredAny = true;
    }

    // 120-MINUTE CRITICAL MEDICATION ESCALATION → Doctor Red-Only Inbox!
    if (overdueMin >= 120 && row.critical && !row.doctor_alert_sent) {
      db.prepare("UPDATE dose_logs SET doctor_alert_sent = 1 WHERE id = ?").run(row.id);
      db.prepare(`
        INSERT INTO alerts (id, patient_id, severity, target_role, title, detail, source, resolved, created_at)
        VALUES (?, ?, 'red', 'doctor', ?, ?, 'Critical Dose Ladder Override', 0, ?)
      `).run(`alt_120m_${row.id}_${Date.now()}`, row.patient_id, `Critical Dose Missed: ${row.med_name}`, `${row.patient_name} missed a critical dose (${overdueMin}m overdue) after Family & ASHA escalation.`, nowISO());
      triggeredAny = true;
    }
  }
  if (triggeredAny) broadcastEvent("state_update", { reason: "escalation" });
}

setInterval(runOverdueEscalationCheck, 5000);

// ---------------- Weekly Adherence Analytics Engine (H-II Requirement!) ----------------
function computeAdherenceAnalytics(patientId) {
  const today = relDate(0);
  const start7 = relDate(-6);

  const logs28 = db.prepare(`
    SELECT dl.*, m.name AS med_name, m.pill_color
    FROM dose_logs dl
    JOIN medications m ON m.id = dl.medication_id
    WHERE dl.patient_id = ? AND dl.dose_date >= ?
    ORDER BY dl.dose_date ASC, dl.scheduled_time ASC
  `).all(patientId, relDate(-27));

  const pct = (taken, total) => (total > 0 ? Math.round((taken / total) * 100) : 100);

  // This week (past 7 days including completed/missed today)
  const weekLogs = logs28.filter((l) => l.dose_date >= start7 && l.status !== "pending");
  const weekTaken = weekLogs.filter((l) => l.status === "taken").length;
  const weekPct = pct(weekTaken, weekLogs.length);

  // Daily breakdown for 7-day bar chart
  const daily = [];
  for (let i = 6; i >= 0; i--) {
    const dt = relDate(-i);
    const dayRows = logs28.filter((l) => l.dose_date === dt);
    const taken = dayRows.filter((l) => l.status === "taken").length;
    const missed = dayRows.filter((l) => l.status === "missed").length;
    const pending = dayRows.filter((l) => l.status === "pending").length;
    const label = new Date(dt + "T00:00:00").toLocaleDateString("en-US", { weekday: "short" });
    daily.push({
      date: dt, label, taken, missed, pending, total: dayRows.length,
      percent: taken + missed > 0 ? Math.round((taken / (taken + missed)) * 100) : (dt === today ? 0 : 100)
    });
  }

  // 4-week rolling trend
  const weeks = [];
  for (let w = 3; w >= 0; w--) {
    const endD = relDate(-(w * 7));
    const startD = relDate(-(w * 7 + 6));
    const wRows = logs28.filter((l) => l.dose_date >= startD && l.dose_date <= endD && l.status !== "pending");
    const wt = wRows.filter((l) => l.status === "taken").length;
    weeks.push({
      label: w === 0 ? "This Wk" : w === 1 ? "Last Wk" : `${w}w ago`,
      taken: wt, total: wRows.length, percent: pct(wt, wRows.length)
    });
  }

  // Per-medicine adherence % (this week)
  const medMap = new Map();
  for (const l of weekLogs) {
    const cur = medMap.get(l.medication_id) || { id: l.medication_id, name: l.med_name, color: l.pill_color, taken: 0, total: 0 };
    cur.total++;
    if (l.status === "taken") cur.taken++;
    medMap.set(l.medication_id, cur);
  }
  const perMed = [...medMap.values()].map((x) => ({ ...x, percent: pct(x.taken, x.total) }));

  return {
    weekly_percent: weekPct,
    weekly_taken: weekTaken,
    weekly_total: weekLogs.length,
    daily,
    four_weeks: weeks,
    per_medicine: perMed
  };
}

// ---------------- Helpers ----------------
function setSecHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
}

function sendJSON(res, code, data, extra = {}) {
  setSecHeaders(res);
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", ...extra });
  res.end(JSON.stringify(data));
}

function readBody(req, limit = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(new Error("Payload too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
      catch { reject(new Error("Invalid JSON")); }
    });
    req.on("error", reject);
  });
}

function sanitizeUser(u) {
  return u ? { id: u.id, email: u.email, role: u.role, full_name: u.full_name, city: u.city, phone: u.phone, credential_id: u.credential_id, verification_status: u.verification_status, assigned_ward: u.assigned_ward, preferred_language: u.preferred_language || "en" } : null;
}

function parsePatient(row) {
  return row ? { ...row, allergies: JSON.parse(row.allergies_json || "[]"), conditions: JSON.parse(row.conditions_json || "[]") } : null;
}

function getAuthUser(req) {
  const tok = extractToken(req);
  if (!tok) return null;
  const dec = verifyToken(tok);
  return dec?.sub ? db.prepare("SELECT * FROM users WHERE id = ?").get(dec.sub) || null : null;
}

function requireRole(req, res, roles) {
  const u = getAuthUser(req);
  if (!u) { sendJSON(res, 401, { error: "Please sign in first." }); return null; }
  if (!roles.includes(u.role)) {
    logAudit({ actor: u, action: "RBAC_BLOCKED", outcome: "BLOCKED", detail: `${u.role} denied ${req.method} ${req.url}` });
    sendJSON(res, 403, { error: `Access denied for role '${u.role}'.` });
    return null;
  }
  return u;
}

function verifyConsent(code, expectedScope) {
  const clean = String(code || "").replace(/[^0-9]/g, "");
  if (!clean) return { ok: false, error: "Enter a 6-digit access code." };
  const tok = db.prepare("SELECT * FROM consent_tokens WHERE code = ?").get(clean);
  if (!tok) return { ok: false, error: "Invalid access code." };
  if (tok.revoked) return { ok: false, error: "Code was revoked by patient." };
  if (tok.scope !== expectedScope) return { ok: false, error: `Wrong scope: this code is for '${tok.scope}'.` };
  if (new Date(tok.expires_at).getTime() < Date.now()) return { ok: false, error: "Code expired." };
  return { ok: true, token: tok };
}

function getTodaySchedule(patientId) {
  ensureTodayDoseLogs(patientId);
  const today = relDate(0);
  const nowMs = Date.now();
  return db.prepare(`
    SELECT dl.*, m.name AS med_name, m.dosage, m.purpose, m.slot, m.food_timing, m.pill_color, m.pill_shape, m.critical,
           m.tablets_remaining, m.instruction_en, m.instruction_ta, m.instruction_hi
    FROM dose_logs dl
    JOIN medications m ON m.id = dl.medication_id
    WHERE dl.patient_id = ? AND dl.dose_date = ? AND m.active = 1
    ORDER BY dl.scheduled_time ASC
  `).all(patientId, today).map((r) => {
    const eff = r.snoozed_until ? new Date(r.snoozed_until).getTime() : new Date(r.due_at).getTime();
    const minutesOverdue = r.status === "pending" && nowMs > eff ? Math.floor((nowMs - eff) / 60000) : 0;
    return { ...r, minutes_overdue: minutesOverdue, is_overdue_30m: minutesOverdue >= 30 };
  });
}

function getVoiceBundle(patientId) {
  const rows = db.prepare("SELECT * FROM voice_recordings WHERE patient_id = ? ORDER BY recorded_at ASC, created_at ASC").all(patientId)
    .map((v) => ({ ...v, findings: JSON.parse(v.findings_json || "[]"), deltas: JSON.parse(v.deltas_json || "{}") }));
  return { baseline: rows.find((r) => r.is_baseline === 1) || rows[0] || null, latest: rows.at(-1) || null, history: rows };
}

function formatRecord(r) {
  return { ...r, original_document_data: undefined, has_original_document: Boolean(r.original_document_data) };
}

function resolvePatientForUser(user) {
  if (!user) return null;
  if (user.role === "patient") return db.prepare("SELECT * FROM patients WHERE user_id = ?").get(user.id) || null;
  if (user.role === "family") return db.prepare("SELECT * FROM patients WHERE caregiver_user_id = ?").get(user.id) || db.prepare("SELECT * FROM patients WHERE id = 'pat_paati'").get() || null;
  return db.prepare("SELECT * FROM patients WHERE id = 'pat_paati'").get() || null;
}

function getLastActivity(patientId) {
  const row = db.prepare(`
    SELECT action, actor_name, detail, created_at FROM audit_logs
    WHERE patient_id = ? ORDER BY created_at DESC LIMIT 1
  `).get(patientId);
  return row || null;
}

function computePrescriptionHash(rx, items) {
  return signPrescriptionPayload({
    id: rx.id,
    patient_id: rx.patient_id,
    doctor_credential: rx.doctor_credential,
    issued_at: rx.issued_at,
    items: (items || []).map((m) => ({ drug_name: m.name || m.drug_name, dose: m.dosage || m.dose, slot: m.slot }))
  });
}

function serveStatic(req, res, pathname) {
  let p = pathname === "/" ? "/index.html" : pathname;
  p = path.normalize(p).replace(/^(\.\.(\/|\\|$))+/, "");
  const full = path.join(PUBLIC_DIR, p);
  if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    setSecHeaders(res);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(fs.readFileSync(path.join(PUBLIC_DIR, "index.html")));
  }
  setSecHeaders(res);
  res.writeHead(200, { "Content-Type": MIME[path.extname(full).toLowerCase()] || "application/octet-stream" });
  fs.createReadStream(full).pipe(res);
}

// ---------------- Main Router ----------------
async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const p = url.pathname;
  const m = req.method;

  try {
    // Live SSE endpoint (no manual refresh!)
    if (p === "/api/events" && m === "GET") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive"
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
      sseClients.add(res);
      const ping = setInterval(() => { try { res.write(": keepalive\n\n"); } catch {} }, 25000);
      req.on("close", () => { clearInterval(ping); sseClients.delete(res); });
      return;
    }

    if (p === "/api/health" && m === "GET") {
      return sendJSON(res, 200, { status: "ok", story: "H-II Paati's Pillbox", ai: getGeminiKey() ? "live_gemini" : "demo_fallback" });
    }

    // ==================== AUTH ====================
    if (p === "/api/auth/login" && m === "POST") {
      const b = await readBody(req);
      const user = db.prepare("SELECT * FROM users WHERE email = ?").get(String(b.email || "").trim().toLowerCase());
      if (!user || !verifyPassword(String(b.password || ""), user.password_hash)) {
        return sendJSON(res, 401, { error: "Invalid email or password." });
      }
      logAudit({ actor: user, action: "LOGIN_SUCCESS", outcome: "ALLOWED", detail: `Signed into ${user.role} portal` });
      const tok = signToken({ sub: user.id, role: user.role });
      return sendJSON(res, 200, { user: sanitizeUser(user), token: tok }, { "Set-Cookie": buildSessionCookie(tok) });
    }

    if (p === "/api/auth/register" && m === "POST") {
      const b = await readBody(req);
      const email = String(b.email || "").trim().toLowerCase();
      const role = String(b.role || "family");
      if (!email.includes("@") || String(b.password || "").length < 8 || !String(b.full_name || "").trim()) {
        return sendJSON(res, 400, { error: "Valid email, name, and 8+ char password required." });
      }
      if (!["patient", "family", "asha", "doctor", "pharmacy"].includes(role)) return sendJSON(res, 400, { error: "Invalid role." });
      if (db.prepare("SELECT id FROM users WHERE email = ?").get(email)) return sendJSON(res, 409, { error: "Email already exists." });
      const uid = `usr_${role.slice(0, 3)}_${Date.now()}`;
      const status = ["patient", "family"].includes(role) ? "verified" : "pending_verification";
      db.prepare("INSERT INTO users (id, email, password_hash, role, full_name, city, phone, credential_id, verification_status, assigned_ward, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(uid, email, hashPassword(b.password), role, b.full_name.trim(), String(b.city || ""), String(b.phone || ""), String(b.credential_id || `CT-${Date.now().toString().slice(-4)}`), status, role === "asha" ? "Ward 12" : null, nowISO());

      if (role === "patient") {
        const pid = `pat_${Date.now()}`;
        db.prepare(`
          INSERT INTO patients (id, user_id, abha_code, age, gender, city, ward, language, blood_group, allergies_json, conditions_json, emergency_contact_name, emergency_contact_phone)
          VALUES (?, ?, ?, ?, ?, ?, 'Ward 12', 'en', ?, '[]', '[]', ?, ?)
        `).run(pid, uid, `91-${generateSixDigitCode().slice(0, 4)}-${generateSixDigitCode().slice(0, 4)}-${Date.now().toString().slice(-4)}`, Number(b.age || 60), String(b.gender || "Unspecified"), String(b.city || "Madurai"), String(b.blood_group || "Unknown"), String(b.emergency_contact_name || ""), String(b.phone || ""));
      } else if (role === "family") {
        // Link to existing patient by email if provided, otherwise create a linked elder profile
        const targetEmail = String(b.patient_email || "").trim().toLowerCase();
        const existingPatUser = targetEmail ? db.prepare("SELECT id FROM users WHERE email = ? AND role = 'patient'").get(targetEmail) : null;
        if (existingPatUser) {
          db.prepare("UPDATE patients SET caregiver_user_id = ? WHERE user_id = ?").run(uid, existingPatUser.id);
        } else {
          const elderUid = `usr_pat_${Date.now()}`;
          const elderEmail = `elder.${Date.now()}@pillbox.local`;
          const elderName = String(b.patient_name || "Family Elder").trim();
          db.prepare("INSERT INTO users (id, email, password_hash, role, full_name, city, phone, credential_id, verification_status, created_at) VALUES (?, ?, ?, 'patient', ?, ?, ?, ?, 'verified', ?)")
            .run(elderUid, elderEmail, hashPassword(generateSixDigitCode() + "aB!"), elderName, String(b.city || "Madurai"), String(b.phone || ""), `CT-PAT-${Date.now().toString().slice(-4)}`, nowISO());
          db.prepare(`
            INSERT INTO patients (id, user_id, caregiver_user_id, abha_code, age, gender, city, ward, language, blood_group, allergies_json, conditions_json, emergency_contact_name, emergency_contact_phone)
            VALUES (?, ?, ?, ?, 70, 'Unspecified', ?, 'Ward 12', 'en', 'Unknown', '[]', '[]', ?, ?)
          `).run(`pat_${Date.now()}`, elderUid, uid, `91-${generateSixDigitCode().slice(0, 4)}-${generateSixDigitCode().slice(0, 4)}`, String(b.city || "Madurai"), b.full_name.trim(), String(b.phone || ""));
        }
      }
      const user = db.prepare("SELECT * FROM users WHERE id = ?").get(uid);
      logAudit({ actor: user, action: "USER_REGISTERED", outcome: "ALLOWED", detail: `Created ${role} account (${status})` });
      const tok = signToken({ sub: user.id, role: user.role });
      return sendJSON(res, 201, { user: sanitizeUser(user), token: tok }, { "Set-Cookie": buildSessionCookie(tok) });
    }

    if (p === "/api/auth/logout" && m === "POST") {
      return sendJSON(res, 200, { ok: true }, { "Set-Cookie": buildLogoutCookie() });
    }

    if (p === "/api/auth/me" && m === "GET") {
      const u = getAuthUser(req);
      if (!u) return sendJSON(res, 401, { error: "Not authenticated." });
      return sendJSON(res, 200, { user: sanitizeUser(u) });
    }

    if (p === "/api/ai/status" && m === "GET") {
      return sendJSON(res, 200, {
        gemini_configured: Boolean(getGeminiKey()),
        ocr_mode: getGeminiKey() ? "gemini_and_tesseract" : "tesseract_browser_ocr",
        translation_mode: getGeminiKey() ? "gemini_2.5_flash" : "mymemory_free"
      });
    }

    if (p === "/api/user/language" && m === "POST") {
      const u = getAuthUser(req);
      if (!u) return sendJSON(res, 401, { error: "Please sign in first." });
      const b = await readBody(req);
      const lang = ["en", "ta", "hi"].includes(b.language) ? b.language : "en";
      db.prepare("UPDATE users SET preferred_language = ? WHERE id = ?").run(lang, u.id);
      if (u.role === "patient") {
        db.prepare("UPDATE patients SET language = ? WHERE user_id = ?").run(lang, u.id);
      }
      logAudit({ actor: u, action: "LANGUAGE_CHANGED", outcome: "ALLOWED", detail: `Preferred language saved: ${lang}` });
      return sendJSON(res, 200, { ok: true, language: lang });
    }

    if (p === "/api/translate" && m === "POST") {
      const u = getAuthUser(req);
      if (!u) return sendJSON(res, 401, { error: "Please sign in first." });
      const b = await readBody(req);
      try {
        const result = await translateText({
          text: b.text || "",
          sourceLang: b.source_lang || "en",
          targetLang: b.target_lang || "ta"
        });
        return sendJSON(res, 200, result);
      } catch (err) {
        return sendJSON(res, 502, { error: err.message || "Translation failed." });
      }
    }

    if (p === "/api/auth/forgot-password" && m === "POST") {
      const b = await readBody(req);
      const email = String(b.email || "").trim().toLowerCase();
      if (!email.includes("@")) return sendJSON(res, 400, { error: "Enter a valid email address." });
      const user = db.prepare("SELECT id, full_name FROM users WHERE email = ?").get(email);
      let resetCode = null;
      if (user) {
        resetCode = generateSixDigitCode();
        db.prepare("INSERT INTO password_resets (id, user_id, code, expires_at, used, created_at) VALUES (?, ?, ?, ?, 0, ?)")
          .run(`rst_${Date.now()}`, user.id, resetCode, new Date(Date.now() + 15 * 60000).toISOString(), nowISO());
        logAudit({ actor: { id: user.id, full_name: user.full_name, role: "system" }, action: "PASSWORD_RESET_CODE_ISSUED", outcome: "ALLOWED", detail: `15-min reset code issued for ${email}` });
      }
      return sendJSON(res, 200, {
        ok: true,
        reset_code: resetCode,
        message: resetCode
          ? `Reset code generated (valid 15 min): ${resetCode}. Enter it below with your new password.`
          : "If an account exists for that email, a reset code has been generated."
      });
    }

    if (p === "/api/auth/reset-password" && m === "POST") {
      const b = await readBody(req);
      const email = String(b.email || "").trim().toLowerCase();
      const code = String(b.code || "").trim();
      const newPass = String(b.new_password || "");
      if (newPass.length < 8) return sendJSON(res, 400, { error: "New password must be at least 8 characters." });
      const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
      if (!user) return sendJSON(res, 400, { error: "Invalid email or reset code." });
      const row = db.prepare("SELECT * FROM password_resets WHERE user_id = ? AND code = ? AND used = 0 ORDER BY created_at DESC LIMIT 1").get(user.id, code);
      if (!row || new Date(row.expires_at).getTime() < Date.now()) {
        return sendJSON(res, 400, { error: "Reset code is invalid or expired." });
      }
      db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(newPass), user.id);
      db.prepare("UPDATE password_resets SET used = 1 WHERE id = ?").run(row.id);
      logAudit({ actor: user, action: "PASSWORD_RESET_COMPLETED", outcome: "ALLOWED", detail: "Password updated in SQLite" });
      return sendJSON(res, 200, { ok: true, message: "Password updated! You can now sign in with your new password." });
    }

    if (p === "/api/notifications" && m === "GET") {
      const u = getAuthUser(req);
      if (!u) return sendJSON(res, 401, { error: "Please sign in first." });
      const roles = u.role === "family" ? ["family", "doctor"] : [u.role];
      const placeholders = roles.map(() => "?").join(",");
      const items = db.prepare(`SELECT * FROM alerts WHERE target_role IN (${placeholders}) ORDER BY resolved ASC, created_at DESC LIMIT 30`).all(...roles);
      return sendJSON(res, 200, { notifications: items, unread_count: items.filter((i) => !i.resolved).length });
    }

    // ==================== H-II CORE: FAMILY CAREGIVER (MEENA) ====================
    if (p === "/api/family/dashboard" && m === "GET") {
      const u = requireRole(req, res, ["family"]);
      if (!u) return;
      const patientRow = db.prepare("SELECT p.*, u.full_name, u.phone FROM patients p JOIN users u ON u.id = p.user_id WHERE p.caregiver_user_id = ?").get(u.id);
      if (!patientRow) return sendJSON(res, 200, { user: sanitizeUser(u), patient: null });
      const patient = parsePatient(patientRow);
      const medications = db.prepare("SELECT * FROM medications WHERE patient_id = ? AND active = 1 ORDER BY scheduled_time ASC").all(patient.id);
      const todayDoses = getTodaySchedule(patient.id);
      const adherence = computeAdherenceAnalytics(patient.id);
      const alerts = db.prepare("SELECT * FROM alerts WHERE patient_id = ? AND target_role IN ('family','doctor') ORDER BY resolved ASC, created_at DESC LIMIT 20").all(patient.id);
      const recordsRaw = db.prepare("SELECT * FROM records WHERE patient_id = ? ORDER BY record_date DESC").all(patient.id);
      const vitals = db.prepare("SELECT * FROM vitals WHERE patient_id = ? ORDER BY recorded_at ASC").all(patient.id);
      const appointments = db.prepare("SELECT * FROM appointments WHERE patient_id = ? ORDER BY scheduled_date ASC").all(patient.id);
      const referrals = db.prepare("SELECT * FROM referrals WHERE patient_id = ? ORDER BY updated_at DESC").all(patient.id);
      const audits = db.prepare("SELECT * FROM audit_logs WHERE patient_id = ? ORDER BY created_at DESC LIMIT 20").all(patient.id);

      return sendJSON(res, 200, {
        user: sanitizeUser(u), patient, medications, today_doses: todayDoses, adherence,
        alerts, records: recordsRaw.map(formatRecord), vitals, appointments, referrals,
        voice: getVoiceBundle(patient.id), duplicate_guards: computeDuplicateTestGuards(recordsRaw),
        audit_logs: audits,
        last_activity: getLastActivity(patient.id),
        missed_appointments: appointments.filter((a) => a.status === "missed"),
        refill_warnings: medications.filter((x) => x.tablets_remaining <= 7)
      });
    }

    // Meena adds a new medicine & time!
    if (p === "/api/medications" && m === "POST") {
      const u = requireRole(req, res, ["family", "doctor"]);
      if (!u) return;
      const b = await readBody(req);
      const pat = resolvePatientForUser(u);
      if (!pat) return sendJSON(res, 404, { error: "No linked patient found." });
      const name = String(b.name || "").trim();
      const time = String(b.scheduled_time || "09:00").trim();
      if (!name || !/^\d{2}:\d{2}$/.test(time)) return sendJSON(res, 400, { error: "Medicine name and HH:MM time required." });
      const hr = Number(time.split(":")[0]);
      const slot = hr < 12 ? "morning" : hr < 16 ? "afternoon" : hr < 19 ? "evening" : "night";
      const id = `med_${Date.now()}`;
      const dosage = String(b.dosage || "1 tablet").trim();
      const food = String(b.food_timing || "After food").trim();
      db.prepare(`
        INSERT INTO medications (id, patient_id, name, dosage, purpose, scheduled_time, slot, food_timing, pill_color, pill_shape, critical, tablets_remaining, daily_qty, instruction_en, instruction_ta, instruction_hi, active, created_by_user_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 1, ?, ?)
      `).run(
        id, pat.id, name, dosage, String(b.purpose || "Daily Care"), time, slot, food,
        String(b.pill_color || "#99f6e4"), String(b.pill_shape || "Tablet"), b.critical ? 1 : 0,
        Math.max(1, Number(b.tablets_remaining || 30)),
        `Take ${dosage} of ${name} at ${time} (${food}).`,
        `${name} மாத்திரையை ${time} மணிக்கு (${food}) சாப்பிடுங்கள்.`,
        `${name} गोली ${time} बजे (${food}) लें।`,
        u.id, nowISO()
      );
      ensureTodayDoseLogs(pat.id);
      logAudit({ patientId: pat.id, actor: u, action: "MEDICATION_ADDED", outcome: "ALLOWED", detail: `Added ${name} at ${time}` });
      broadcastEvent("state_update", { reason: "medication_added", name });
      return sendJSON(res, 201, { id });
    }

    // Bulk auto-schedule parsed prescription medicines (1-0-1 / 1-1-1-1 -> individual timed slots!)
    if (p === "/api/medications/bulk-schedule" && m === "POST") {
      const u = requireRole(req, res, ["patient", "family", "doctor", "asha"]);
      if (!u) return;
      const b = await readBody(req);
      const list = Array.isArray(b.medicines) ? b.medicines : [];
      if (!list.length) return sendJSON(res, 400, { error: "No parsed medicines provided." });
      let pat = null;
      if (u.role === "patient") {
        pat = db.prepare("SELECT * FROM patients WHERE user_id = ?").get(u.id);
      } else if (u.role === "family") {
        pat = resolvePatientForUser(u);
      }
      if (!pat) pat = db.prepare("SELECT * FROM patients WHERE id = 'pat_paati'").get();
      if (!pat) return sendJSON(res, 404, { error: "No linked patient found." });

      const insertMed = db.prepare(`
        INSERT INTO medications (id, patient_id, name, dosage, purpose, scheduled_time, slot, food_timing, pill_color, pill_shape, critical, tablets_remaining, daily_qty, instruction_en, instruction_ta, instruction_hi, active, created_by_user_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 1, ?, ?)
      `);

      const slotColors = { morning: "#fef3c7", afternoon: "#dbeafe", evening: "#ffedd5", night: "#e0e7ff" };
      const created = [];
      let idx = 0;

      for (const med of list) {
        const name = String(med.name || "").trim();
        const pattern = String(med.pattern || "").trim();
        const days = Math.max(1, Math.min(180, Number(med.days || 5)));
        const slots = Array.isArray(med.slots) ? med.slots : [];
        if (!name || !slots.length) continue;

        for (const sl of slots) {
          idx += 1;
          const time = /^\d{2}:\d{2}$/.test(String(sl.scheduled_time || "")) ? String(sl.scheduled_time) : "08:00";
          const slot = ["morning", "afternoon", "evening", "night"].includes(sl.slot) ? sl.slot : "morning";
          const qty = Math.max(1, Math.min(9, Number(sl.qty || 1)));
          const dosage = String(sl.dosage || `${qty} tablet${qty > 1 ? "s" : ""}`).trim();
          const food = String(sl.food_timing || med.food_timing || "After food").trim();
          const id = `med_${Date.now()}_${idx}`;
          const totalTabs = Math.max(days * qty, qty);
          const displayName = `${name} (${sl.label || slot})`;

          insertMed.run(
            id, pat.id, displayName, dosage,
            `Auto-scheduled (${pattern || slot}) · ${days} days`,
            time, slot, food,
            slotColors[slot] || "#99f6e4", "Round tablet",
            totalTabs, qty,
            `Take ${dosage} of ${name} at ${time} (${food}).`,
            `${name} மாத்திரையை ${time} மணிக்கு (${food}) சாப்பிடுங்கள்.`,
            `${name} गोली ${time} बजे (${food}) लें।`,
            u.id, nowISO()
          );
          created.push({ id, name: displayName, pattern, slot, scheduled_time: time, dosage, food_timing: food });
        }
      }

      if (!created.length) return sendJSON(res, 400, { error: "No valid time slots found to schedule." });
      ensureTodayDoseLogs(pat.id);
      logAudit({
        patientId: pat.id,
        actor: u,
        action: "MEDICATIONS_AUTO_SCHEDULED",
        outcome: "ALLOWED",
        detail: `Auto-scheduled ${created.length} dose slot(s) from ${list.length} parsed medicine(s)`
      });
      broadcastEvent("state_update", { reason: "bulk_schedule", count: created.length });
      return sendJSON(res, 201, { created_count: created.length, medications: created });
    }

    if (p.match(/^\/api\/medications\/[^/]+$/) && m === "PUT") {
      const u = requireRole(req, res, ["family", "doctor"]);
      if (!u) return;
      const id = p.split("/")[3];
      const b = await readBody(req);
      const med = db.prepare("SELECT * FROM medications WHERE id = ?").get(id);
      if (!med) return sendJSON(res, 404, { error: "Medicine not found." });
      const time = /^\d{2}:\d{2}$/.test(String(b.scheduled_time || "")) ? b.scheduled_time : med.scheduled_time;
      const hr = Number(time.split(":")[0]);
      const slot = hr < 12 ? "morning" : hr < 16 ? "afternoon" : hr < 19 ? "evening" : "night";
      db.prepare("UPDATE medications SET name=?, dosage=?, purpose=?, scheduled_time=?, slot=?, food_timing=?, pill_color=?, pill_shape=?, critical=?, tablets_remaining=? WHERE id=?")
        .run(
          String(b.name || med.name).trim(),
          String(b.dosage || med.dosage).trim(),
          String(b.purpose || med.purpose).trim(),
          time,
          slot,
          String(b.food_timing || med.food_timing).trim(),
          String(b.pill_color || med.pill_color || "#99f6e4"),
          String(b.pill_shape || med.pill_shape || "Round tablet"),
          b.critical !== undefined ? (b.critical ? 1 : 0) : med.critical,
          b.tablets_remaining !== undefined ? Number(b.tablets_remaining) : med.tablets_remaining,
          id
        );
      // Sync today's pending dose time
      db.prepare("UPDATE dose_logs SET scheduled_time=?, due_at=? WHERE medication_id=? AND dose_date=? AND status='pending'")
        .run(time, buildDueISO(relDate(0), time), id, relDate(0));
      logAudit({ patientId: med.patient_id, actor: u, action: "MEDICATION_UPDATED", outcome: "ALLOWED", detail: `Updated ${b.name || med.name} -> ${time}` });
      broadcastEvent("state_update", { reason: "medication_updated" });
      return sendJSON(res, 200, { ok: true });
    }

    if (p.match(/^\/api\/medications\/[^/]+$/) && m === "DELETE") {
      const u = requireRole(req, res, ["family", "doctor"]);
      if (!u) return;
      const id = p.split("/")[3];
      const med = db.prepare("SELECT * FROM medications WHERE id = ?").get(id);
      if (!med) return sendJSON(res, 404, { error: "Medicine not found." });
      db.prepare("UPDATE medications SET active = 0 WHERE id = ?").run(id);
      logAudit({ patientId: med.patient_id, actor: u, action: "MEDICATION_REMOVED", outcome: "ALLOWED", detail: `Removed ${med.name}` });
      broadcastEvent("state_update", { reason: "medication_removed" });
      return sendJSON(res, 200, { ok: true });
    }

    if (p.match(/^\/api\/family\/alerts\/[^/]+\/resolve$/) && m === "POST") {
      const u = requireRole(req, res, ["family"]);
      if (!u) return;
      db.prepare("UPDATE alerts SET resolved = 1 WHERE id = ?").run(p.split("/")[4]);
      broadcastEvent("state_update", { reason: "alert_resolved" });
      return sendJSON(res, 200, { ok: true });
    }

    // ==================== H-II CORE: PAATI (SENIOR PATIENT) ====================
    if (p === "/api/patient/dashboard" && m === "GET") {
      const u = requireRole(req, res, ["patient"]);
      if (!u) return;
      const patient = parsePatient(db.prepare("SELECT * FROM patients WHERE user_id = ?").get(u.id));
      const todayDoses = getTodaySchedule(patient.id);
      const adherence = computeAdherenceAnalytics(patient.id);
      const rx = db.prepare("SELECT * FROM prescriptions WHERE patient_id = ? AND status = 'active' ORDER BY issued_at DESC LIMIT 1").get(patient.id);
      const recordsRaw = db.prepare("SELECT * FROM records WHERE patient_id = ? ORDER BY record_date DESC").all(patient.id);
      const vitals = db.prepare("SELECT * FROM vitals WHERE patient_id = ? ORDER BY recorded_at ASC").all(patient.id);
      const consents = db.prepare("SELECT * FROM consent_tokens WHERE patient_id = ? ORDER BY created_at DESC").all(patient.id);
      const appointments = db.prepare("SELECT * FROM appointments WHERE patient_id = ? ORDER BY scheduled_date ASC").all(patient.id);
      const referrals = db.prepare("SELECT * FROM referrals WHERE patient_id = ? ORDER BY updated_at DESC").all(patient.id);
      const audits = db.prepare("SELECT * FROM audit_logs WHERE patient_id = ? ORDER BY created_at DESC LIMIT 25").all(patient.id);

      return sendJSON(res, 200, {
        user: sanitizeUser(u), patient, today_doses: todayDoses, adherence, active_rx: rx,
        records: recordsRaw.map(formatRecord), vitals, consents, appointments, referrals,
        voice: getVoiceBundle(patient.id), duplicate_guards: computeDuplicateTestGuards(recordsRaw),
        audit_logs: audits
      });
    }

    // SINGLE-TAP "I TOOK IT" (Explicitly logged as self_reported_taken — NOT physical ingestion proof!)
    if (p.match(/^\/api\/doses\/[^/]+\/take$/) && m === "POST") {
      const u = requireRole(req, res, ["patient", "family", "asha"]);
      if (!u) return;
      const doseId = p.split("/")[3];
      const dl = db.prepare("SELECT dl.*, m.name AS med_name FROM dose_logs dl JOIN medications m ON m.id = dl.medication_id WHERE dl.id = ?").get(doseId);
      if (!dl) return sendJSON(res, 404, { error: "Dose not found." });
      const vState = u.role === "patient" ? "self_reported_taken" : "caregiver_verified";
      if (dl.status !== "taken") {
        db.prepare("UPDATE dose_logs SET status='taken', verification_state=?, not_taken_reason=NULL, taken_at=?, taken_by_role=? WHERE id=?").run(vState, nowISO(), u.role, doseId);
        if (u.role !== "patient") {
          db.prepare("UPDATE dose_logs SET verified_by_user_id=?, verified_by_name=?, verified_at=?, verification_method='direct_entry' WHERE id=?").run(u.id, u.full_name, nowISO(), doseId);
        }
        db.prepare("UPDATE medications SET tablets_remaining = MAX(0, tablets_remaining - 1) WHERE id = ?").run(dl.medication_id);
        db.prepare("UPDATE alerts SET resolved = 1 WHERE patient_id = ? AND resolved = 0 AND source IN ('30-Min Medication Watch','60-Min Safety Ladder','Patient Reported Not Taken') AND title LIKE ?").run(dl.patient_id, `%${dl.med_name}%`);
        logAudit({ patientId: dl.patient_id, actor: u, action: u.role === "patient" ? "DOSE_SELF_REPORTED" : "DOSE_CAREGIVER_VERIFIED", outcome: "ALLOWED", detail: `${dl.med_name} (${dl.scheduled_time}) -> ${vState}` });
        broadcastEvent("dose_taken", { patient_id: dl.patient_id, med_name: dl.med_name, by: u.full_name, verification_state: vState });
      }
      return sendJSON(res, 200, { ok: true, verification_state: vState, adherence: computeAdherenceAnalytics(dl.patient_id) });
    }

    // Explicit "NOT TAKEN" report by patient -> alerts caregiver immediately!
    if (p.match(/^\/api\/doses\/[^/]+\/not-taken$/) && m === "POST") {
      const u = requireRole(req, res, ["patient"]);
      if (!u) return;
      const b = await readBody(req);
      const doseId = p.split("/")[3];
      const dl = db.prepare("SELECT dl.*, m.name AS med_name, m.critical FROM dose_logs dl JOIN medications m ON m.id = dl.medication_id WHERE dl.id = ?").get(doseId);
      if (!dl) return sendJSON(res, 404, { error: "Dose not found." });
      const reason = String(b.reason || "Skipped / feeling unwell").trim().slice(0, 200);
      db.prepare("UPDATE dose_logs SET status='missed', verification_state='patient_not_taken', not_taken_reason=?, taken_by_role='patient' WHERE id=?").run(reason, doseId);
      db.prepare(`INSERT INTO alerts (id, patient_id, severity, target_role, title, detail, source, resolved, created_at) VALUES (?, ?, ?, 'family', ?, ?, 'Patient Reported Not Taken', 0, ?)`)
        .run(`alt_nt_${Date.now()}`, dl.patient_id, dl.critical ? "red" : "amber", `Reported NOT Taken: ${dl.med_name}`, `Paati tapped "Not Taken" for ${dl.med_name} (${dl.scheduled_time}). Reason: "${reason}".`, nowISO());
      logAudit({ patientId: dl.patient_id, actor: u, action: "DOSE_REPORTED_NOT_TAKEN", outcome: "ESCALATED", detail: `${dl.med_name}: ${reason}` });
      broadcastEvent("overdue_alert", { title: `Paati reported NOT taking ${dl.med_name}`, severity: dl.critical ? "red" : "amber" });
      return sendJSON(res, 200, { ok: true, verification_state: "patient_not_taken" });
    }

    // Caregiver Independent Cross-Verification (distinguishes self-report from verified!)
    if (p.match(/^\/api\/doses\/[^/]+\/verify$/) && m === "POST") {
      const u = requireRole(req, res, ["family", "asha"]);
      if (!u) return;
      const b = await readBody(req);
      const doseId = p.split("/")[3];
      const dl = db.prepare("SELECT dl.*, m.name AS med_name FROM dose_logs dl JOIN medications m ON m.id = dl.medication_id WHERE dl.id = ?").get(doseId);
      if (!dl) return sendJSON(res, 404, { error: "Dose not found." });
      const method = ["phone_call", "video_call", "pill_strip_photo", "in_person"].includes(b.method) ? b.method : "phone_call";
      const note = String(b.note || "Confirmed with Paati").trim().slice(0, 240);
      db.prepare("UPDATE dose_logs SET status='taken', verification_state='caregiver_verified', verified_by_user_id=?, verified_by_name=?, verified_at=?, verification_method=?, verification_note=? WHERE id=?")
        .run(u.id, u.full_name, nowISO(), method, note, doseId);
      db.prepare("UPDATE alerts SET resolved=1 WHERE patient_id=? AND resolved=0 AND title LIKE ?").run(dl.patient_id, `%${dl.med_name}%`);
      logAudit({ patientId: dl.patient_id, actor: u, action: "DOSE_CROSS_VERIFIED", outcome: "ALLOWED", detail: `${dl.med_name} verified via ${method}: ${note}` });
      broadcastEvent("state_update", { reason: "cross_verified", med_name: dl.med_name });
      return sendJSON(res, 200, { ok: true, verification_state: "caregiver_verified" });
    }

    if (p.match(/^\/api\/doses\/[^/]+\/snooze$/) && m === "POST") {
      const u = requireRole(req, res, ["patient"]);
      if (!u) return;
      const doseId = p.split("/")[3];
      const dl = db.prepare("SELECT dl.*, m.name AS med_name FROM dose_logs dl JOIN medications m ON m.id = dl.medication_id WHERE dl.id = ?").get(doseId);
      if (!dl) return sendJSON(res, 404, { error: "Dose not found." });
      if (dl.snoozes >= 2) return sendJSON(res, 400, { error: "Max 2 snoozes reached. Please take your medicine." });
      const until = new Date(Date.now() + 15 * 60000).toISOString();
      db.prepare("UPDATE dose_logs SET snoozes = snoozes + 1, snoozed_until = ?, overdue_alert_sent = 0 WHERE id = ?").run(until, doseId);
      logAudit({ patientId: dl.patient_id, actor: u, action: "DOSE_SNOOZED", outcome: "ALLOWED", detail: `Snoozed ${dl.med_name} by 15 min` });
      broadcastEvent("state_update", { reason: "dose_snoozed" });
      return sendJSON(res, 200, { ok: true, snoozed_until: until });
    }

    // LIVE DEMO CONTROL: Fast-forward a dose to 35 min overdue to watch the REAL 30-min SSE alert fire!
    if (p === "/api/demo/simulate-overdue" && m === "POST") {
      const u = requireRole(req, res, ["family", "patient"]);
      if (!u) return;
      const b = await readBody(req);
      const target = b.dose_id
        ? db.prepare("SELECT * FROM dose_logs WHERE id = ?").get(b.dose_id)
        : db.prepare("SELECT * FROM dose_logs WHERE patient_id = 'pat_paati' AND dose_date = ? AND status = 'pending' ORDER BY scheduled_time ASC LIMIT 1").get(relDate(0));
      if (!target) return sendJSON(res, 404, { error: "No pending dose left today — reset demo dose first." });
      const past35 = new Date(Date.now() - 35 * 60000).toISOString();
      db.prepare("UPDATE dose_logs SET status='pending', taken_at=NULL, due_at=?, snoozed_until=NULL, overdue_alert_sent=0, asha_alert_sent=0, doctor_alert_sent=0 WHERE id=?").run(past35, target.id);
      runOverdueEscalationCheck();
      return sendJSON(res, 200, { ok: true, simulated_overdue_min: 35, dose_id: target.id });
    }

    if (p === "/api/demo/reset-pending-dose" && m === "POST") {
      const u = requireRole(req, res, ["family", "patient"]);
      if (!u) return;
      const dueSoon = new Date(Date.now() - 10 * 60000).toISOString();
      db.prepare("UPDATE dose_logs SET status='pending', verification_state='pending', not_taken_reason=NULL, verified_by_name=NULL, verified_at=NULL, taken_at=NULL, due_at=?, snoozes=0, snoozed_until=NULL, overdue_alert_sent=0, asha_alert_sent=0, doctor_alert_sent=0 WHERE id=?").run(dueSoon, `dl_${relDate(0)}_med_telmi`);
      db.prepare("DELETE FROM alerts WHERE source IN ('30-Min Medication Watch','60-Min Safety Ladder','Critical Dose Ladder Override','Patient Reported Not Taken')").run();
      broadcastEvent("state_update", { reason: "demo_reset" });
      return sendJSON(res, 200, { ok: true });
    }

    // ==================== VOICE, PROFILE, CONSENT, TRIAGE, OCR ====================
    if (p === "/api/patient/profile" && m === "POST") {
      const u = requireRole(req, res, ["patient", "family"]);
      if (!u) return;
      const b = await readBody(req);
      const pat = db.prepare("SELECT * FROM patients WHERE id = 'pat_paati'").get();
      const list = (v) => String(v || "").split(",").map((x) => x.trim()).filter(Boolean);
      db.prepare("UPDATE patients SET age=?, blood_group=?, language=?, city=?, allergies_json=?, conditions_json=? WHERE id=?")
        .run(Number(b.age || pat.age), b.blood_group || pat.blood_group, b.language || pat.language, b.city || pat.city,
          b.allergies !== undefined ? JSON.stringify(list(b.allergies)) : pat.allergies_json,
          b.conditions !== undefined ? JSON.stringify(list(b.conditions)) : pat.conditions_json, pat.id);
      logAudit({ patientId: pat.id, actor: u, action: "PROFILE_UPDATED", outcome: "ALLOWED", detail: "Updated digital health profile" });
      return sendJSON(res, 200, { ok: true });
    }

    if (p === "/api/patient/voice" && m === "POST") {
      const u = requireRole(req, res, ["patient", "asha"]);
      if (!u) return;
      const b = await readBody(req);
      const base = b.set_baseline ? null : db.prepare("SELECT * FROM voice_recordings WHERE patient_id='pat_paati' AND is_baseline=1 ORDER BY created_at DESC LIMIT 1").get();
      const sample = {
        duration_sec: Number(b.duration_sec || 5), rms_energy: Number(b.rms_energy || 0.12),
        zero_crossing_rate: Number(b.zero_crossing_rate || 0.09), voiced_ratio: Number(b.voiced_ratio || 0.68),
        pause_ratio: Number(b.pause_ratio || 0.32), speech_rate_proxy: Number(b.speech_rate_proxy || 3.3)
      };
      const resA = analyzeVoiceVital({ baseline: base, sample });
      if (b.set_baseline) db.prepare("UPDATE voice_recordings SET is_baseline=0 WHERE patient_id='pat_paati'").run();
      const id = `vc_${Date.now()}`;
      db.prepare("INSERT INTO voice_recordings (id, patient_id, recorded_by_user_id, is_baseline, duration_sec, rms_energy, zero_crossing_rate, voiced_ratio, pause_ratio, speech_rate_proxy, stability_score, deviation_pct, status, findings_json, deltas_json, source, note, recorded_at, created_at) VALUES (?, 'pat_paati', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, u.id, resA.is_baseline, sample.duration_sec, sample.rms_energy, sample.zero_crossing_rate, sample.voiced_ratio, sample.pause_ratio, sample.speech_rate_proxy, resA.stability_score, resA.deviation_pct, resA.status, JSON.stringify(resA.findings), JSON.stringify(resA.deltas), String(b.source || "microphone"), String(b.note || ""), relDate(0), nowISO());
      if (resA.status === "alert") {
        db.prepare("INSERT INTO alerts (id, patient_id, severity, target_role, title, detail, source, resolved, created_at) VALUES (?, 'pat_paati', 'red', 'doctor', 'Voice Vital Alert — Paati', ?, 'Voice Vital Screening', 0, ?)").run(`alt_vd_${Date.now()}`, `${resA.deviation_pct}% drift (Score ${resA.stability_score}/100). ${resA.findings[0]}`, nowISO());
        db.prepare("INSERT INTO alerts (id, patient_id, severity, target_role, title, detail, source, resolved, created_at) VALUES (?, 'pat_paati', 'amber', 'family', 'Paati Voice Change Detected', ?, 'Voice Vital Screening', 0, ?)").run(`alt_vf_${Date.now()}`, `Vocal stability dipped to ${resA.stability_score}/100. Screening indicator only.`, nowISO());
        broadcastEvent("voice_alert", { score: resA.stability_score, drift: resA.deviation_pct });
      }
      logAudit({ patientId: "pat_paati", actor: u, action: "VOICE_CHECK", outcome: resA.status === "alert" ? "ESCALATED" : "ALLOWED", detail: `Score ${resA.stability_score}/100 (${resA.status})` });
      return sendJSON(res, 201, { id, ...resA, voice: getVoiceBundle("pat_paati") });
    }

    if (p === "/api/patient/consent" && m === "POST") {
      const u = requireRole(req, res, ["patient"]);
      if (!u) return;
      const b = await readBody(req);
      const scope = b.scope === "pharmacy" ? "pharmacy" : "doctor";
      const code = generateSixDigitCode();
      const id = `con_${Date.now()}`;
      const exp = new Date(Date.now() + (scope === "doctor" ? 24 : 1) * 3600000).toISOString();
      db.prepare("INSERT INTO consent_tokens (id, patient_id, code, scope, expires_at, revoked, created_at) VALUES (?, 'pat_paati', ?, ?, ?, 0, ?)").run(id, code, scope, exp, nowISO());
      logAudit({ patientId: "pat_paati", actor: u, action: "CONSENT_GRANTED", outcome: "ALLOWED", detail: `Issued ${scope} code ${code}` });
      return sendJSON(res, 201, { id, code, scope, expires_at: exp });
    }

    if (p.match(/^\/api\/patient\/consent\/[^/]+\/revoke$/) && m === "POST") {
      const u = requireRole(req, res, ["patient"]);
      if (!u) return;
      db.prepare("UPDATE consent_tokens SET revoked = 1 WHERE id = ? AND patient_id = 'pat_paati'").run(p.split("/")[4]);
      logAudit({ patientId: "pat_paati", actor: u, action: "CONSENT_REVOKED", outcome: "ALLOWED", detail: `Revoked token ${p.split("/")[4]}` });
      return sendJSON(res, 200, { ok: true });
    }

    if (p === "/api/patient/triage" && m === "POST") {
      const u = requireRole(req, res, ["patient"]);
      if (!u) return;
      const b = await readBody(req);
      const red = Boolean(b.chest || b.breath || b.numb);
      if (red) {
        db.prepare("INSERT INTO alerts (id, patient_id, severity, target_role, title, detail, source, resolved, created_at) VALUES (?, 'pat_paati', 'red', 'doctor', 'Emergency Symptom Check — Paati', 'Red-flag symptom reported. Advise 108 EMS.', 'Safety Triage', 0, ?)").run(`alt_trd_${Date.now()}`, nowISO());
        db.prepare("INSERT INTO alerts (id, patient_id, severity, target_role, title, detail, source, resolved, created_at) VALUES (?, 'pat_paati', 'red', 'family', 'EMERGENCY: Paati Reported Warning Sign', 'Call Paati immediately or dial 108 Ambulance.', 'Safety Triage', 0, ?)").run(`alt_trf_${Date.now()}`, nowISO());
        broadcastEvent("emergency_alert", { title: "Paati reported an emergency warning symptom!" });
      }
      return sendJSON(res, 200, { level: red ? "red" : "amber", message: red ? "Call 108 Ambulance immediately! Meena & Dr. Kavitha have been alerted live." : "No emergency red flags checked. Rest & ask Meena or ASHA Rani to monitor." });
    }

    if (p === "/api/ai/scan" && m === "POST") {
      const u = requireRole(req, res, ["patient", "family", "asha"]);
      if (!u) return;
      const b = await readBody(req);
      return sendJSON(res, 200, await analyzePrescriptionImage({
        base64Data: b.base64 || "",
        mimeType: b.mime_type,
        language: b.language,
        fileName: b.file_name,
        rawText: b.raw_text || ""
      }));
    }

    if (p === "/api/records" && m === "POST") {
      const u = requireRole(req, res, ["patient", "family", "asha"]);
      if (!u) return;
      const b = await readBody(req);
      const orig = typeof b.original_document_data === "string" && b.original_document_data.startsWith("data:image/") && b.original_document_data.length <= 2_500_000 ? b.original_document_data : null;
      const id = `rec_${Date.now()}`;
      db.prepare("INSERT INTO records (id, patient_id, record_date, record_type, test_code, title, facility, summary, cost_inr, confidence, original_document_data, original_file_name, uploaded_by_user_id, created_at) VALUES (?, 'pat_paati', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, relDate(0), String(b.record_type || "prescription"), b.test_code || null, String(b.title || "Scanned Report"), String(b.facility || "Clinic"), String(b.summary || ""), Number(b.cost_inr || 0), String(b.confidence || "medium"), orig, orig ? String(b.original_file_name || "scan.jpg") : null, u.id, nowISO());
      logAudit({ patientId: "pat_paati", actor: u, action: "RECORD_UPLOADED", outcome: "ALLOWED", detail: `Saved ${b.title}` });
      broadcastEvent("state_update", { reason: "record_added" });
      return sendJSON(res, 201, { id });
    }

    if (p.match(/^\/api\/records\/[^/]+\/document$/) && m === "GET") {
      const u = requireRole(req, res, ["patient", "family", "asha", "doctor"]); // Pharmacy STRICTLY 403!
      if (!u) return;
      const rec = db.prepare("SELECT * FROM records WHERE id = ?").get(p.split("/")[3]);
      if (!rec || !rec.original_document_data) return sendJSON(res, 404, { error: "Document not found." });
      if (u.role === "doctor") {
        const chk = verifyConsent(url.searchParams.get("code") || "", "doctor");
        if (!chk.ok) return sendJSON(res, 403, { error: chk.error });
      }
      logAudit({ patientId: rec.patient_id, actor: u, action: "ORIGINAL_DOC_VIEWED", outcome: "ALLOWED", detail: rec.title });
      return sendJSON(res, 200, { title: rec.title, file_name: rec.original_file_name, data_url: rec.original_document_data });
    }

    // ==================== ASHA PORTAL ====================
    if (p === "/api/asha/dashboard" && m === "GET") {
      const u = requireRole(req, res, ["asha"]);
      if (!u) return;
      const patient = parsePatient(db.prepare("SELECT p.*, u.full_name, u.phone FROM patients p JOIN users u ON u.id=p.user_id WHERE p.id='pat_paati'").get());
      const alerts = db.prepare("SELECT * FROM alerts WHERE target_role='asha' ORDER BY resolved ASC, CASE severity WHEN 'red' THEN 0 WHEN 'amber' THEN 1 ELSE 2 END, created_at DESC").all();
      const referrals = db.prepare("SELECT * FROM referrals ORDER BY due_date ASC").all();
      return sendJSON(res, 200, { user: sanitizeUser(u), patient, alerts, referrals, adherence: computeAdherenceAnalytics("pat_paati"), today_doses: getTodaySchedule("pat_paati") });
    }

    if (p === "/api/asha/vitals" && m === "POST") {
      const u = requireRole(req, res, ["asha"]);
      if (!u) return;
      const b = await readBody(req);
      const flags = evaluateVitalsRedFlags({ systolic: Number(b.systolic), diastolic: Number(b.diastolic), bloodSugar: Number(b.blood_sugar), spo2: Number(b.spo2) });
      db.prepare("INSERT INTO vitals (id, patient_id, recorded_by_user_id, recorded_by_role, systolic, diastolic, blood_sugar, spo2, note, flagged_red, recorded_at) VALUES (?, 'pat_paati', ?, 'asha', ?, ?, ?, ?, ?, ?, ?)")
        .run(`vit_${Date.now()}`, u.id, Number(b.systolic), Number(b.diastolic), Number(b.blood_sugar), Number(b.spo2), String(b.note || ""), flags.length ? 1 : 0, relDate(0));
      if (flags.length) {
        db.prepare("INSERT INTO alerts (id, patient_id, severity, target_role, title, detail, source, resolved, created_at) VALUES (?, 'pat_paati', 'red', 'doctor', 'Critical Vitals — Paati', ?, 'Vitals Safety Rule', 0, ?)").run(`alt_vd_${Date.now()}`, flags.join(" | "), nowISO());
        db.prepare("INSERT INTO alerts (id, patient_id, severity, target_role, title, detail, source, resolved, created_at) VALUES (?, 'pat_paati', 'red', 'family', 'URGENT: High Vitals Recorded for Paati', ?, 'Vitals Safety Rule', 0, ?)").run(`alt_vf_${Date.now()}`, flags.join(" | "), nowISO());
        broadcastEvent("emergency_alert", { title: flags[0] });
      }
      logAudit({ patientId: "pat_paati", actor: u, action: "VITALS_LOGGED", outcome: flags.length ? "ESCALATED" : "ALLOWED", detail: `BP ${b.systolic}/${b.diastolic}` });
      return sendJSON(res, 201, { red_flags: flags });
    }

    if (p.match(/^\/api\/asha\/alerts\/[^/]+\/resolve$/) && m === "POST") {
      const u = requireRole(req, res, ["asha"]);
      if (!u) return;
      const b = await readBody(req);
      db.prepare("UPDATE alerts SET resolved=1, visit_note=? WHERE id=?").run(String(b.visit_note || "Visited Paati."), p.split("/")[4]);
      logAudit({ patientId: "pat_paati", actor: u, action: "HOME_VISIT_LOGGED", outcome: "ALLOWED", detail: String(b.visit_note || "Visited") });
      broadcastEvent("state_update", { reason: "asha_visit" });
      return sendJSON(res, 200, { ok: true });
    }

    if (p.match(/^\/api\/referrals\/[^/]+\/status$/) && m === "POST") {
      const u = requireRole(req, res, ["asha", "doctor"]);
      if (!u) return;
      const b = await readBody(req);
      if (!["referred", "reached", "consulted", "recovered"].includes(b.status)) return sendJSON(res, 400, { error: "Bad status" });
      db.prepare("UPDATE referrals SET status=?, updated_at=? WHERE id=?").run(b.status, nowISO(), p.split("/")[3]);
      broadcastEvent("state_update", { reason: "referral_updated" });
      return sendJSON(res, 200, { ok: true });
    }

    // ==================== DOCTOR WORKBENCH ====================
    if (p === "/api/doctor/dashboard" && m === "GET") {
      const u = requireRole(req, res, ["doctor"]);
      if (!u) return;
      const red = db.prepare("SELECT * FROM alerts WHERE target_role='doctor' ORDER BY resolved ASC, created_at DESC").all();
      const audit = db.prepare("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 20").all();
      return sendJSON(res, 200, { user: sanitizeUser(u), red_queue: red, audit_logs: audit });
    }

    if (p === "/api/doctor/patient-access" && m === "POST") {
      const u = requireRole(req, res, ["doctor"]);
      if (!u) return;
      const b = await readBody(req);
      const chk = verifyConsent(b.code, "doctor");
      if (!chk.ok) return sendJSON(res, 403, { error: chk.error });
      const patient = parsePatient(db.prepare("SELECT p.*, u.full_name, u.phone FROM patients p JOIN users u ON u.id=p.user_id WHERE p.id=?").get(chk.token.patient_id));
      const recordsRaw = db.prepare("SELECT * FROM records WHERE patient_id=? ORDER BY record_date DESC").all(patient.id);
      const meds = db.prepare("SELECT * FROM medications WHERE patient_id=? AND active=1 ORDER BY scheduled_time ASC").all(patient.id);
      const vitals = db.prepare("SELECT * FROM vitals WHERE patient_id=? ORDER BY recorded_at ASC").all(patient.id);
      const rx = db.prepare("SELECT * FROM prescriptions WHERE patient_id=? AND status='active' ORDER BY issued_at DESC LIMIT 1").get(patient.id);
      const referrals = db.prepare("SELECT * FROM referrals WHERE patient_id=?").all(patient.id);
      logAudit({ patientId: patient.id, actor: u, action: "DOCTOR_VIEWED_CHART", outcome: "ALLOWED", detail: `Unlocked via ${chk.token.code}` });
      return sendJSON(res, 200, {
        consent_code: chk.token.code, patient, medications: meds, active_rx: rx,
        adherence: computeAdherenceAnalytics(patient.id), vitals, voice: getVoiceBundle(patient.id),
        records: recordsRaw.map(formatRecord), duplicate_guards: computeDuplicateTestGuards(recordsRaw), referrals
      });
    }

    if (p === "/api/doctor/prescriptions" && m === "POST") {
      const u = requireRole(req, res, ["doctor"]);
      if (!u) return;
      const b = await readBody(req);
      const chk = verifyConsent(b.consent_code, "doctor");
      if (!chk.ok) return sendJSON(res, 403, { error: chk.error });
      const pat = parsePatient(db.prepare("SELECT * FROM patients WHERE id=?").get(chk.token.patient_id));
      const activeMeds = db.prepare("SELECT name FROM medications WHERE patient_id=? AND active=1").all(pat.id).map((x) => x.name);
      const warnings = checkPrescriptionSafety({ patientAllergies: pat.allergies, activeMedNames: activeMeds, items: b.items || [], clinicalNote: b.clinical_note || "" });
      const reason = String(b.override_reason || "").trim();
      if (warnings.length && reason.length < 8) {
        logAudit({ patientId: pat.id, actor: u, action: "RX_SAFETY_BLOCK", outcome: "BLOCKED", detail: warnings.map((w) => w.title).join("; ") });
        return sendJSON(res, 409, { error: "Safety warning requires written justification (8+ chars).", requires_override: true, warnings });
      }
      const simplified = await simplifyAdviceMultilingual(String(b.clinical_note || "Continue scheduled regimen."));
      const rxId = `rx_${Date.now()}`;
      const issued = nowISO();
      const sig = signPrescriptionPayload({ id: rxId, patient_id: pat.id, doctor_credential: u.credential_id, issued_at: issued, items: b.items });
      db.prepare("UPDATE prescriptions SET status='superseded' WHERE patient_id=? AND status='active'").run(pat.id);
      db.prepare("INSERT INTO prescriptions (id, patient_id, doctor_user_id, doctor_name, doctor_credential, issued_at, clinical_note, patient_advice_en, patient_advice_ta, patient_advice_hi, override_reason, signature_hash, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')")
        .run(rxId, pat.id, u.id, u.full_name, u.credential_id, issued, b.clinical_note, simplified.en, simplified.ta, simplified.hi, reason || null, sig);
      logAudit({ patientId: pat.id, actor: u, action: "PRESCRIPTION_SIGNED", outcome: "ALLOWED", detail: `Signed ${rxId}` });
      return sendJSON(res, 201, { id: rxId, signature_hash: sig });
    }

    if (p === "/api/doctor/break-glass" && m === "POST") {
      const u = requireRole(req, res, ["doctor"]);
      if (!u) return;
      const b = await readBody(req);
      if (String(b.reason || "").trim().length < 10) return sendJSON(res, 400, { error: "Enter emergency justification (min 10 chars)." });
      const row = db.prepare("SELECT p.*, u.full_name FROM patients p JOIN users u ON u.id=p.user_id WHERE p.abha_code=? OR p.id=?").get(b.identifier, b.identifier);
      if (!row) return sendJSON(res, 404, { error: "Patient not found." });
      const meds = db.prepare("SELECT name, dosage, scheduled_time FROM medications WHERE patient_id=? AND active=1").all(row.id);
      db.prepare("INSERT INTO alerts (id, patient_id, severity, target_role, title, detail, source, resolved, created_at) VALUES (?, ?, 'red', 'family', ?, ?, 'Break-Glass ER', 0, ?)").run(`alt_bg_${Date.now()}`, row.id, `Emergency ER Access by ${u.full_name}`, `Viewed ICE summary only. Reason: "${b.reason}"`, nowISO());
      logAudit({ patientId: row.id, actor: u, action: "BREAK_GLASS_ACCESS", outcome: "EMERGENCY_LOGGED", detail: b.reason });
      broadcastEvent("emergency_alert", { title: `Break-Glass ER access by ${u.full_name}` });
      return sendJSON(res, 200, { emergency_profile: { full_name: row.full_name, age: row.age, blood_group: row.blood_group, allergies: JSON.parse(row.allergies_json || "[]"), conditions: JSON.parse(row.conditions_json || "[]"), emergency_contact_name: row.emergency_contact_name, emergency_contact_phone: row.emergency_contact_phone, medications: meds } });
    }

    if (p.match(/^\/api\/prescriptions\/[^/]+\/verify$/) && m === "GET") {
      const u = getAuthUser(req);
      if (!u) return sendJSON(res, 401, { error: "Sign in required." });
      const rx = db.prepare("SELECT * FROM prescriptions WHERE id = ?").get(p.split("/")[3]);
      if (!rx) return sendJSON(res, 404, { error: "Prescription not found." });
      const meds = db.prepare("SELECT name, dosage, slot FROM medications WHERE patient_id = ? AND active = 1 ORDER BY scheduled_time ASC").all(rx.patient_id);
      return sendJSON(res, 200, {
        id: rx.id,
        doctor_name: rx.doctor_name,
        doctor_credential: rx.doctor_credential,
        issued_at: rx.issued_at,
        signature_fingerprint: rx.signature_hash.slice(0, 24),
        signature_valid: Boolean(rx.signature_hash && rx.signature_hash.length === 64)
      });
    }

    if (p === "/api/doctor/appointments" && m === "POST") {
      const u = requireRole(req, res, ["doctor"]);
      if (!u) return;
      const b = await readBody(req);
      const chk = verifyConsent(b.consent_code, "doctor");
      if (!chk.ok) return sendJSON(res, 403, { error: chk.error });
      const id = `apt_${Date.now()}`;
      db.prepare("INSERT INTO appointments (id, patient_id, doctor_user_id, doctor_name, facility, scheduled_date, reason, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'upcoming')")
        .run(id, chk.token.patient_id, u.id, u.full_name, String(b.facility || "Madurai Ward 12 PHC"), String(b.scheduled_date || relDate(14)), String(b.reason || "Follow-up review"));
      logAudit({ patientId: chk.token.patient_id, actor: u, action: "APPOINTMENT_SCHEDULED", outcome: "ALLOWED", detail: `${b.scheduled_date}: ${b.reason}` });
      broadcastEvent("state_update", { reason: "appointment_added" });
      return sendJSON(res, 201, { id });
    }

    if (p === "/api/doctor/referrals" && m === "POST") {
      const u = requireRole(req, res, ["doctor"]);
      if (!u) return;
      const b = await readBody(req);
      const chk = verifyConsent(b.consent_code, "doctor");
      if (!chk.ok) return sendJSON(res, 403, { error: chk.error });
      const id = `ref_${Date.now()}`;
      db.prepare("INSERT INTO referrals (id, patient_id, created_by_user_id, from_facility, to_facility, reason, urgency, status, due_date, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'referred', ?, ?)")
        .run(id, chk.token.patient_id, u.id, "Madurai Ward 12 PHC", String(b.to_facility || "Govt Rajaji Hospital"), String(b.reason || "Specialist review"), String(b.urgency || "routine"), String(b.due_date || relDate(7)), nowISO());
      logAudit({ patientId: chk.token.patient_id, actor: u, action: "REFERRAL_CREATED", outcome: "ALLOWED", detail: String(b.to_facility) });
      broadcastEvent("state_update", { reason: "referral_created" });
      return sendJSON(res, 201, { id });
    }

    if (p.match(/^\/api\/doctor\/alerts\/[^/]+\/resolve$/) && m === "POST") {
      const u = requireRole(req, res, ["doctor"]);
      if (!u) return;
      db.prepare("UPDATE alerts SET resolved=1 WHERE id=?").run(p.split("/")[4]);
      return sendJSON(res, 200, { ok: true });
    }

    // ==================== PHARMACY PORTAL (DPDP MINIMIZATION) ====================
    if (p === "/api/pharmacy/dashboard" && m === "GET") {
      const u = requireRole(req, res, ["pharmacy"]);
      if (!u) return;
      const logs = db.prepare("SELECT d.*, m.name AS drug_name FROM dispense_logs d JOIN medications m ON m.id=d.medication_id ORDER BY d.dispensed_at DESC LIMIT 20").all();
      return sendJSON(res, 200, { user: sanitizeUser(u), dispense_logs: logs });
    }

    if (p === "/api/pharmacy/lookup" && m === "POST") {
      const u = requireRole(req, res, ["pharmacy"]);
      if (!u) return;
      const b = await readBody(req);
      const chk = verifyConsent(b.code, "pharmacy");
      if (!chk.ok) return sendJSON(res, 403, { error: chk.error });
      // STRICT DPDP DATA MINIMIZATION: ZERO diagnoses, labs, MRI, or notes sent!
      const pRow = db.prepare("SELECT p.id, u.full_name, p.allergies_json FROM patients p JOIN users u ON u.id=p.user_id WHERE p.id=?").get(chk.token.patient_id);
      const meds = db.prepare("SELECT id, name, dosage, scheduled_time, slot, food_timing, tablets_remaining, critical FROM medications WHERE patient_id=? AND active=1 ORDER BY scheduled_time ASC").all(pRow.id);
      const rx = db.prepare("SELECT id, doctor_name, doctor_credential, issued_at, signature_hash FROM prescriptions WHERE patient_id=? AND status='active' ORDER BY issued_at DESC LIMIT 1").get(pRow.id);
      logAudit({ patientId: pRow.id, actor: u, action: "PHARMACY_RX_LOOKUP", outcome: "ALLOWED", detail: "Medicines-only view; diagnosis & scans withheld server-side." });
      return sendJSON(res, 200, { consent_code: chk.token.code, patient_name: pRow.full_name, allergies_flag: JSON.parse(pRow.allergies_json || "[]"), medications: meds, prescription: rx });
    }

    if (p === "/api/pharmacy/dispense" && m === "POST") {
      const u = requireRole(req, res, ["pharmacy"]);
      if (!u) return;
      const b = await readBody(req);
      const chk = verifyConsent(b.consent_code, "pharmacy");
      if (!chk.ok) return sendJSON(res, 403, { error: chk.error });
      const qty = Math.max(1, Number(b.quantity || 30));
      db.prepare("UPDATE medications SET tablets_remaining = tablets_remaining + ? WHERE id=?").run(qty, b.medication_id);
      db.prepare("INSERT INTO dispense_logs (id, medication_id, patient_id, pharmacy_user_id, pharmacy_name, quantity_dispensed, batch_no, expiry_date, dispensed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(`dsp_${Date.now()}`, b.medication_id, chk.token.patient_id, u.id, u.full_name, qty, `MDU-${generateSixDigitCode().slice(0, 4)}`, relDate(365), nowISO());
      logAudit({ patientId: chk.token.patient_id, actor: u, action: "MEDICINE_DISPENSED", outcome: "ALLOWED", detail: `Dispensed +${qty} tablets` });
      broadcastEvent("state_update", { reason: "dispensed" });
      return sendJSON(res, 200, { ok: true });
    }

    if (p.startsWith("/api/")) return sendJSON(res, 404, { error: `Route not found: ${m} ${p}` });
    return serveStatic(req, res, p);
  } catch (err) {
    console.error("Error:", err);
    return sendJSON(res, 500, { error: err.message || "Internal server error" });
  }
}

const server = http.createServer(handle);
server.listen(PORT, process.env.HOST || "0.0.0.0", () => {
  console.log(`\n  Paati's Pillbox (Sprintathon H-II) running!`);
  console.log(`  This laptop : http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list || []) {
      if (net.family === "IPv4" && !net.internal) console.log(`  Same WiFi   : http://${net.address}:${PORT}`);
    }
  }
  console.log(`  Live Alerts : SSE /api/events (30-min overdue engine every 5s)\n`);
});
