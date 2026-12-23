// =====================================================================
// public/app.js — CareTrail × Paati's Pillbox (Sprintathon H-II)
// Editorial handcrafted UI · Zero stock photos · Zero emoji UI icons
// Strict 5-state adherence truth model · Real-time SSE live alerts
// =====================================================================

const S = {
  view: "auth", // Opens directly to clean Sign In — NO wordy landing page!
  authTab: "login", // login | register | forgot
  resetStep: 1,
  resetEmail: "",
  resetHint: "",
  user: null,
  lang: "en",
  largeText: false,
  tab: "today",
  data: null,
  notifications: [],
  sseConnected: false,
  sseRef: null,
  doctorChart: null,
  pharmacyLookup: null,
  breakGlass: null,
  pendingScan: null,
  scanPreviewUrl: null,
  scanProgress: null,
  ocrLang: "eng",
  trSource: "en",
  trTarget: "ta",
  trInput: "Take Paracetamol 500mg after breakfast and after dinner for 5 days.",
  trOutput: "",
  trEngine: "",
  rxOverrideWarnings: null,
  voiceActive: false,
  voiceSec: "0.0",
  recordFilter: "all",
  rxDraft: [
    { drug_name: "Telmisartan 40 mg", dose: "1 tablet", slot: "morning", duration_days: 30 },
    { drug_name: "Metformin 500 mg", dose: "1 tablet", slot: "afternoon", duration_days: 30 }
  ]
};

function esc(v) {
  return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function fmtDate(iso) { return iso ? String(iso).slice(0, 10) : "—"; }
function fmtTime(iso) {
  if (!iso) return "—";
  try { return new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }); }
  catch { return String(iso).slice(0, 16); }
}
function t(k) { return (I18N[S.lang] && I18N[S.lang][k]) || I18N.en[k] || k; }

let toastT = null;
function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastT);
  toastT = setTimeout(() => el.classList.add("hidden"), 4200);
}
function openModal(title, html) {
  document.getElementById("modalTitle").textContent = title;
  document.getElementById("modalBody").innerHTML = html;
  document.getElementById("modalOverlay").classList.remove("hidden");
}
function closeModal() { document.getElementById("modalOverlay").classList.add("hidden"); }

// ---------------- 5-State Verification Badge Renderer ----------------
// NEVER displays a patient button tap as proof of physical ingestion!
function renderVerificationBadge(dose) {
  const vs = dose.verification_state || (dose.status === "taken" ? "self_reported_taken" : dose.status === "missed" ? "unresponsive" : "pending");
  if (vs === "caregiver_verified") {
    return `<span class="vbadge v-verified">${ICONS.shieldCheck} ${esc(t("verified_label"))}</span>`;
  }
  if (vs === "self_reported_taken") {
    return `<span class="vbadge v-self">${ICONS.check} ${esc(t("self_reported_label"))}</span>`;
  }
  if (vs === "patient_not_taken") {
    return `<span class="vbadge v-nottaken">${ICONS.x} ${esc(t("not_taken_label"))}</span>`;
  }
  if (vs === "device_assisted") {
    return `<span class="vbadge v-device">${ICONS.device} ${esc(t("device_label"))}</span>`;
  }
  if (vs === "unresponsive" || dose.is_overdue_30m) {
    return `<span class="vbadge v-unresponsive">${ICONS.alert} ${esc(t("unresponsive_label"))}${dose.minutes_overdue ? ` (${dose.minutes_overdue}m)` : ""}</span>`;
  }
  return `<span class="vbadge v-pending">${ICONS.clock} ${dose.minutes_overdue ? `Due ${dose.minutes_overdue}m ago` : esc(t("pending_label"))}</span>`;
}

// ---------------- Live SSE Connection (Zero Manual Refresh!) ----------------
function triggerDeviceNotification(title, body) {
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.notify === "function") {
      window.AndroidBridge.notify(String(title), String(body));
    }
  } catch {}
  try {
    if ("Notification" in window && Notification.permission === "granted") {
      new Notification(title, { body, icon: "/icon-192.png" });
    }
  } catch {}
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.setValueAtTime(880, ctx.currentTime + 0.14);
    g.gain.setValueAtTime(0.06, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(g); g.connect(ctx.destination);
    osc.start(); osc.stop(ctx.currentTime + 0.36);
  } catch {}
}

function enableBrowserAlerts() {
  if (!("Notification" in window)) { showToast("Notifications use in-app & Android alerts."); return; }
  Notification.requestPermission().then((res) => {
    showToast(res === "granted" ? "Alerts enabled on this device." : "Notification permission declined.");
  });
}

function connectSSE() {
  if (S.sseRef) { try { S.sseRef.close(); } catch {} }
  const es = new EventSource("/api/events");
  S.sseRef = es;
  es.addEventListener("connected", () => { S.sseConnected = true; updateLiveDot(); });
  es.addEventListener("dose_taken", async (ev) => {
    const d = JSON.parse(ev.data || "{}");
    showToast(`Live: ${d.med_name || "Dose"} logged (${d.verification_state === "caregiver_verified" ? "Caregiver verified" : "Self-reported"}).`);
    await refreshPortal();
  });
  es.addEventListener("overdue_alert", async (ev) => {
    const d = JSON.parse(ev.data || "{}");
    const msg = d.title || "Dose overdue beyond 30 minutes!";
    showToast(`ALERT: ${msg}`);
    triggerDeviceNotification("Paati's Pillbox — 30-Min Alert", msg);
    await refreshPortal();
  });
  es.addEventListener("emergency_alert", async (ev) => {
    const d = JSON.parse(ev.data || "{}");
    const msg = d.title || "Emergency alert received";
    showToast(`URGENT: ${msg}`);
    triggerDeviceNotification("URGENT — Paati's Pillbox", msg);
    await refreshPortal();
  });
  es.addEventListener("voice_alert", async () => {
    showToast("Voice Vital alert: acoustic drift detected from baseline.");
    triggerDeviceNotification("Voice Vital Alert", "Speech drift detected vs baseline.");
    await refreshPortal();
  });
  es.addEventListener("state_update", async () => { await refreshPortal(); });
  es.onerror = () => { S.sseConnected = false; updateLiveDot(); };
}
function updateLiveDot() {
  const el = document.getElementById("liveStatusLabel");
  if (el) el.textContent = S.sseConnected ? "Live sync active" : "Reconnecting…";
}

// ---------------- Bootstrap & Data Loader ----------------
async function bootstrap() {
  document.getElementById("modalClose").innerHTML = ICONS.x;
  document.getElementById("modalClose").onclick = closeModal;
  document.getElementById("modalOverlay").onclick = (e) => { if (e.target.id === "modalOverlay") closeModal(); };
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
  try {
    const me = await API.get("/api/auth/me");
    S.user = me.user;
    if (me.user.preferred_language && ["en", "ta", "hi"].includes(me.user.preferred_language)) {
      S.lang = me.user.preferred_language;
    }
    S.view = "app";
    setDefaultTab(me.user.role);
    await refreshPortal();
    connectSSE();
  } catch {
    S.view = "auth";
  }
  render();
}

async function setLanguage(lang) {
  S.lang = ["en", "ta", "hi"].includes(lang) ? lang : "en";
  render();
  if (S.user) {
    try { await API.post("/api/user/language", { language: S.lang }); } catch {}
  }
  const label = S.lang === "ta" ? "தமிழ் (Tamil)" : S.lang === "hi" ? "हिन्दी (Hindi)" : "English";
  showToast(`Language switched & saved: ${label}`);
}

function setDefaultTab(role) {
  if (role === "patient") S.tab = "today";
  else if (role === "family") S.tab = "caregiver";
  else if (role === "asha") S.tab = "queue";
  else if (role === "doctor") S.tab = "inbox";
  else S.tab = "lookup";
}

async function refreshPortal() {
  if (!S.user) return;
  const r = S.user.role;
  const ep =
    r === "patient" ? "/api/patient/dashboard"
    : r === "family" ? "/api/family/dashboard"
    : r === "asha" ? "/api/asha/dashboard"
    : r === "doctor" ? "/api/doctor/dashboard"
    : "/api/pharmacy/dashboard";
  try {
    S.data = await API.get(ep);
    const notif = await API.get("/api/notifications").catch(() => ({ notifications: [] }));
    S.notifications = notif.notifications || [];
    if (S.view === "app") render();
  } catch {}
}

// ---------------- SVG Charts ----------------
function renderVitalsSVG(vitals) {
  if (!vitals || vitals.length < 2) return `<div class="muted">Record at least 2 readings to plot trend.</div>`;
  const w = 440, h = 118, pad = 24;
  const sys = vitals.map((v) => Number(v.systolic || 0)).filter(Boolean);
  const sug = vitals.map((v) => Number(v.blood_sugar || 0)).filter(Boolean);
  const lo = Math.min(...sys, ...(sug.length ? sug : sys)) - 10;
  const hi = Math.max(...sys, ...(sug.length ? sug : sys)) + 10;
  const dx = (w - pad * 2) / Math.max(1, vitals.length - 1);
  const yp = (v) => h - pad - ((v - lo) / Math.max(1, hi - lo)) * (h - pad * 2);
  const bpLine = vitals.map((v, i) => `${pad + i * dx},${yp(v.systolic || lo)}`).join(" ");
  const sgLine = vitals.map((v, i) => `${pad + i * dx},${yp(v.blood_sugar || lo)}`).join(" ");
  return `
    <svg viewBox="0 0 ${w} ${h}" style="width:100%;max-height:135px;display:block;" role="img" aria-label="Blood pressure and blood sugar trend">
      <line x1="${pad}" y1="${pad}" x2="${w - pad}" y2="${pad}" stroke="#ddd6c8" stroke-dasharray="3 3"/>
      <line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" stroke="#ddd6c8"/>
      <polyline fill="none" stroke="#13413a" stroke-width="2.4" points="${bpLine}"/>
      <polyline fill="none" stroke="#8f530d" stroke-width="1.9" stroke-dasharray="4 3" points="${sgLine}"/>
      ${vitals.map((v, i) => `<circle cx="${pad + i * dx}" cy="${yp(v.systolic || lo)}" r="3.4" fill="#13413a"/><text x="${pad + i * dx}" y="${h - 6}" text-anchor="middle" font-size="9" fill="#65736e">${esc(String(v.recorded_at).slice(5, 10))}</text>`).join("")}
    </svg>
    <div class="row muted" style="font-size:0.74rem;margin-top:4px;">
      <span style="color:#13413a;font-weight:600;">Solid: Systolic BP (mmHg)</span>
      <span style="color:#8f530d;font-weight:600;">Dashed: Blood Sugar (mg/dL)</span>
    </div>
  `;
}

function renderVoiceTrendSVG(history) {
  if (!history || history.length < 2) return `<div class="muted">Record 2+ voice checks to plot stability.</div>`;
  const w = 440, h = 128, pad = 24;
  const dx = (w - pad * 2) / Math.max(1, history.length - 1);
  const yp = (sc) => h - pad - ((Math.max(20, Math.min(100, sc)) - 20) / 80) * (h - pad * 2);
  const pts = history.map((v, i) => `${pad + i * dx},${yp(v.stability_score)}`).join(" ");
  return `
    <svg viewBox="0 0 ${w} ${h}" style="width:100%;max-height:142px;display:block;" role="img" aria-label="Voice stability trend chart">
      <rect x="${pad}" y="${yp(100)}" width="${w - pad * 2}" height="${yp(80) - yp(100)}" fill="#e7f4ee"/>
      <rect x="${pad}" y="${yp(80)}" width="${w - pad * 2}" height="${yp(65) - yp(80)}" fill="#fcf2e3"/>
      <rect x="${pad}" y="${yp(65)}" width="${w - pad * 2}" height="${yp(20) - yp(65)}" fill="#fbeae7"/>
      <polyline fill="none" stroke="#13413a" stroke-width="2.4" points="${pts}"/>
      ${history.map((v, i) => {
        const c = v.status === "alert" ? "#a33228" : v.status === "watch" ? "#8f530d" : "#1d6448";
        return `<circle cx="${pad + i * dx}" cy="${yp(v.stability_score)}" r="4.2" fill="${c}" stroke="#fff" stroke-width="1.5"/>
          <text x="${pad + i * dx}" y="${yp(v.stability_score) - 8}" text-anchor="middle" font-size="9" font-weight="700" fill="${c}">${v.stability_score}</text>
          <text x="${pad + i * dx}" y="${h - 5}" text-anchor="middle" font-size="9" fill="#65736e">${esc(String(v.recorded_at).slice(5, 10))}</text>`;
      }).join("")}
    </svg>
  `;
}

// =====================================================================
// A. HANDCRAFTED LANDING PAGE (Zero Stock Photos · Pure SVG Diagrams)
// =====================================================================
function renderLanding() {
  return `
    <nav class="site-nav">
      <div class="site-nav-inner">
        <div class="brand-lockup" onclick="window.scrollTo({top:0,behavior:'smooth'})">
          <span class="brand-mark">${ICONS.brand}</span>
          <div>
            <div class="brand-name">CareTrail</div>
            <div class="brand-sub">Paati's Pillbox · H-II</div>
          </div>
        </div>
        <div class="nav-links">
          <a class="nav-link" href="#trust-model">Verification Model</a>
          <a class="nav-link" href="#how-it-works">How It Works</a>
          <a class="nav-link" href="#continuity">Full Continuity</a>
        </div>
        <div class="row">
          <button class="btn btn-outline btn-sm" onclick="S.authTab='login';S.view='auth';render();">Sign In</button>
          <button class="btn btn-primary btn-sm" onclick="S.authTab='register';S.view='auth';render();">Create Account</button>
        </div>
      </div>
    </nav>

    <section class="landing-hero">
      <div>
        <span class="eyebrow">Sprintathon H-II · Verified Medication Continuity</span>
        <h1 class="hero-h1">Know the <em>same hour</em> — not after a hospital visit.</h1>
        <p class="hero-lead">
          When Meena works in Chennai and her grandmother lives alone in Madurai taking five tablets a day, a phone call can never prove a dose was taken. CareTrail connects schedule setup, one-tap senior logging, 30-minute real-time caregiver alerts, and honest cross-verification inside one calm clinical workspace.
        </p>
        <div class="hero-actions">
          <button class="btn btn-primary btn-lg" onclick="S.authTab='login';S.view='auth';render();">Open Live Demo Workspace</button>
          <button class="btn btn-outline btn-lg" onclick="S.authTab='register';S.view='auth';render();">Set Up a Family Account</button>
        </div>
        <div class="hero-meta">
          <div><strong class="tabular">30 min</strong>Real-time overdue alert</div>
          <div><strong class="tabular">5 states</strong>Honest adherence truth</div>
          <div><strong class="tabular">EN · தமிழ் · हिन्दी</strong>Audio-guided care</div>
          <div><strong class="tabular">14 tables</strong>SQLite + SSE backend</div>
        </div>
      </div>

      <div class="diagram-frame">
        <div class="diagram-caption">
          <span>Patient–Caregiver Verification Loop</span>
          <span class="live-indicator"><span class="live-dot"></span> Real-time SSE</span>
        </div>
        <svg viewBox="0 0 420 296" width="100%" xmlns="http://www.w3.org/2000/svg" font-family="Plus Jakarta Sans, sans-serif">
          <rect x="12" y="14" width="176" height="72" rx="10" fill="#f6f3ed" stroke="#13413a" stroke-width="1.5"/>
          <text x="26" y="39" font-size="11" font-weight="700" fill="#13413a">CHENNAI · CAREGIVER</text>
          <text x="26" y="57" font-size="13" font-weight="600" fill="#17211f">Meena Krishnan</text>
          <text x="26" y="73" font-size="10.5" fill="#43524e">Sets 5 meds &amp; exact HH:MM times</text>

          <rect x="232" y="14" width="176" height="72" rx="10" fill="#e2eee9" stroke="#13413a" stroke-width="1.5"/>
          <text x="246" y="39" font-size="11" font-weight="700" fill="#13413a">MADURAI · PATIENT</text>
          <text x="246" y="57" font-size="13" font-weight="600" fill="#17211f">Paati (74 yrs)</text>
          <text x="246" y="73" font-size="10.5" fill="#43524e">1-tap Taken · Not Taken · Help</text>

          <path d="M188 50 L226 50" stroke="#13413a" stroke-width="1.6"/>
          <polygon points="226,46 232,50 226,54" fill="#13413a"/>

          <rect x="12" y="114" width="396" height="62" rx="10" fill="#ffffff" stroke="#c8bfae" stroke-width="1.2"/>
          <text x="26" y="138" font-size="10.5" font-weight="700" fill="#8f530d">30-MINUTE ESCALATION ENGINE (SERVER-SIDE)</text>
          <text x="26" y="158" font-size="11" fill="#43524e">Unmarked &gt;30 min → Instant SSE alert to Meena  ·  &gt;60 min → ASHA Ward visit</text>

          <path d="M320 86 L320 110" stroke="#2b6e61" stroke-width="1.6"/>
          <polygon points="316,110 320,114 324,110" fill="#2b6e61"/>

          <rect x="12" y="204" width="122" height="72" rx="10" fill="#e7f4ee" stroke="#b4dac8"/>
          <text x="24" y="229" font-size="10.5" font-weight="700" fill="#1d6448">SELF-REPORTED</text>
          <text x="24" y="246" font-size="10" fill="#43524e">Patient tap noted</text>
          <text x="24" y="261" font-size="9.5" fill="#65736e">Not proof of swallow</text>

          <rect x="149" y="204" width="122" height="72" rx="10" fill="#d9ece6" stroke="#8fc2b4"/>
          <text x="161" y="229" font-size="10.5" font-weight="700" fill="#0f4c42">CROSS-VERIFIED</text>
          <text x="161" y="246" font-size="10" fill="#43524e">Call / Video / Strip</text>
          <text x="161" y="261" font-size="9.5" fill="#65736e">Timestamped auditor</text>

          <rect x="286" y="204" width="122" height="72" rx="10" fill="#fcf2e3" stroke="#ecd0a4"/>
          <text x="298" y="229" font-size="10.5" font-weight="700" fill="#8f530d">WEEKLY %</text>
          <text x="298" y="246" font-size="10" fill="#43524e">Rolling 7d &amp; 4wk</text>
          <text x="298" y="261" font-size="9.5" fill="#65736e">Per-tablet breakdown</text>

          <path d="M210 176 L210 200" stroke="#13413a" stroke-width="1.6"/>
          <polygon points="206,200 210,204 214,200" fill="#13413a"/>
        </svg>
      </div>
    </section>

    <section class="landing-section" id="trust-model">
      <div class="section-head">
        <span class="eyebrow">Clinical Honesty Principle</span>
        <h2>A button tap is a report — never false proof.</h2>
        <p>Every dose explicitly displays one of five distinct verification states using both text and custom iconography, never colour alone.</p>
      </div>
      <div class="trust-states-row">
        <div class="state-explainer"><span class="vbadge v-self">${ICONS.check} Self-reported</span><h4>Patient tapped Taken</h4><p>Recorded transparently as a self-report until confirmed.</p></div>
        <div class="state-explainer"><span class="vbadge v-verified">${ICONS.shieldCheck} Verified</span><h4>Caregiver confirmed</h4><p>Independently verified via phone, video call, or pill-strip photo.</p></div>
        <div class="state-explainer"><span class="vbadge v-nottaken">${ICONS.x} Not taken</span><h4>Explicitly declined</h4><p>Patient reported skipping with reason; notifies caregiver at once.</p></div>
        <div class="state-explainer"><span class="vbadge v-unresponsive">${ICONS.alert} Unresponsive</span><h4>No reply in 30 min</h4><p>Server-side scheduler pushes live SSE escalation to Meena.</p></div>
        <div class="state-explainer"><span class="vbadge v-device">${ICONS.device} Device-assisted</span><h4>Smart box ready</h4><p>Reserved API state for optional future lid-sensor hardware.</p></div>
      </div>
    </section>

    <section class="landing-section" id="how-it-works">
      <div class="section-head">
        <span class="eyebrow">Visual Prescription Accessibility</span>
        <h2>Built for eyes that shouldn't have to decipher handwriting.</h2>
      </div>
      <div class="pillars-grid">
        <div class="pillar-box">
          ${pillShapeSVG("#99f6e4", "Round mint")}
          <h3>Custom Medication Symbols</h3>
          <p>Round, oval, and capsule SVGs paired with exact colour, meal-timing icon, and Tamil/Hindi/English audio playback for effortless daily recognition.</p>
        </div>
        <div class="pillar-box">
          <span style="color:var(--forest);">${ICONS.scan}</span>
          <h3>Human-Checked OCR Archive</h3>
          <p>Scan paper prescriptions and lab reports into structured timelines while preserving the original photo copy. Unclear words are flagged for human review.</p>
        </div>
        <div class="pillar-box">
          <span style="color:var(--forest);">${ICONS.wave}</span>
          <h3>Voice as a Vital Sign</h3>
          <p>Five-second browser voice checks track vocal energy, pause ratio, and rhythm against a personal baseline to flag subtle changes early (screening only).</p>
        </div>
      </div>
    </section>

    <section class="landing-section" id="continuity">
      <div class="between" style="align-items:flex-end;margin-bottom:24px;">
        <div class="section-head" style="margin-bottom:0;">
          <span class="eyebrow">Five Role-Separated Portals</span>
          <h2>One patient record, strict least-privilege access.</h2>
        </div>
        <button class="btn btn-primary" onclick="S.authTab='login';S.view='auth';render();">Try All 5 Portals</button>
      </div>
      <div class="g-3">
        <div class="panel"><h3>Patient · Paati (Madurai)</h3><p class="muted">Single-tap Taken / Not Taken / Help, visual schedule, audio instructions, voice check, 6-digit consent codes, audit log.</p></div>
        <div class="panel"><h3>Caregiver · Meena (Chennai)</h3><p class="muted">Configure medicines &amp; times, live 30-min SSE alerts, cross-verification workflow, weekly %, 4-week trend, refill reminders.</p></div>
        <div class="panel"><h3>ASHA · Doctor · Pharmacy</h3><p class="muted">Ward priority visits, duplicate MRI/CT guard, allergy overrides, Break-Glass ER, DPDP medicines-only dispensing.</p></div>
      </div>
    </section>

    <footer class="site-footer">
      <div class="site-footer-inner">
        <div>
          <strong style="color:#fff;font-family:var(--serif);font-size:1.1rem;">CareTrail · Paati's Pillbox</strong><br/>
          Sprintathon Official Statement H-II · Full-Stack Prototype (Made-up Demo Data Only)
        </div>
        <div style="text-align:right;">
          Salted scrypt Auth · HttpOnly JWT · DPDP Act 2023 Minimization<br/>
          Decision support &amp; screening only — not a medical diagnosis. Emergencies: 108.
        </div>
      </div>
    </footer>
  `;
}

// =====================================================================
// F. AUTHENTICATION SUITE (Login · Register · Forgot Password)
// =====================================================================
function renderAuth() {
  return `
    <div style="min-height:100vh;background:var(--canvas);display:flex;align-items:center;justify-content:center;padding:24px 16px;">
      <div class="auth-panel" style="max-width:460px;width:100%;">
        <div class="between mb-2">
          <div class="brand-lockup">
            <span class="brand-mark">${ICONS.brand}</span>
            <div>
              <div class="brand-name" style="font-size:1.25rem;">Paati's Pillbox</div>
              <div class="brand-sub">CareTrail · Live Sync</div>
            </div>
          </div>
          <div class="seg">
            ${["en", "ta", "hi"].map((l) => `<button class="${S.lang === l ? "active" : ""}" onclick="S.lang='${l}';render();">${l === "en" ? "EN" : l === "ta" ? "தமிழ்" : "हिन्दी"}</button>`).join("")}
          </div>
        </div>

        <div class="seg mb-2" style="width:100%;display:flex;">
          <button style="flex:1;" class="${S.authTab === "login" ? "active" : ""}" onclick="S.authTab='login';render();">Sign In</button>
          <button style="flex:1;" class="${S.authTab === "register" ? "active" : ""}" onclick="S.authTab='register';render();">Create Account</button>
          <button style="flex:1;" class="${S.authTab === "forgot" ? "active" : ""}" onclick="S.authTab='forgot';S.resetStep=1;render();">Reset</button>
        </div>
        <div id="authMsg" class="notice notice-red hidden"></div>

        ${S.authTab === "login" ? `
          <form onsubmit="submitLogin(event)">
            <div class="field"><label class="label">Email</label><input class="input" id="lEmail" type="email" required placeholder="meena@pillbox.in"/></div>
            <div class="field"><label class="label">Password</label><input class="input" id="lPass" type="password" required placeholder="Enter password"/></div>
            <button class="btn btn-primary btn-lg btn-block" type="submit">Sign In</button>
          </form>
          <div class="mt-3" style="padding-top:14px;border-top:1px solid var(--border);">
            <div class="label">Quick Account Fill</div>
            <div class="demo-grid">
              <button class="demo-tile" type="button" onclick="fillCreds('meena@pillbox.in','Family@123')"><strong>Meena · Caregiver</strong><span>Chennai</span></button>
              <button class="demo-tile" type="button" onclick="fillCreds('paati@pillbox.in','Paati@123')"><strong>Paati · Patient</strong><span>Madurai</span></button>
              <button class="demo-tile" type="button" onclick="fillCreds('rani@pillbox.in','Asha@123')"><strong>Rani · ASHA</strong><span>Ward 12</span></button>
              <button class="demo-tile" type="button" onclick="fillCreds('dr.kavitha@pillbox.in','Doctor@123')"><strong>Dr. Kavitha</strong><span>Code: 518294</span></button>
              <button class="demo-tile" type="button" style="grid-column:1/-1;" onclick="fillCreds('pharmacy@pillbox.in','Pharma@123')"><strong>Sri Madurai Medicals · Pharmacy</strong><span>Code: 642807</span></button>
            </div>
          </div>
        ` : S.authTab === "register" ? `
          <form onsubmit="submitRegister(event)">
            <div class="field"><label class="label">Role</label>
              <select class="select" id="rRole" onchange="document.getElementById('rCredWrap').classList.toggle('hidden',['patient','family'].includes(this.value));document.getElementById('rElderWrap').classList.toggle('hidden',this.value!=='family');">
                <option value="family">Family Caregiver</option>
                <option value="patient">Patient</option>
                <option value="asha">ASHA Worker</option>
                <option value="doctor">Doctor</option>
                <option value="pharmacy">Pharmacy</option>
              </select>
            </div>
            <div class="field"><label class="label">Full Name</label><input class="input" id="rName" required placeholder="Your full name"/></div>
            <div class="g-2">
              <div class="field"><label class="label">City</label><input class="input" id="rCity" placeholder="Madurai"/></div>
              <div class="field"><label class="label">Phone</label><input class="input" id="rPhone" placeholder="+91 98400 00000"/></div>
            </div>
            <div id="rElderWrap" class="field"><label class="label">Elder's Name</label><input class="input" id="rPatientName" placeholder="e.g. Grandmother Lakshmi"/></div>
            <div class="field hidden" id="rCredWrap"><label class="label">License / Registration ID</label><input class="input" id="rCred" placeholder="TNMC-12345"/></div>
            <div class="field"><label class="label">Email</label><input class="input" id="rEmail" type="email" required/></div>
            <div class="field"><label class="label">Password (8+ chars)</label><input class="input" id="rPass" type="password" minlength="8" required/></div>
            <button class="btn btn-primary btn-lg btn-block" type="submit">Create Account</button>
          </form>
        ` : S.resetStep === 1 ? `
          <form onsubmit="submitForgot(event)">
            <div class="field"><label class="label">Account Email</label><input class="input" id="fEmail" type="email" required placeholder="meena@pillbox.in"/></div>
            <button class="btn btn-primary btn-lg btn-block" type="submit">Get 6-Digit Reset Code</button>
          </form>
        ` : `
          <div class="notice notice-ok"><div>${esc(S.resetHint)}</div></div>
          <form onsubmit="submitResetPassword(event)">
            <div class="field"><label class="label">6-Digit Reset Code</label><input class="input mono" id="rstCode" required placeholder="Enter code"/></div>
            <div class="field"><label class="label">New Password (8+ chars)</label><input class="input" id="rstPass" type="password" minlength="8" required/></div>
            <button class="btn btn-primary btn-lg btn-block" type="submit">Update Password</button>
          </form>
        `}
      </div>
    </div>
  `;
}

// =====================================================================
// AUTHENTICATED WORKSPACE SHELL
// =====================================================================
function navItemsFor(role) {
  const unread = S.notifications.filter((n) => !n.resolved).length;
  if (role === "patient") return [
    { id: "today", label: t("nav_today"), icon: ICONS.pill },
    { id: "plan", label: t("nav_plan"), icon: ICONS.calendar },
    { id: "scan", label: t("nav_scan"), icon: ICONS.scan },
    { id: "translate", label: t("nav_translate"), icon: ICONS.volume },
    { id: "records", label: t("nav_records"), icon: ICONS.file },
    { id: "voice", label: t("nav_voice"), icon: ICONS.wave },
    { id: "privacy", label: t("nav_privacy"), icon: ICONS.shield },
    { id: "profile", label: t("nav_profile"), icon: ICONS.user }
  ];
  if (role === "family") return [
    { id: "caregiver", label: t("nav_caregiver"), icon: ICONS.home, count: unread },
    { id: "manage", label: t("nav_manage"), icon: ICONS.pill },
    { id: "plan", label: t("nav_plan"), icon: ICONS.calendar },
    { id: "scan", label: t("nav_scan"), icon: ICONS.scan },
    { id: "translate", label: t("nav_translate"), icon: ICONS.volume },
    { id: "records", label: t("nav_records"), icon: ICONS.file },
    { id: "notifs", label: t("nav_notifs"), icon: ICONS.bell, count: unread },
    { id: "audit", label: t("nav_audit"), icon: ICONS.shield }
  ];
  if (role === "asha") return [
    { id: "queue", label: t("nav_queue"), icon: ICONS.users, count: unread },
    { id: "vitals", label: t("nav_vitals"), icon: ICONS.wave },
    { id: "referrals", label: t("nav_referrals"), icon: ICONS.route },
    { id: "scan", label: t("nav_scan"), icon: ICONS.scan },
    { id: "translate", label: t("nav_translate"), icon: ICONS.volume }
  ];
  if (role === "doctor") return [
    { id: "inbox", label: t("nav_inbox"), icon: ICONS.alert, count: unread },
    { id: "chart", label: t("nav_chart"), icon: ICONS.steth },
    { id: "translate", label: t("nav_translate"), icon: ICONS.volume },
    { id: "breakglass", label: t("nav_breakglass"), icon: ICONS.lock },
    { id: "audit", label: t("nav_audit"), icon: ICONS.shield }
  ];
  return [
    { id: "lookup", label: t("nav_lookup"), icon: ICONS.key },
    { id: "ledger", label: t("nav_ledger"), icon: ICONS.file }
  ];
}

function renderShell() {
  const u = S.user;
  const nav = navItemsFor(u.role);
  const current = nav.find((n) => n.id === S.tab) || nav[0];
  const roleName = u.role === "patient" ? t("role_patient") : u.role === "family" ? t("role_family") : u.role === "asha" ? t("role_asha") : u.role === "doctor" ? t("role_doctor") : t("role_pharmacy");

  return `
    <div class="shell">
      <aside class="rail">
        <div>
          <div class="brand-lockup" onclick="S.tab='${nav[0].id}';render();">
            <span class="brand-mark">${ICONS.brand}</span>
            <div><div class="brand-name" style="font-size:1.12rem;">CareTrail</div><div class="brand-sub">Paati's Pillbox</div></div>
          </div>
          <div class="rail-role-tag">${ICONS.shieldCheck} ${esc(roleName)}</div>
        </div>
        <nav class="rail-nav" aria-label="Primary navigation">
          <div class="rail-label">${esc(t("workspace"))}</div>
          ${nav.map((item) => `
            <button class="rail-btn ${S.tab === item.id ? "active" : ""}" onclick="S.tab='${item.id}';render();">
              <span class="rail-btn-l">${item.icon}<span>${esc(item.label)}</span></span>
              ${item.count ? `<span class="rail-count">${item.count}</span>` : ""}
            </button>
          `).join("")}
        </nav>
        <div class="rail-foot">
          <div class="user-meta">
            <strong>${esc(u.full_name)}</strong>
            <span>${esc(u.credential_id || u.email)}</span>
          </div>
          <button class="rail-btn" onclick="doLogout()"><span class="rail-btn-l">${ICONS.logout}<span>${esc(t("sign_out"))}</span></span></button>
        </div>
      </aside>

      <div class="stage">
        <header class="stage-header">
          <div>
            <h1>${esc(current.label)}</h1>
            <p>${esc(roleName)} · <span class="live-indicator"><span class="live-dot"></span><span id="liveStatusLabel">${S.sseConnected ? esc(t("live_sync")) : esc(t("reconnecting"))}</span></span></p>
          </div>
          <div class="stage-controls">
            <button class="btn btn-outline btn-sm" onclick="enableBrowserAlerts()" title="Enable device notifications">${ICONS.bell} ${esc(t("alerts"))}</button>
            <button class="btn btn-outline btn-sm ${S.largeText ? "btn-soft" : ""}" onclick="toggleA11y()" aria-label="Toggle large text">A+</button>
            <div class="seg" role="group" aria-label="Language selector">
              ${["en", "ta", "hi"].map((l) => `<button class="${S.lang === l ? "active" : ""}" onclick="setLanguage('${l}')">${l === "en" ? "EN" : l === "ta" ? "தமிழ்" : "हिन्दी"}</button>`).join("")}
            </div>
          </div>
        </header>
        <div class="safety-strip">
          <span>${esc(t("disclaimer"))}</span>
          <span>${esc(t("tap_note"))}</span>
        </div>
        <main class="stage-body">${renderActiveTab()}</main>
      </div>
    </div>
  `;
}

function toggleA11y() {
  S.largeText = !S.largeText;
  document.documentElement.classList.toggle("a11y-large", S.largeText);
  render();
}

function renderActiveTab() {
  const r = S.user.role;
  if (S.tab === "plan") return renderVisualMedicinePlan(S.data?.today_doses || []);
  if (S.tab === "scan") return renderPrescriptionScan();
  if (S.tab === "translate") return renderLiveTranslator();
  if (S.tab === "notifs") return renderNotificationCentre();
  if (r === "patient") return renderPatientTab();
  if (r === "family") return renderFamilyTab();
  if (r === "asha") return renderAshaTab();
  if (r === "doctor") return renderDoctorTab();
  return renderPharmacyTab();
}

// =====================================================================
// B. PATIENT DASHBOARD (Elderly-First, Large Accessible Actions)
// =====================================================================
function renderPatientTab() {
  const d = S.data;
  if (!d) return `<div class="panel muted">Loading schedule…</div>`;
  const doses = d.today_doses || [];
  const nextDose = doses.find((x) => x.status === "pending");
  const doneCount = doses.filter((x) => x.status === "taken").length;

  if (S.tab === "today") {
    return `
      ${nextDose ? `
        <section class="next-dose-card">
          <div>
            <div class="row mb-2">
              <span class="eyebrow">${ICONS.clock} ${esc(t("next_reminder"))} · ${esc(nextDose.scheduled_time)}</span>
              ${nextDose.is_overdue_30m ? `<span class="vbadge v-unresponsive">${ICONS.alert} Overdue ${nextDose.minutes_overdue}m</span>` : ""}
            </div>
            <div class="row" style="align-items:center;gap:14px;">
              <div class="pill-icon-tile">${pillShapeSVG(nextDose.pill_color, nextDose.pill_shape)}</div>
              <div>
                <h2 class="serif" style="font-size:1.75rem;font-weight:500;">${esc(nextDose.med_name)}</h2>
                <div class="muted" style="font-size:0.95rem;">${esc(nextDose.dosage)} · ${esc(nextDose.food_timing)} · ${esc(nextDose.purpose)}</div>
              </div>
            </div>
            <p style="margin:12px 0 0;color:var(--ink-secondary);font-size:0.96rem;">
              ${esc(S.lang === "ta" ? nextDose.instruction_ta : S.lang === "hi" ? nextDose.instruction_hi : nextDose.instruction_en)}
            </p>
          </div>
          <div style="min-width:230px;display:flex;flex-direction:column;gap:8px;">
            <button class="btn btn-ok btn-elder" onclick="markTaken('${nextDose.id}')">${ICONS.check} ${esc(t("taken"))}</button>
            <div class="g-2" style="gap:8px;">
              <button class="btn btn-outline btn-sm" onclick="openNotTakenModal('${nextDose.id}','${esc(nextDose.med_name)}')">${ICONS.x} ${esc(t("not_taken"))}</button>
              <button class="btn btn-danger btn-sm" onclick="openHelpTriage()">${ICONS.alert} ${esc(t("need_help"))}</button>
            </div>
            <div class="g-2" style="gap:8px;">
              <button class="btn btn-soft btn-sm" onclick="speakText(${JSON.stringify(S.lang === "ta" ? nextDose.instruction_ta : S.lang === "hi" ? nextDose.instruction_hi : nextDose.instruction_en)},'${S.lang}')">${ICONS.volume} ${esc(t("listen"))}</button>
              <button class="btn btn-outline btn-sm" onclick="snoozeDose('${nextDose.id}')">${ICONS.clock} Snooze 15m</button>
            </div>
          </div>
        </section>
      ` : `<div class="notice notice-ok">${ICONS.shieldCheck}<div><strong>All ${doses.length} scheduled tablets for today are logged.</strong> Meena in Chennai sees your latest status automatically.</div></div>`}

      <div class="g-4 mb-2">
        <div class="stat"><div class="stat-k">Today's Progress</div><div class="stat-v">${doneCount}/${doses.length}</div><div class="stat-s">Self-reported or verified</div></div>
        <div class="stat"><div class="stat-k">This Week</div><div class="stat-v">${d.adherence.weekly_percent}%</div><div class="stat-s">${d.adherence.weekly_taken}/${d.adherence.weekly_total} doses</div></div>
        <div class="stat"><div class="stat-k">Voice Stability</div><div class="stat-v">${d.voice?.latest?.stability_score ?? "—"}</div><div class="stat-s">Screening score / 100</div></div>
        <div class="stat"><div class="stat-k">Latest BP</div><div class="stat-v">${d.vitals?.length ? `${d.vitals.at(-1).systolic}/${d.vitals.at(-1).diastolic}` : "—"}</div><div class="stat-s">mmHg</div></div>
      </div>

      <h2 class="serif mb-2" style="font-size:1.35rem;font-weight:500;">Today's 5-Tablet Schedule</h2>
      <div class="g-2">
        ${doses.map((x) => {
          const instr = S.lang === "ta" ? x.instruction_ta : S.lang === "hi" ? x.instruction_hi : x.instruction_en;
          const cardCls = x.verification_state === "caregiver_verified" ? "is-verified" : x.verification_state === "self_reported_taken" ? "is-self" : x.is_overdue_30m ? "is-overdue" : "";
          return `
            <div class="med-item ${cardCls}">
              <div class="between">
                <div class="row" style="gap:12px;">
                  <div class="pill-icon-tile">${pillShapeSVG(x.pill_color, x.pill_shape)}</div>
                  <div>
                    <div style="font-weight:700;font-size:1.02rem;">${esc(x.med_name)}</div>
                    <div class="muted">${ICONS.clock} <strong>${esc(x.scheduled_time)}</strong> · ${esc(x.food_timing)}</div>
                  </div>
                </div>
                ${renderVerificationBadge(x)}
              </div>
              <div class="muted">${esc(instr)}</div>
              <div class="dose-actions-3">
                <button class="btn ${x.status === "taken" ? "btn-soft" : "btn-ok"} btn-sm" ${x.status === "taken" ? "disabled" : ""} onclick="markTaken('${x.id}')">${ICONS.check} ${esc(t("taken"))}</button>
                <button class="btn btn-outline btn-sm" onclick="speakText(${JSON.stringify(instr)},'${S.lang}')">${ICONS.volume} ${esc(t("listen"))}</button>
                <button class="btn btn-outline btn-sm" onclick="openNotTakenModal('${x.id}','${esc(x.med_name)}')">${ICONS.x} ${esc(t("not_taken"))}</button>
              </div>
            </div>
          `;
        }).join("")}
      </div>
    `;
  }

  if (S.tab === "records") return renderRecordsPanel(d.records, d.duplicate_guards, "");
  if (S.tab === "voice") return renderVoicePanel(d.voice, true);
  if (S.tab === "privacy") return renderConsentAudit(d.consents, d.audit_logs);

  // Profile & Settings
  const p = d.patient;
  return `
    <div class="panel" style="max-width:680px;">
      <div class="panel-head"><div><h2>Digital Health Profile</h2><p>ABHA ID: <span class="mono">${esc(p.abha_code)}</span></p></div>
        <button class="btn btn-outline btn-sm" onclick="printICECard()">${ICONS.printer} Print Emergency Card</button>
      </div>
      <form onsubmit="saveProfile(event)">
        <div class="g-3">
          <div class="field"><label class="label">Age</label><input class="input" id="pfAge" type="number" value="${p.age}"/></div>
          <div class="field"><label class="label">Blood Group</label><select class="select" id="pfBg">${["O+", "O-", "A+", "A-", "B+", "B-", "AB+", "AB-"].map((g) => `<option ${p.blood_group === g ? "selected" : ""}>${g}</option>`).join("")}</select></div>
          <div class="field"><label class="label">Language</label><select class="select" id="pfLang"><option value="en" ${p.language === "en" ? "selected" : ""}>English</option><option value="ta" ${p.language === "ta" ? "selected" : ""}>Tamil</option><option value="hi" ${p.language === "hi" ? "selected" : ""}>Hindi</option></select></div>
        </div>
        <div class="field"><label class="label">Allergies (triggers Doctor Safety Engine)</label><input class="input" id="pfAll" value="${esc(p.allergies.join(", "))}"/></div>
        <div class="field"><label class="label">Chronic Conditions</label><input class="input" id="pfCond" value="${esc(p.conditions.join(", "))}"/></div>
        <div class="field"><label class="label">City / Ward</label><input class="input" id="pfCity" value="${esc(p.city)}"/></div>
        <button class="btn btn-primary" type="submit">Save Profile Changes</button>
      </form>
    </div>
  `;
}

// =====================================================================
// C. CAREGIVER DASHBOARD (Meena, Chennai — Real-time H-II Control)
// =====================================================================
function renderFamilyTab() {
  const d = S.data;
  if (!d?.patient) return `<div class="panel">No linked patient.</div>`;
  const a = d.adherence;
  const doses = d.today_doses || [];
  const openAlerts = (d.alerts || []).filter((x) => !x.resolved);
  const selfOnly = doses.filter((x) => x.verification_state === "self_reported_taken").length;
  const verifiedCnt = doses.filter((x) => x.verification_state === "caregiver_verified").length;
  const overdueCnt = doses.filter((x) => x.is_overdue_30m || x.verification_state === "unresponsive").length;

  if (S.tab === "caregiver") {
    return `
      ${overdueCnt || openAlerts.some((x) => x.severity === "red") ? `
        <div class="notice notice-red">${ICONS.alert}<div>
          <strong>Immediate Caregiver Attention Required:</strong>
          ${openAlerts.filter((x) => x.severity === "red").map((x) => `<div class="mt-1"><strong>${esc(x.title)}</strong> — ${esc(x.detail)}</div>`).join("") || `${overdueCnt} dose(s) have gone unanswered beyond 30 minutes.`}
        </div></div>
      ` : ""}

      <div class="g-4 mb-2">
        <div class="stat"><div class="stat-k">Weekly Adherence</div><div class="stat-v">${a.weekly_percent}%</div><div class="stat-s">${a.weekly_taken} of ${a.weekly_total} logged doses</div></div>
        <div class="stat"><div class="stat-k">Self-Reported Today</div><div class="stat-v">${selfOnly}</div><div class="stat-s">Awaiting cross-verify</div></div>
        <div class="stat"><div class="stat-k">Caregiver Verified</div><div class="stat-v">${verifiedCnt}</div><div class="stat-s">Independently confirmed</div></div>
        <div class="stat"><div class="stat-k">Unresponsive / 30m+</div><div class="stat-v" style="color:${overdueCnt ? "var(--red)" : "var(--ink)"};">${overdueCnt}</div><div class="stat-s">Live SSE alert rule</div></div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div>
            <h2>${esc(d.patient.full_name)} (${d.patient.age}y · ${esc(d.patient.city)})</h2>
            <p>${d.last_activity ? `Last activity: <strong>${esc(d.last_activity.actor_name)}</strong> — ${esc(d.last_activity.detail)} (${fmtTime(d.last_activity.created_at)})` : "Connected live via SSE"}</p>
          </div>
          <div class="row">
            <button class="btn btn-danger btn-sm" onclick="simulateOverdue30()">${ICONS.alert} Test 30-Min Alert</button>
            <button class="btn btn-outline btn-sm" onclick="resetDemoDose()">Reset</button>
          </div>
        </div>

        <div class="table-wrap">
          <table class="tbl">
            <thead><tr><th>Time</th><th>Medication</th><th>Verification Status (Honest Distinction)</th><th>Action</th></tr></thead>
            <tbody>
              ${doses.map((x) => `
                <tr>
                  <td class="tabular"><strong>${esc(x.scheduled_time)}</strong></td>
                  <td>
                    <div class="row" style="gap:9px;">
                      ${pillShapeSVG(x.pill_color, x.pill_shape)}
                      <div><strong>${esc(x.med_name)}</strong><div class="muted">${esc(x.dosage)} · ${esc(x.food_timing)}</div></div>
                    </div>
                  </td>
                  <td>
                    ${renderVerificationBadge(x)}
                    ${x.verified_by_name ? `<div class="muted mt-1" style="font-size:0.72rem;">By ${esc(x.verified_by_name)} via ${esc(x.verification_method)} · ${fmtTime(x.verified_at)}</div>` : ""}
                    ${x.not_taken_reason ? `<div class="muted mt-1" style="color:var(--red);">Reason: ${esc(x.not_taken_reason)}</div>` : ""}
                  </td>
                  <td>
                    ${x.verification_state !== "caregiver_verified"
                      ? `<button class="btn btn-soft btn-sm" onclick="openVerifyModal('${x.id}','${esc(x.med_name)}')">${ICONS.shieldCheck} Cross-Verify</button>`
                      : `<span class="muted">Confirmed</span>`}
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>

      <div class="g-2">
        <section class="panel">
          <div class="panel-head"><div><h3>7-Day Adherence Breakdown</h3><p>Updates automatically whenever Paati taps Taken</p></div></div>
          <div class="week-bars">
            ${a.daily.map((day) => `
              <div class="wbar-col">
                <span class="wbar-pct">${day.percent}%</span>
                <div class="wbar-track"><div class="wbar-fill ${day.percent < 70 ? "bad" : day.percent < 88 ? "warn" : ""}" style="height:${Math.max(4, day.percent)}%;"></div></div>
                <span class="wbar-day">${esc(day.label)}</span>
              </div>
            `).join("")}
          </div>
        </section>

        <section class="panel">
          <div class="panel-head"><div><h3>4-Week Trend &amp; Per-Tablet %</h3><p>Spots recurring skipped slots (like afternoon Metformin)</p></div></div>
          <div class="g-4 mb-2" style="gap:8px;">
            ${a.four_weeks.map((w) => `<div style="background:var(--canvas);border:1px solid var(--border);border-radius:8px;padding:9px;text-align:center;"><div class="muted" style="font-size:0.7rem;">${esc(w.label)}</div><div class="serif tabular" style="font-size:1.35rem;font-weight:600;">${w.percent}%</div></div>`).join("")}
          </div>
          ${a.per_medicine.map((m) => `
            <div style="margin-bottom:9px;">
              <div class="between" style="font-size:0.8rem;margin-bottom:3px;"><span><strong>${esc(m.name)}</strong></span><span class="tabular muted">${m.taken}/${m.total} (${m.percent}%)</span></div>
              <div style="height:7px;background:var(--stone);border-radius:999px;overflow:hidden;"><div style="height:100%;width:${m.percent}%;background:${m.percent < 80 ? "#c2781c" : "var(--forest)"};"></div></div>
            </div>
          `).join("")}
        </section>
      </div>
    `;
  }

  if (S.tab === "manage") {
    return `
      <div class="panel">
        <div class="panel-head">
          <div><h2>Set Up Paati's Medicines &amp; Exact Times</h2><p>Every change syncs immediately to Madurai via SSE</p></div>
          <button class="btn btn-primary btn-sm" onclick="openAddMedModal()">${ICONS.plus} Add Medicine</button>
        </div>
        <div class="table-wrap">
          <table class="tbl">
            <thead><tr><th>Time</th><th>Medicine</th><th>Purpose</th><th>Stock Left</th><th>Critical</th><th>Actions</th></tr></thead>
            <tbody>
              ${(d.medications || []).map((m) => `
                <tr>
                  <td class="tabular"><strong>${esc(m.scheduled_time)}</strong><div class="muted">${esc(m.slot)}</div></td>
                  <td><div class="row" style="gap:8px;">${pillShapeSVG(m.pill_color, m.pill_shape)}<div><strong>${esc(m.name)}</strong><div class="muted">${esc(m.dosage)} · ${esc(m.food_timing)}</div></div></div></td>
                  <td>${esc(m.purpose)}</td>
                  <td class="tabular">${m.tablets_remaining <= 7 ? `<span class="vbadge v-unresponsive">${m.tablets_remaining} left</span>` : `${m.tablets_remaining} tabs`}</td>
                  <td>${m.critical ? `<span class="vbadge v-nottaken">Critical</span>` : `<span class="muted">Routine</span>`}</td>
                  <td><div class="row"><button class="btn btn-outline btn-sm" onclick="openEditMedModal('${m.id}')">Edit</button><button class="btn btn-outline btn-sm" onclick="deleteMed('${m.id}')" aria-label="Remove medicine">${ICONS.trash}</button></div></td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  if (S.tab === "records") {
    return `
      <div class="g-2 mb-2">
        <section class="panel"><div class="panel-head"><div><h3>Vitals Trend</h3></div></div>${renderVitalsSVG(d.vitals)}</section>
        <section class="panel"><div class="panel-head"><div><h3>Voice Vital Screening</h3><p>Read-only trend for caregiver</p></div></div>${renderVoiceTrendSVG(d.voice?.history)}</section>
      </div>
      ${renderRecordsPanel(d.records, d.duplicate_guards, "")}
    `;
  }

  return renderAuditTable(d.audit_logs);
}

// =====================================================================
// E. VISUAL MEDICINE PLAN (Accessible Morning/Afternoon/Evening/Night)
// =====================================================================
function renderVisualMedicinePlan(doses) {
  const groups = [
    { key: "morning", label: t("morning"), icon: ICONS.sun },
    { key: "afternoon", label: t("afternoon"), icon: ICONS.sun },
    { key: "evening", label: t("evening"), icon: ICONS.sunset },
    { key: "night", label: t("night"), icon: ICONS.moon }
  ];
  return `
    <div class="notice notice-mint">${ICONS.volume}<div><strong>Visual Medicine Plan (${S.lang.toUpperCase()}):</strong> Designed for quick recognition using custom pill shapes, time-of-day symbols, meal indicators, and audio playback.</div></div>
    <div class="g-2">
      ${groups.map((g) => {
        const list = doses.filter((x) => x.slot === g.key);
        return `
          <section class="panel">
            <div class="panel-head">
              <div class="row">${g.icon}<h2 class="serif" style="font-size:1.25rem;font-weight:500;">${esc(g.label)}</h2></div>
              <span class="muted">${list.length} tablet(s)</span>
            </div>
            ${list.length ? list.map((m) => {
              const txt = S.lang === "ta" ? m.instruction_ta : S.lang === "hi" ? m.instruction_hi : m.instruction_en;
              return `
                <div class="entry-row">
                  <div class="row" style="gap:12px;">
                    <div class="pill-icon-tile">${pillShapeSVG(m.pill_color, m.pill_shape)}</div>
                    <div>
                      <strong>${esc(m.med_name)}</strong>
                      <div class="muted">${ICONS.clock} ${esc(m.scheduled_time)} · ${ICONS.meal} ${esc(m.food_timing)}</div>
                    </div>
                  </div>
                  <button class="btn btn-soft btn-sm" onclick="speakText(${JSON.stringify(txt)},'${S.lang}')">${ICONS.volume} ${esc(t("listen"))}</button>
                </div>
              `;
            }).join("") : `<div class="muted">No medicines scheduled in this period.</div>`}
          </section>
        `;
      }).join("")}
    </div>
  `;
}

// =====================================================================
// D. PRESCRIPTION SCANNING SCREEN (Human Verification Enforced)
// =====================================================================
function renderPrescriptionScan() {
  const meds = (S.pendingScan && Array.isArray(S.pendingScan.medicines)) ? S.pendingScan.medicines : [];
  const totalSlots = meds.reduce((acc, m) => acc + ((m.slots && m.slots.length) || 0), 0);
  return `
    <div class="notice notice-amber">${ICONS.alert}<div><strong>Never invents missing details:</strong> Upload a <strong>.txt report</strong>, paste plain text (like <code>Paracetamol 500mg 1-0-1</code> or <code>Amoxicillin 250mg 1-1-1-1</code>), or upload a photo. Review and confirm before auto-scheduling.</div></div>
    <div class="g-2">
      <section class="panel">
        <div class="panel-head"><div><h2>Upload or Type Prescription</h2><p>Supports plain-text (.txt), JPG / PNG photos &amp; 1-0-1 / 1-1-1-1 patterns</p></div></div>
        <div class="field">
          <label class="label">Paste / Type Plain-Text Report</label>
          <textarea class="textarea" id="rxPlainText" rows="5" placeholder="Paracetamol 500mg 1-0-1&#10;Amoxicillin 250mg 1-1-1-1&#10;Metformin 500mg 0-1-0 after food">${esc(S.scanTextInput || "")}</textarea>
          <div class="muted mt-1">
            <strong>3-part</strong> (<code>1-0-1</code>): Morning 08:00 · Afternoon 13:30 · Night 21:00<br/>
            <strong>4-part</strong> (<code>1-1-1-1</code>): Morning 08:00 · Afternoon 13:30 · Evening 18:00 · Night 21:00
          </div>
          <button class="btn btn-primary btn-block mt-2" onclick="parsePlainTextReport()">${ICONS.scan} Parse &amp; Preview Schedule</button>
        </div>
        <div class="divider" style="margin:14px 0;text-align:center;color:var(--ink-muted);font-size:0.82rem;">— OR upload a photo / .txt file —</div>
        <div class="ocr-lang-row">
          <label class="label" style="margin:0;">OCR Photo Language:</label>
          <select class="select" style="width:auto;min-width:170px;" onchange="S.ocrLang=this.value;">
            <option value="eng" ${S.ocrLang === "eng" ? "selected" : ""}>English (eng)</option>
            <option value="eng+tam" ${S.ocrLang === "eng+tam" ? "selected" : ""}>English + Tamil (eng+tam)</option>
            <option value="eng+hin" ${S.ocrLang === "eng+hin" ? "selected" : ""}>English + Hindi (eng+hin)</option>
            <option value="tam" ${S.ocrLang === "tam" ? "selected" : ""}>Tamil (tam)</option>
            <option value="hin" ${S.ocrLang === "hin" ? "selected" : ""}>Hindi (hin)</option>
          </select>
        </div>
        <label class="drop-zone" for="rxFileInput">
          <div style="color:var(--forest);margin-bottom:8px;">${ICONS.scan}</div>
          <strong>${esc(t("upload_btn"))}</strong>
          <div class="muted mt-1">Real OCR runs directly in your browser (no API key needed) · Gemini OCR used if configured</div>
          <input id="rxFileInput" type="file" accept="image/*,.txt,text/plain" class="hidden" onchange="handleScanFile(this)"/>
        </label>
        ${S.scanProgress ? `<div class="ocr-progress"><div class="ocr-progress-bar" style="width:${S.scanProgress.pct || 10}%;"></div><span>${esc(S.scanProgress.label)}</span></div>` : ""}
        ${S.scanPreviewUrl ? `<div class="mt-2"><img src="${S.scanPreviewUrl}" class="doc-img" alt="Uploaded prescription preview"/></div>` : ""}
      </section>
      <section class="panel">
        <div class="panel-head"><div><h2>OCR Extraction &amp; Human Review</h2><p>Edit any highlighted field before archiving &amp; scheduling</p></div></div>
        <div id="ocrResultBox">
          ${S.pendingScan ? `
            <div class="g-2">
              <div class="field"><label class="label">Category</label><select class="select" id="scCat"><option value="prescription" ${S.pendingScan.record_type === "prescription" ? "selected" : ""}>Prescription</option><option value="lab" ${S.pendingScan.record_type === "lab" ? "selected" : ""}>Lab Report</option><option value="imaging" ${S.pendingScan.record_type === "imaging" ? "selected" : ""}>MRI / CT Imaging</option></select></div>
              <div class="field"><label class="label">Facility</label><input class="input" id="scFac" value="${esc(S.pendingScan.facility)}"/></div>
            </div>
            <div class="field"><label class="label">Title</label><input class="input" id="scTitle" value="${esc(S.pendingScan.title)}"/></div>
            ${meds.length ? `
              <div class="panel" style="padding:12px;margin:10px 0;background:var(--bg-soft, #f7f8f5);border:1px solid var(--border, #dce2da);">
                <div style="font-weight:700;margin-bottom:8px;">Auto-Schedule Preview (${meds.length} medicine${meds.length > 1 ? "s" : ""} → ${totalSlots} daily dose slot${totalSlots > 1 ? "s" : ""})</div>
                <table style="width:100%;border-collapse:collapse;font-size:0.86rem;">
                  <thead>
                    <tr style="text-align:left;border-bottom:1px solid var(--border, #dce2da);">
                      <th style="padding:6px 4px;">Tablet</th>
                      <th style="padding:6px 4px;">Pattern</th>
                      <th style="padding:6px 4px;">Scheduled Times</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${meds.map((m) => `
                      <tr style="border-bottom:1px solid var(--border, #ebefe9);">
                        <td style="padding:6px 4px;font-weight:600;">${esc(m.name)}</td>
                        <td style="padding:6px 4px;"><code>${esc(m.pattern)}</code></td>
                        <td style="padding:6px 4px;">${(m.slots || []).map((sl) => `<div><strong>${esc(sl.label)}</strong> · ${esc(sl.scheduled_time)} <span class="muted">(${esc(sl.food_timing)})</span></div>`).join("")}</td>
                      </tr>
                    `).join("")}
                  </tbody>
                </table>
              </div>
            ` : ""}
            ${(S.pendingScan.extracted || []).map((f) => `
              <div class="field">
                <label class="label">${esc(f.field)} <span class="vbadge ${f.confidence === "high" ? "v-self" : "v-unresponsive"}">${esc(f.confidence === "high" ? "Clear" : "Unclear — verify")}</span></label>
                <input class="input ${f.confidence !== "high" ? "input-unclear" : ""}" value="${esc(f.value)}"/>
              </div>
            `).join("")}
            <button class="btn btn-primary btn-block" onclick="saveScannedRecord()">${ICONS.shieldCheck} ${meds.length ? `Confirm, Archive &amp; Auto-Schedule (${totalSlots} dose${totalSlots > 1 ? "s" : ""})` : "Confirm Verified Data &amp; Archive"}</button>
          ` : `<div class="muted" style="padding:24px 0;text-align:center;">Type/paste report text or upload a .txt/image file on the left to begin.</div>`}
        </div>
      </section>
    </div>
  `;
}

function renderLiveTranslator() {
  const langs = [
    { id: "en", label: "English" },
    { id: "ta", label: "தமிழ் (Tamil)" },
    { id: "hi", label: "हिन्दी (Hindi)" }
  ];
  return `
    <div class="g-2">
      <section class="panel">
        <div class="panel-head">
          <div>
            <h2>${esc(t("translate_title"))}</h2>
            <p>${esc(t("translate_sub"))}</p>
          </div>
        </div>
        <div class="g-2">
          <div class="field">
            <label class="label">From</label>
            <select class="select" id="trFrom" onchange="S.trSource=this.value">
              ${langs.map((l) => `<option value="${l.id}" ${S.trSource === l.id ? "selected" : ""}>${l.label}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label class="label">To</label>
            <select class="select" id="trTo" onchange="S.trTarget=this.value">
              ${langs.map((l) => `<option value="${l.id}" ${S.trTarget === l.id ? "selected" : ""}>${l.label}</option>`).join("")}
            </select>
          </div>
        </div>
        <div class="field">
          <label class="label">${esc(t("source_text"))}</label>
          <textarea class="textarea" id="trInput" rows="5" placeholder="Paste doctor advice, prescription instructions, or symptoms…">${esc(S.trInput)}</textarea>
        </div>
        <button class="btn btn-primary btn-block" onclick="runLiveTranslate()">${ICONS.scan} ${esc(t("translate_btn"))}</button>
      </section>
      <section class="panel">
        <div class="panel-head">
          <div>
            <h2>${esc(t("translated_output"))}</h2>
            <p>${S.trEngine ? `Engine: ${esc(S.trEngine)}` : "Preserves medicine names, mg values & dosage patterns"}</p>
          </div>
          ${S.trOutput ? `<button class="btn btn-soft btn-sm" onclick="speakText(${JSON.stringify(S.trOutput)},'${S.trTarget}')">${ICONS.volume} ${esc(t("listen"))}</button>` : ""}
        </div>
        <div class="translate-box">
          ${S.trOutput ? `<div style="font-size:1.1rem;line-height:1.65;">${esc(S.trOutput)}</div>` : `<div class="muted" style="padding:36px 0;text-align:center;">Translated text will appear here. Tap Listen to read it aloud.</div>`}
        </div>
      </section>
    </div>
  `;
}

async function runLiveTranslate() {
  const txt = (document.getElementById("trInput")?.value || "").trim();
  const src = document.getElementById("trFrom")?.value || "en";
  const tgt = document.getElementById("trTo")?.value || "ta";
  if (!txt) { showToast("Enter text to translate."); return; }
  S.trInput = txt; S.trSource = src; S.trTarget = tgt;
  showToast("Translating live…");
  try {
    const res = await API.post("/api/translate", { text: txt, source_lang: src, target_lang: tgt });
    S.trOutput = res.translated;
    S.trEngine = res.engine === "gemini_2.5_flash" ? "Gemini 2.5 Flash" : res.engine === "mymemory_free" ? "MyMemory Free Live API" : "Same language";
    render();
    showToast("Translation complete!");
  } catch (e) {
    showToast(e.message || "Translation failed.");
  }
}

// ---------------- Shared Panels ----------------
function renderRecordsPanel(records, guards, consentCode) {
  const list = S.recordFilter === "all" ? (records || []) : (records || []).filter((r) => r.record_type === S.recordFilter);
  return `
    <div class="panel">
      <div class="panel-head">
        <div><h2>Medical Timeline &amp; Duplicate Guard</h2><p>Original documents preserved safely (blocked from Pharmacy)</p></div>
        <div class="row">
          ${["all", "imaging", "lab", "prescription"].map((c) => `<button class="btn btn-sm ${S.recordFilter === c ? "btn-primary" : "btn-outline"}" onclick="S.recordFilter='${c}';render();">${c.toUpperCase()}</button>`).join("")}
        </div>
      </div>
      ${(guards || []).map((g) => `<div class="notice notice-amber">${ICONS.alert}<div><strong>Possible Duplicate Test: ${esc(g.test_name)}</strong> (${g.days_ago}d ago at ${esc(g.facility)}) — valid ${g.remaining_days} more days. Saves ~₹${g.saved_inr}.</div></div>`).join("")}
      <div class="timeline mt-2">
        ${list.map((r) => `
          <div class="tl-item">
            <div class="between">
              <div class="muted"><strong>${fmtDate(r.record_date)}</strong> · ${esc(r.facility)} · ${esc(r.record_type.toUpperCase())}</div>
              ${r.has_original_document ? `<button class="btn btn-outline btn-sm" onclick="viewDoc('${r.id}','${esc(consentCode)}')">${ICONS.eye} View Original</button>` : ""}
            </div>
            <div style="font-weight:700;margin-top:2px;">${esc(r.title)} ${r.cost_inr ? `<span class="vbadge v-pending">₹${r.cost_inr}</span>` : ""}</div>
            <div class="muted">${esc(r.summary)}</div>
          </div>
        `).join("") || `<div class="muted">No records in this category.</div>`}
      </div>
    </div>
  `;
}

function renderVoicePanel(voice, allowRec) {
  const latest = voice?.latest;
  return `
    <div class="notice notice-slate">${ICONS.wave}<div><strong>Voice as a Vital Sign (Screening Only):</strong> Tracks loudness, voiced ratio, pause ratio, clarity &amp; speech rhythm against Paati's own healthy baseline. Not a medical diagnosis.</div></div>
    ${allowRec ? `
      <div class="panel">
        <div class="panel-head"><div><h2>${S.voiceActive ? `Recording (${S.voiceSec}s)` : "5-Second Voice Check"}</h2><p>Speak naturally in Tamil, Hindi, or English</p></div></div>
        <canvas id="vcCanvas" class="voice-canvas" width="760" height="86"></canvas>
        <div class="row mt-2">
          ${!S.voiceActive ? `<button class="btn btn-primary" onclick="startVoice(false)">${ICONS.mic} Start Recording</button><button class="btn btn-outline btn-sm" onclick="startVoice(true)">Set New Baseline</button>` : `<button class="btn btn-danger" onclick="stopVoice()">Stop &amp; Analyze</button>`}
          <button class="btn btn-outline btn-sm" onclick="sampleVoice('normal')">Demo: Normal</button>
          <button class="btn btn-outline btn-sm" onclick="sampleVoice('drift')">Demo: Drift Alert</button>
        </div>
      </div>
    ` : ""}
    <div class="g-2">
      <div class="panel">
        <div class="panel-head"><div><h3>Latest Acoustic Comparison</h3></div>${latest ? `<span class="vbadge ${latest.status === "alert" ? "v-nottaken" : latest.status === "watch" ? "v-unresponsive" : "v-self"}">${esc(latest.status)}</span>` : ""}</div>
        ${latest ? `<div class="row"><div class="score-badge ${latest.status}">${latest.stability_score}</div><div style="flex:1;"><strong>Stability Score / 100</strong><div class="muted">Weighted drift: ${latest.deviation_pct}%</div><ul style="margin:6px 0 0;padding-left:18px;font-size:0.83rem;">${(latest.findings || []).map((f) => `<li>${esc(f)}</li>`).join("")}</ul></div></div>` : ""}
      </div>
      <div class="panel"><div class="panel-head"><div><h3>Stability Trend</h3></div></div>${renderVoiceTrendSVG(voice?.history)}</div>
    </div>
  `;
}

function renderNotificationCentre() {
  return `
    <div class="panel">
      <div class="panel-head"><div><h2>Notification Centre</h2><p>30-min overdue alerts, refill warnings, Break-Glass &amp; missed reviews</p></div></div>
      ${S.notifications.map((n) => `
        <div class="entry-row ${n.severity === "red" ? "red" : n.severity === "amber" ? "amber" : "ok"}" style="${n.resolved ? "opacity:0.6;" : ""}">
          <div style="flex:1;">
            <strong>${esc(n.title)}</strong> <span class="vbadge v-pending">${esc(n.source)}</span>
            <div class="muted mt-1">${esc(n.detail)} · ${fmtTime(n.created_at)}</div>
          </div>
          ${!n.resolved && S.user.role === "family" ? `<button class="btn btn-outline btn-sm" onclick="resolveFamAlert('${n.id}')">Mark Read</button>` : ""}
        </div>
      `).join("") || `<div class="muted">No notifications.</div>`}
    </div>
  `;
}

function renderConsentAudit(consents, logs) {
  return `
    <div class="g-2">
      <section class="panel">
        <div class="panel-head"><div><h2>Temporary 6-Digit Access Codes</h2><p>Doctor 24h full chart · Pharmacy 1h medicines-only</p></div></div>
        <div class="row mb-2">
          <button class="btn btn-primary btn-sm" onclick="newConsent('doctor')">${ICONS.key} Doctor Code (24h)</button>
          <button class="btn btn-outline btn-sm" onclick="newConsent('pharmacy')">${ICONS.pill} Pharmacy Code (1h)</button>
        </div>
        ${(consents || []).map((c) => {
          const active = !c.revoked && new Date(c.expires_at).getTime() > Date.now();
          return `<div class="entry-row"><div><span class="mono" style="font-size:1.1rem;font-weight:700;letter-spacing:0.12em;">${esc(c.code)}</span> <span class="vbadge ${active ? "v-self" : "v-nottaken"}">${c.revoked ? "Revoked" : active ? c.scope : "Expired"}</span><div class="muted">Expires ${fmtTime(c.expires_at)}</div></div>${active ? `<button class="btn btn-danger btn-sm" onclick="revokeTok('${c.id}')">Revoke</button>` : ""}</div>`;
        }).join("")}
      </section>
      <section class="panel">${renderAuditTable(logs)}</section>
    </div>
  `;
}

function renderAuditTable(logs) {
  return `
    <div class="panel-head"><div><h3>Immutable Audit Log</h3><p>Timestamped history of every read, tap, cross-verification &amp; alert</p></div></div>
    <div class="table-wrap"><table class="tbl"><thead><tr><th>Time</th><th>Actor</th><th>Event</th><th>Status</th></tr></thead><tbody>
      ${(logs || []).map((a) => `<tr><td class="muted">${fmtTime(a.created_at)}</td><td><strong>${esc(a.actor_name)}</strong><div class="muted">${esc(a.actor_role)}</div></td><td><span class="mono">${esc(a.action)}</span><div class="muted">${esc(a.detail)}</div></td><td><span class="vbadge ${a.outcome === "ALLOWED" ? "v-self" : a.outcome === "BLOCKED" ? "v-nottaken" : "v-unresponsive"}">${esc(a.outcome)}</span></td></tr>`).join("")}
    </tbody></table></div>
  `;
}

// ---------------- ASHA / Doctor / Pharmacy Portals ----------------
function renderAshaTab() {
  const d = S.data;
  if (!d) return "";
  if (S.tab === "queue") {
    return `<div class="panel"><div class="panel-head"><div><h2>Ward 12 Priority Home Visits</h2><p>Sorted Red → Amber → Green</p></div></div>
      ${(d.alerts || []).map((a) => `<div class="entry-row ${a.severity === "red" ? "red" : "amber"}" style="${a.resolved ? "opacity:0.6;" : ""}"><div><strong>${esc(a.title)}</strong><div class="muted">${esc(a.detail)}</div>${a.visit_note ? `<div class="muted" style="color:var(--ok);">Note: ${esc(a.visit_note)}</div>` : ""}</div>${!a.resolved ? `<button class="btn btn-ok btn-sm" onclick="openAshaNote('${a.id}')">Log Visit</button>` : ""}</div>`).join("")}
    </div>`;
  }
  if (S.tab === "vitals") {
    return `<div class="panel" style="max-width:580px;"><div class="panel-head"><div><h2>Record BP &amp; Blood Sugar</h2><p>Hard red rules auto-alert Dr. Kavitha &amp; Meena</p></div></div>
      <form onsubmit="submitVitals(event)"><div class="g-3"><div class="field"><label class="label">Systolic BP</label><input class="input" id="vSys" type="number" value="186" required/></div><div class="field"><label class="label">Diastolic BP</label><input class="input" id="vDia" type="number" value="122" required/></div><div class="field"><label class="label">Sugar (mg/dL)</label><input class="input" id="vSug" type="number" value="148"/></div></div>
      <div class="g-2"><div class="field"><label class="label">SpO2 %</label><input class="input" id="vSpo2" type="number" value="98"/></div><div class="field"><label class="label">Note</label><input class="input" id="vNote" value="Ward 12 check"/></div></div>
      <button class="btn btn-primary" type="submit">Save Vitals &amp; Check Red Flags</button></form><div id="vOut" class="mt-2"></div></div>`;
  }
  return `<div class="panel"><div class="panel-head"><div><h2>Hospital Referral Continuity</h2></div></div>
    ${(d.referrals || []).map((r) => `<div class="entry-row"><div><strong>${esc(r.to_facility)}</strong><div class="muted">${esc(r.reason)} · Status: <strong>${esc(r.status)}</strong></div></div>
      <button class="btn btn-outline btn-sm" onclick="advanceRef('${r.id}','${r.status === "referred" ? "reached" : r.status === "reached" ? "consulted" : "recovered"}')">Advance Stage</button></div>`).join("")}
  </div>`;
}

function renderDoctorTab() {
  const d = S.data;
  if (!d) return "";
  if (S.tab === "inbox") {
    return `<div class="notice notice-mint">${ICONS.shieldCheck}<div><strong>Calm High-Risk Inbox:</strong> Daily pill taps never spam physicians. Only critical vitals, red triage, Voice Vital alerts, and missed critical streaks appear here.</div></div>
      <div class="panel">${(d.red_queue || []).map((a) => `<div class="entry-row ${a.severity === "red" ? "red" : "amber"}" style="${a.resolved ? "opacity:0.6;" : ""}"><div><strong>${esc(a.title)}</strong><div class="muted">${esc(a.detail)} · ${esc(a.source)}</div></div>${!a.resolved ? `<button class="btn btn-outline btn-sm" onclick="ackDoc('${a.id}')">Acknowledge</button>` : ""}</div>`).join("") || `<div class="muted">Zero open high-risk alerts.</div>`}</div>`;
  }
  if (S.tab === "chart") {
    const ch = S.doctorChart;
    return `
      <div class="panel"><form class="row" onsubmit="unlockChart(event)"><input class="input mono" id="dCode" style="max-width:200px;letter-spacing:0.15em;" value="${ch ? esc(ch.consent_code) : "518294"}" required/><button class="btn btn-primary" type="submit">${ICONS.key} Open Consent-Gated Brief</button></form></div>
      ${ch ? `
        <div class="g-2">
          <div class="panel">
            <h3>${esc(ch.patient.full_name)} (${ch.patient.age}y)</h3>
            <div class="row mt-1 mb-2"><span class="vbadge v-nottaken">Allergies: ${esc(ch.patient.allergies.join(", "))}</span><span class="vbadge v-self">Weekly: ${ch.adherence.weekly_percent}%</span></div>
            ${renderVitalsSVG(ch.vitals)}
          </div>
          <div class="panel">
            <h3>Signed e-Prescription (Allergy Guard)</h3>
            <form onsubmit="signRx(event)">
              ${S.rxDraft.map((it, i) => `<div class="entry-row" style="padding:7px 9px;"><input class="input" style="flex:1;" value="${esc(it.drug_name)}" oninput="S.rxDraft[${i}].drug_name=this.value"/><input class="input" style="width:92px;" value="${esc(it.dose)}" oninput="S.rxDraft[${i}].dose=this.value"/></div>`).join("")}
              <button class="btn btn-outline btn-sm mb-2" type="button" onclick="S.rxDraft.push({drug_name:'Amoxicillin 500 mg',dose:'1 cap',slot:'morning',duration_days:5});render();">Test Allergy Block (Amoxicillin)</button>
              <textarea class="textarea mb-2" id="rxNote" rows="2" placeholder="Clinical instructions (auto EN/TA/HI)"></textarea>
              ${S.rxOverrideWarnings ? `<div class="notice notice-red">${ICONS.alert}<div>${S.rxOverrideWarnings.map((w) => `<div><strong>${esc(w.title)}:</strong> ${esc(w.message)}</div>`).join("")}<input class="input mt-2" id="rxOverride" placeholder="Mandatory clinical justification (8+ chars)…"/></div></div>` : ""}
              <button class="btn btn-primary btn-block" type="submit">${ICONS.shieldCheck} Sign &amp; Seal e-Prescription</button>
            </form>
          </div>
        </div>
        ${renderRecordsPanel(ch.records, ch.duplicate_guards, ch.consent_code)}
      ` : ""}
    `;
  }
  if (S.tab === "breakglass") {
    return `<div class="notice notice-red">${ICONS.lock}<div><strong>Emergency Break-Glass ER Protocol:</strong> Reveals minimal ICE fields only, alerts Meena immediately, and stamps permanent audit log.</div></div>
      <div class="panel" style="max-width:620px;"><form onsubmit="runBreakGlass(event)"><div class="field"><label class="label">ABHA ID</label><input class="input mono" id="bgId" value="91-5520-8831-2041" required/></div><div class="field"><label class="label">Emergency Justification (10+ chars)</label><textarea class="textarea" id="bgReason" rows="2" required placeholder="Unconscious ER arrival; verifying allergies."></textarea></div><button class="btn btn-danger" type="submit">Invoke Break-Glass Access</button></form></div>
      ${S.breakGlass ? `<div class="panel"><h3>${esc(S.breakGlass.full_name)} — Minimal ICE Profile</h3><p><strong>Blood:</strong> ${esc(S.breakGlass.blood_group)} · <strong>Allergies:</strong> ${esc(S.breakGlass.allergies.join(", "))}</p><p><strong>Contact:</strong> ${esc(S.breakGlass.emergency_contact_name)} (${esc(S.breakGlass.emergency_contact_phone)})</p></div>` : ""}`;
  }
  return `<div class="panel">${renderAuditTable(d.audit_logs)}</div>`;
}

function renderPharmacyTab() {
  const d = S.data;
  if (S.tab === "lookup") {
    const lk = S.pharmacyLookup;
    return `<div class="notice notice-slate">${ICONS.lock}<div><strong>DPDP Act Data Restrictions:</strong> Server strictly withholds diagnoses, lab reports, MRI scans, vitals, and original images from pharmacy role.</div></div>
      <div class="panel"><form class="row" onsubmit="lookupRx(event)"><input class="input mono" id="pCode" style="max-width:200px;letter-spacing:0.15em;" value="${lk ? esc(lk.consent_code) : "642807"}" required/><button class="btn btn-primary" type="submit">${ICONS.key} Lookup Medicines Only</button></form></div>
      ${lk ? `<div class="panel"><div class="between mb-2"><h3>${esc(lk.patient_name)} — Verified Dispensing List</h3><span class="vbadge v-nottaken">Allergies: ${esc(lk.allergies_flag.join(", "))}</span></div>
        <div class="table-wrap"><table class="tbl"><thead><tr><th>Medication</th><th>Schedule</th><th>Remaining</th><th>Action</th></tr></thead><tbody>
          ${lk.medications.map((m) => `<tr><td><strong>${esc(m.name)}</strong><div class="muted">${esc(m.dosage)} · ${esc(m.food_timing)}</div></td><td>${esc(m.scheduled_time)}</td><td>${m.tablets_remaining}</td><td><button class="btn btn-ok btn-sm" onclick="dispenseMed('${m.id}')">Dispense +30</button></td></tr>`).join("")}
        </tbody></table></div></div>` : ""}`;
  }
  return `<div class="panel"><div class="table-wrap"><table class="tbl"><thead><tr><th>Date</th><th>Medication</th><th>Qty</th><th>Batch</th></tr></thead><tbody>${(d?.dispense_logs || []).map((l) => `<tr><td>${fmtTime(l.dispensed_at)}</td><td><strong>${esc(l.drug_name)}</strong></td><td>${l.quantity_dispensed}</td><td class="mono">${esc(l.batch_no)}</td></tr>`).join("")}</tbody></table></div></div>`;
}

// ---------------- Event Handlers ----------------
function fillCreds(e, p) { document.getElementById("lEmail").value = e; document.getElementById("lPass").value = p; }
async function submitLogin(ev) {
  ev.preventDefault();
  const box = document.getElementById("authMsg"); box.classList.add("hidden");
  try {
    const r = await API.post("/api/auth/login", { email: document.getElementById("lEmail").value.trim(), password: document.getElementById("lPass").value });
    S.user = r.user; S.view = "app"; setDefaultTab(r.user.role); await refreshPortal(); connectSSE(); render();
  } catch (e) { box.textContent = e.message; box.classList.remove("hidden"); }
}
async function submitRegister(ev) {
  ev.preventDefault();
  const box = document.getElementById("authMsg"); box.classList.add("hidden");
  try {
    const r = await API.post("/api/auth/register", {
      full_name: document.getElementById("rName").value,
      email: document.getElementById("rEmail").value,
      password: document.getElementById("rPass").value,
      role: document.getElementById("rRole").value,
      city: document.getElementById("rCity").value,
      phone: document.getElementById("rPhone").value,
      patient_name: document.getElementById("rPatientName")?.value || "",
      credential_id: document.getElementById("rCred").value
    });
    S.user = r.user; S.view = "app"; setDefaultTab(r.user.role); await refreshPortal(); connectSSE(); render();
  } catch (e) { box.textContent = e.message; box.classList.remove("hidden"); }
}
async function submitForgot(ev) {
  ev.preventDefault();
  const email = document.getElementById("fEmail").value.trim();
  const r = await API.post("/api/auth/forgot-password", { email });
  S.resetEmail = email;
  S.resetHint = r.message;
  S.resetStep = 2;
  render();
}
async function submitResetPassword(ev) {
  ev.preventDefault();
  try {
    const r = await API.post("/api/auth/reset-password", {
      email: S.resetEmail,
      code: document.getElementById("rstCode").value.trim(),
      new_password: document.getElementById("rstPass").value
    });
    showToast(r.message);
    S.authTab = "login"; S.resetStep = 1; render();
  } catch (e) {
    const box = document.getElementById("authMsg");
    box.textContent = e.message; box.classList.remove("hidden");
  }
}
async function doLogout() {
  try { await API.post("/api/auth/logout"); } catch {}
  if (S.sseRef) { try { S.sseRef.close(); } catch {} S.sseRef = null; }
  S.user = null; S.data = null; S.view = "auth"; S.authTab = "login"; S.doctorChart = null; S.pharmacyLookup = null; render();
}
function openEditMedModal(id) {
  const m = (S.data?.medications || []).find((x) => x.id === id);
  if (!m) return;
  openModal(`Edit Medicine — ${m.name}`, `<form onsubmit="submitEditMed(event,'${m.id}')">
    <div class="field"><label class="label">Medicine Name</label><input class="input" id="emName" required value="${esc(m.name)}"/></div>
    <div class="g-2"><div class="field"><label class="label">Dosage</label><input class="input" id="emDose" value="${esc(m.dosage)}"/></div><div class="field"><label class="label">Time (24h HH:MM)</label><input class="input" id="emTime" type="time" value="${esc(m.scheduled_time)}" required/></div></div>
    <div class="g-2"><div class="field"><label class="label">Purpose</label><input class="input" id="emPurp" value="${esc(m.purpose)}"/></div><div class="field"><label class="label">Meal Timing</label><input class="input" id="emFood" value="${esc(m.food_timing)}"/></div></div>
    <div class="g-2"><div class="field"><label class="label">Stock Count</label><input class="input" id="emStock" type="number" value="${m.tablets_remaining}"/></div><div class="field" style="display:flex;align-items:end;"><label style="display:flex;gap:8px;align-items:center;"><input type="checkbox" id="emCrit" ${m.critical ? "checked" : ""}/> Critical Medicine</label></div></div>
    <button class="btn btn-primary btn-block" type="submit">Save Changes &amp; Sync Live</button>
  </form>`);
}
async function submitEditMed(ev, id) {
  ev.preventDefault();
  await API.put(`/api/medications/${id}`, {
    name: document.getElementById("emName").value,
    dosage: document.getElementById("emDose").value,
    scheduled_time: document.getElementById("emTime").value,
    purpose: document.getElementById("emPurp").value,
    food_timing: document.getElementById("emFood").value,
    tablets_remaining: Number(document.getElementById("emStock").value),
    critical: document.getElementById("emCrit").checked
  });
  closeModal(); await refreshPortal(); showToast("Medicine updated & synced live.");
}
async function markTaken(id) {
  const r = await API.post(`/api/doses/${id}/take`);
  await refreshPortal();
  showToast(r.verification_state === "self_reported_taken" ? "Logged as self-reported taken. Weekly % updated." : "Verified and logged.");
}
async function snoozeDose(id) {
  try { await API.post(`/api/doses/${id}/snooze`); await refreshPortal(); showToast("Reminder snoozed 15 minutes."); } catch (e) { showToast(e.message); }
}
function openNotTakenModal(id, name) {
  openModal(`Report Not Taken — ${name}`, `<div class="field"><label class="label">Reason (sent to caregiver Meena immediately)</label><select class="select" id="ntReason"><option>Feeling unwell / dizzy</option><option>Out of tablets</option><option>Stomach upset</option><option>Taking later after meal</option></select></div><button class="btn btn-danger btn-block" onclick="submitNotTaken('${id}')">Submit Not Taken Report</button>`);
}
async function submitNotTaken(id) {
  await API.post(`/api/doses/${id}/not-taken`, { reason: document.getElementById("ntReason").value });
  closeModal(); await refreshPortal(); showToast("Marked NOT taken — Meena notified immediately.");
}
function openVerifyModal(id, name) {
  openModal(`Independent Cross-Verification — ${name}`, `<div class="notice notice-mint">${ICONS.shieldCheck}<div>Only mark as verified after checking independently — never treat a button tap as ingestion proof.</div></div><div class="field"><label class="label">Verification Method</label><select class="select" id="vfMethod"><option value="phone_call">Phone Call Confirmation</option><option value="video_call">Video Call Visual Check</option><option value="pill_strip_photo">Weekly Pill-Strip Photo Audit</option><option value="in_person">In-Person Check</option></select></div><div class="field"><label class="label">Verification Note</label><input class="input" id="vfNote" placeholder="e.g. Verified empty blister pocket on video call"/></div><button class="btn btn-primary btn-block" onclick="submitVerify('${id}')">Confirm Independent Verification</button>`);
}
async function submitVerify(id) {
  await API.post(`/api/doses/${id}/verify`, { method: document.getElementById("vfMethod").value, note: document.getElementById("vfNote").value });
  closeModal(); await refreshPortal(); showToast("Dose marked Caregiver Verified.");
}
function openAddMedModal() {
  openModal("Add Medicine & Scheduled Time", `<form onsubmit="submitAddMed(event)"><div class="field"><label class="label">Medicine Name</label><input class="input" id="nmName" required placeholder="e.g. Aspirin 75 mg"/></div><div class="g-2"><div class="field"><label class="label">Dosage</label><input class="input" id="nmDose" value="1 tablet"/></div><div class="field"><label class="label">Time (24h HH:MM)</label><input class="input" id="nmTime" type="time" value="10:00" required/></div></div><div class="g-2"><div class="field"><label class="label">Purpose</label><input class="input" id="nmPurp" placeholder="Heart care"/></div><div class="field"><label class="label">Meal Timing</label><input class="input" id="nmFood" value="After breakfast"/></div></div><div class="g-2"><div class="field"><label class="label">Stock Count</label><input class="input" id="nmStock" type="number" value="30"/></div><div class="field" style="display:flex;align-items:end;"><label style="display:flex;gap:8px;align-items:center;"><input type="checkbox" id="nmCrit"/> Critical Medicine</label></div></div><button class="btn btn-primary btn-block" type="submit">Save &amp; Sync to Paati's Device</button></form>`);
}
async function submitAddMed(ev) {
  ev.preventDefault();
  await API.post("/api/medications", { name: document.getElementById("nmName").value, dosage: document.getElementById("nmDose").value, scheduled_time: document.getElementById("nmTime").value, purpose: document.getElementById("nmPurp").value, food_timing: document.getElementById("nmFood").value, tablets_remaining: Number(document.getElementById("nmStock").value), critical: document.getElementById("nmCrit").checked });
  closeModal(); await refreshPortal(); showToast("Medicine added & synced live.");
}
async function deleteMed(id) { await API.del(`/api/medications/${id}`); await refreshPortal(); showToast("Medicine removed."); }
async function simulateOverdue30() {
  try { await API.post("/api/demo/simulate-overdue", {}); await refreshPortal(); } catch (e) { showToast(e.message); }
}
async function resetDemoDose() { await API.post("/api/demo/reset-pending-dose", {}); await refreshPortal(); showToast("Demo dose reset cleanly."); }
async function resolveFamAlert(id) { await API.post(`/api/family/alerts/${id}/resolve`); await refreshPortal(); }
async function newConsent(scope) { const r = await API.post("/api/patient/consent", { scope }); await refreshPortal(); showToast(`Created ${scope} code: ${r.code}`); }
async function revokeTok(id) { await API.post(`/api/patient/consent/${id}/revoke`); await refreshPortal(); showToast("Token revoked immediately."); }
async function saveProfile(ev) {
  ev.preventDefault();
  await API.post("/api/patient/profile", { age: Number(document.getElementById("pfAge").value), blood_group: document.getElementById("pfBg").value, language: document.getElementById("pfLang").value, allergies: document.getElementById("pfAll").value, conditions: document.getElementById("pfCond").value, city: document.getElementById("pfCity").value });
  S.lang = document.getElementById("pfLang").value; await refreshPortal(); showToast("Health profile updated.");
}
async function parsePlainTextReport() {
  const txt = (document.getElementById("rxPlainText")?.value || "").trim();
  if (!txt) { showToast("Please type or paste a report line like: Paracetamol 500mg 1-0-1"); return; }
  S.scanTextInput = txt;
  S.scanPreviewUrl = null;
  const res = await API.post("/api/ai/scan", { raw_text: txt, language: S.lang });
  S.pendingScan = { ...res, original_document_data: null, original_file_name: "plain-text-report.txt" };
  render();
}
async function handleScanFile(input) {
  const f = input.files?.[0]; if (!f) return;
  const isText = (f.type && f.type.startsWith("text/")) || /\.txt$/i.test(f.name || "");
  const rd = new FileReader();
  if (isText) {
    rd.onload = async () => {
      const txt = String(rd.result || "");
      S.scanTextInput = txt;
      S.scanPreviewUrl = null;
      const res = await API.post("/api/ai/scan", { raw_text: txt, mime_type: "text/plain", language: S.lang, file_name: f.name });
      S.pendingScan = { ...res, original_document_data: null, original_file_name: f.name };
      render();
    };
    rd.readAsText(f);
    return;
  }
  rd.onload = async () => {
    const dataUrl = String(rd.result);
    S.scanPreviewUrl = dataUrl;
    S.scanProgress = { pct: 15, label: "Uploading & checking OCR…" };
    render();
    let res = await API.post("/api/ai/scan", { base64: dataUrl.split(",")[1] || "", mime_type: f.type, language: S.lang, file_name: f.name });

    // If no backend Gemini key is configured, run REAL Tesseract.js OCR right in the browser!
    if (res.mode === "needs_key_or_text" && window.Tesseract) {
      try {
        S.scanProgress = { pct: 25, label: `Loading ${S.ocrLang} OCR model…` };
        render();
        const ocr = await window.Tesseract.recognize(dataUrl, S.ocrLang || "eng", {
          logger: (m) => {
            if (m.status === "recognizing text") {
              const pct = Math.max(25, Math.min(96, Math.round((m.progress || 0) * 100)));
              S.scanProgress = { pct, label: `Reading image text (OCR)… ${pct}%` };
              render();
            }
          }
        });
        const extractedText = String(ocr?.data?.text || "").trim();
        S.scanTextInput = extractedText;
        if (extractedText) {
          res = await API.post("/api/ai/scan", { raw_text: extractedText, mime_type: "text/plain", language: S.lang, file_name: f.name });
          res.mode = "browser_tesseract_ocr";
          res.title = `OCR Scan: ${f.name}`;
        }
        showToast(extractedText ? "Real OCR complete! Review extracted tablets." : "No readable text detected — try typing it in the box.");
      } catch (err) {
        showToast(`Browser OCR error: ${err.message || err}`);
      }
    }
    S.scanProgress = null;
    S.pendingScan = { ...res, original_document_data: dataUrl, original_file_name: f.name };
    render();
  };
  rd.readAsDataURL(f);
}
async function saveScannedRecord() {
  const p = S.pendingScan; if (!p) return;
  await API.post("/api/records", {
    title: document.getElementById("scTitle").value,
    facility: document.getElementById("scFac").value,
    record_type: document.getElementById("scCat").value,
    test_code: p.test_code,
    summary: p.summary,
    original_document_data: p.original_document_data,
    original_file_name: p.original_file_name
  });
  let schedCount = 0;
  if (Array.isArray(p.medicines) && p.medicines.length > 0) {
    const bulkRes = await API.post("/api/medications/bulk-schedule", { medicines: p.medicines });
    schedCount = bulkRes.created_count || 0;
  }
  S.pendingScan = null; S.scanPreviewUrl = null; S.scanTextInput = "";
  await refreshPortal();
  showToast(schedCount > 0 ? `Archived & auto-scheduled ${schedCount} dose slot(s) live!` : "Verified record & original document archived.");
}
async function viewDoc(id, code) {
  try { const r = await API.get(`/api/records/${id}/document${code ? `?code=${encodeURIComponent(code)}` : ""}`); openModal(`Original Paper — ${r.title}`, `<img src="${r.data_url}" class="doc-img" alt="Original medical report"/>`); } catch (e) { showToast(e.message); }
}
async function startVoice(setBase) {
  S._vBase = setBase; S.voiceActive = true; render();
  try { await VoiceVital.start(document.getElementById("vcCanvas"), (s) => { S.voiceSec = s; }); } catch (e) { S.voiceActive = false; render(); showToast(e.message); }
}
async function stopVoice() {
  const m = await VoiceVital.stop(); S.voiceActive = false;
  if (m) { const r = await API.post("/api/patient/voice", { ...m, set_baseline: Boolean(S._vBase) }); await refreshPortal(); showToast(`Voice analyzed: ${r.stability_score}/100 (${r.status}).`); }
  else render();
}
async function sampleVoice(kind) {
  const s = kind === "drift"
    ? { duration_sec: 7.4, rms_energy: 0.088, zero_crossing_rate: 0.130, voiced_ratio: 0.50, pause_ratio: 0.50, speech_rate_proxy: 2.2, source: "demo_sample" }
    : { duration_sec: 6.1, rms_energy: 0.142, zero_crossing_rate: 0.088, voiced_ratio: 0.72, pause_ratio: 0.28, speech_rate_proxy: 3.5, source: "demo_sample" };
  const r = await API.post("/api/patient/voice", s); await refreshPortal(); showToast(`Voice check: ${r.stability_score}/100 (${r.status}).`);
}
function openHelpTriage() {
  openModal("Safety Check (Not a Diagnosis)", `<label class="entry-row"><span>Chest pain spreading to arm/jaw</span><input type="checkbox" id="h1"/></label><label class="entry-row"><span>Heavy sweating or breathless</span><input type="checkbox" id="h2"/></label><label class="entry-row"><span>Sudden weakness or numbness</span><input type="checkbox" id="h3"/></label><button class="btn btn-danger btn-block mt-2" onclick="submitHelp()">Evaluate Safest Step</button><div id="hOut" class="mt-2"></div>`);
}
async function submitHelp() {
  const r = await API.post("/api/patient/triage", { chest: document.getElementById("h1").checked, breath: document.getElementById("h2").checked, numb: document.getElementById("h3").checked });
  document.getElementById("hOut").innerHTML = `<div class="notice ${r.level === "red" ? "notice-red" : "notice-amber"}">${esc(r.message)}</div>`;
}
function openAshaNote(id) { openModal("Log Home Visit Note", `<textarea class="textarea" id="anText" rows="3" placeholder="Checked BP, confirmed tablet stock."></textarea><button class="btn btn-ok btn-block mt-2" onclick="saveAshaNote('${id}')">Complete Visit</button>`); }
async function saveAshaNote(id) { await API.post(`/api/asha/alerts/${id}/resolve`, { visit_note: document.getElementById("anText").value }); closeModal(); await refreshPortal(); }
async function submitVitals(ev) {
  ev.preventDefault();
  const r = await API.post("/api/asha/vitals", { systolic: document.getElementById("vSys").value, diastolic: document.getElementById("vDia").value, blood_sugar: document.getElementById("vSug").value, spo2: document.getElementById("vSpo2").value, note: document.getElementById("vNote").value });
  document.getElementById("vOut").innerHTML = r.red_flags.length ? `<div class="notice notice-red">${r.red_flags.map(esc).join("<br/>")}</div>` : `<div class="notice notice-ok">Vitals saved normally.</div>`;
}
async function advanceRef(id, status) { await API.post(`/api/referrals/${id}/status`, { status }); await refreshPortal(); showToast(`Referral marked ${status}.`); }
async function ackDoc(id) { await API.post(`/api/doctor/alerts/${id}/resolve`); await refreshPortal(); }
async function unlockChart(ev) { ev.preventDefault(); try { S.doctorChart = await API.post("/api/doctor/patient-access", { code: document.getElementById("dCode").value }); S.rxOverrideWarnings = null; render(); } catch (e) { showToast(e.message); } }
async function signRx(ev) {
  ev.preventDefault();
  try {
    const ov = document.getElementById("rxOverride");
    await API.post("/api/doctor/prescriptions", { consent_code: S.doctorChart.consent_code, items: S.rxDraft, clinical_note: document.getElementById("rxNote").value, override_reason: ov ? ov.value : "" });
    S.rxOverrideWarnings = null; showToast("Signed & sealed e-Prescription published."); render();
  } catch (e) { if (e.status === 409) { S.rxOverrideWarnings = e.payload.warnings; render(); } else showToast(e.message); }
}
async function runBreakGlass(ev) { ev.preventDefault(); try { const r = await API.post("/api/doctor/break-glass", { identifier: document.getElementById("bgId").value, reason: document.getElementById("bgReason").value }); S.breakGlass = r.emergency_profile; render(); showToast("Break-Glass logged & caregiver alerted."); } catch (e) { showToast(e.message); } }
async function lookupRx(ev) { ev.preventDefault(); try { S.pharmacyLookup = await API.post("/api/pharmacy/lookup", { code: document.getElementById("pCode").value }); render(); } catch (e) { showToast(e.message); } }
async function dispenseMed(id) { await API.post("/api/pharmacy/dispense", { consent_code: S.pharmacyLookup.consent_code, medication_id: id, quantity: 30 }); S.pharmacyLookup = await API.post("/api/pharmacy/lookup", { code: S.pharmacyLookup.consent_code }); await refreshPortal(); showToast("Dispensed +30 tablets."); }
function printICECard() {
  const p = S.data.patient;
  document.getElementById("printMount").innerHTML = `<div class="ice-sheet"><h2>CareTrail Emergency ICE Card</h2><p><strong>Patient:</strong> ${esc(p.full_name || S.user.full_name)} (${p.age}y, Blood: ${esc(p.blood_group)})</p><p><strong>ABHA:</strong> ${esc(p.abha_code)}</p><p><strong>Allergies:</strong> ${esc(p.allergies.join(", "))}</p><p><strong>Emergency Contact:</strong> ${esc(p.emergency_contact_name)} (${esc(p.emergency_contact_phone)})</p></div>`;
  window.print();
}

function render() {
  document.getElementById("app").innerHTML = S.view === "app" && S.user ? renderShell() : renderAuth();
}
document.addEventListener("DOMContentLoaded", bootstrap);
