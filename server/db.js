// =====================================================================
// server/db.js — SQLite Database (14 Normalized Tables) for H-II
// Official Story: Meena (Chennai) & Paati / Mrs. Kamakshi (Madurai, 5 meds/day)
// Made-up demo data only. Zero external dependencies (Node 22.5+ / 24+).
// =====================================================================
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { hashPassword, signPrescriptionPayload } = require("./auth");

const DB_PATH = path.join(__dirname, "pillbox.db");
const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA foreign_keys = ON;");

function relDate(offsetDays) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

function nowISO() {
  return new Date().toISOString();
}

function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('patient','family','asha','doctor','pharmacy')),
      full_name TEXT NOT NULL,
      city TEXT,
      phone TEXT,
      credential_id TEXT,
      verification_status TEXT NOT NULL DEFAULT 'verified',
      assigned_ward TEXT,
      preferred_language TEXT NOT NULL DEFAULT 'en',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS patients (
      id TEXT PRIMARY KEY,
      user_id TEXT UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      caregiver_user_id TEXT REFERENCES users(id),
      abha_code TEXT,
      age INTEGER,
      gender TEXT,
      city TEXT,
      ward TEXT,
      language TEXT DEFAULT 'en',
      blood_group TEXT,
      allergies_json TEXT DEFAULT '[]',
      conditions_json TEXT DEFAULT '[]',
      emergency_contact_name TEXT,
      emergency_contact_phone TEXT
    );

    -- H-II Core: Meena configures Paati's exact medicines & HH:MM schedules here!
    CREATE TABLE IF NOT EXISTS medications (
      id TEXT PRIMARY KEY,
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      dosage TEXT NOT NULL,
      purpose TEXT,
      scheduled_time TEXT NOT NULL, -- "07:30" (24h HH:MM)
      slot TEXT NOT NULL CHECK (slot IN ('morning','afternoon','evening','night')),
      food_timing TEXT NOT NULL,
      pill_color TEXT DEFAULT '#0d9488',
      pill_shape TEXT DEFAULT 'Round tablet',
      critical INTEGER DEFAULT 0,
      tablets_remaining INTEGER DEFAULT 30,
      daily_qty INTEGER DEFAULT 1,
      instruction_en TEXT,
      instruction_ta TEXT,
      instruction_hi TEXT,
      active INTEGER DEFAULT 1,
      created_by_user_id TEXT REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    -- H-II Core: Every single scheduled dose (today + historical 28 days for exact Weekly %!)
    -- Explicit 5-state trust model: self_reported_taken | caregiver_verified | patient_not_taken | unresponsive | device_assisted
    CREATE TABLE IF NOT EXISTS dose_logs (
      id TEXT PRIMARY KEY,
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      medication_id TEXT NOT NULL REFERENCES medications(id) ON DELETE CASCADE,
      dose_date TEXT NOT NULL,      -- YYYY-MM-DD
      scheduled_time TEXT NOT NULL, -- HH:MM
      due_at TEXT NOT NULL,         -- ISO timestamp
      status TEXT NOT NULL CHECK (status IN ('pending','taken','missed')),
      verification_state TEXT NOT NULL DEFAULT 'pending', -- pending | self_reported_taken | caregiver_verified | patient_not_taken | unresponsive | device_assisted
      not_taken_reason TEXT,
      taken_at TEXT,
      taken_by_role TEXT,
      verified_by_user_id TEXT REFERENCES users(id),
      verified_by_name TEXT,
      verified_at TEXT,
      verification_method TEXT,     -- e.g. 'phone_call', 'video_call', 'pill_strip_photo'
      verification_note TEXT,
      snoozes INTEGER DEFAULT 0,
      snoozed_until TEXT,
      overdue_alert_sent INTEGER DEFAULT 0, -- 30-min alert to Meena!
      asha_alert_sent INTEGER DEFAULT 0,    -- 60-min escalation to ASHA!
      doctor_alert_sent INTEGER DEFAULT 0,  -- Critical streak escalation!
      UNIQUE(medication_id, dose_date)
    );

    CREATE TABLE IF NOT EXISTS records (
      id TEXT PRIMARY KEY,
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      record_date TEXT NOT NULL,
      record_type TEXT NOT NULL,
      test_code TEXT,
      title TEXT NOT NULL,
      facility TEXT NOT NULL,
      summary TEXT,
      cost_inr INTEGER DEFAULT 0,
      confidence TEXT DEFAULT 'high',
      original_document_data TEXT,
      original_file_name TEXT,
      uploaded_by_user_id TEXT REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS prescriptions (
      id TEXT PRIMARY KEY,
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      doctor_user_id TEXT NOT NULL REFERENCES users(id),
      doctor_name TEXT NOT NULL,
      doctor_credential TEXT NOT NULL,
      issued_at TEXT NOT NULL,
      clinical_note TEXT,
      patient_advice_en TEXT,
      patient_advice_ta TEXT,
      patient_advice_hi TEXT,
      override_reason TEXT,
      signature_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active'
    );

    CREATE TABLE IF NOT EXISTS dispense_logs (
      id TEXT PRIMARY KEY,
      medication_id TEXT NOT NULL REFERENCES medications(id) ON DELETE CASCADE,
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      pharmacy_user_id TEXT NOT NULL REFERENCES users(id),
      pharmacy_name TEXT NOT NULL,
      quantity_dispensed INTEGER NOT NULL,
      batch_no TEXT,
      expiry_date TEXT,
      dispensed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vitals (
      id TEXT PRIMARY KEY,
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      recorded_by_user_id TEXT REFERENCES users(id),
      recorded_by_role TEXT,
      systolic INTEGER,
      diastolic INTEGER,
      blood_sugar INTEGER,
      spo2 INTEGER,
      note TEXT,
      flagged_red INTEGER DEFAULT 0,
      recorded_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS voice_recordings (
      id TEXT PRIMARY KEY,
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      recorded_by_user_id TEXT REFERENCES users(id),
      is_baseline INTEGER DEFAULT 0,
      duration_sec REAL NOT NULL,
      rms_energy REAL NOT NULL,
      zero_crossing_rate REAL NOT NULL,
      voiced_ratio REAL NOT NULL,
      pause_ratio REAL NOT NULL,
      speech_rate_proxy REAL NOT NULL,
      stability_score INTEGER NOT NULL,
      deviation_pct REAL NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('baseline','normal','watch','alert')),
      findings_json TEXT DEFAULT '[]',
      deltas_json TEXT DEFAULT '{}',
      source TEXT DEFAULT 'microphone',
      note TEXT,
      recorded_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS consent_tokens (
      id TEXT PRIMARY KEY,
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      code TEXT UNIQUE NOT NULL,
      scope TEXT NOT NULL CHECK (scope IN ('doctor','pharmacy')),
      expires_at TEXT NOT NULL,
      revoked INTEGER DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS referrals (
      id TEXT PRIMARY KEY,
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      created_by_user_id TEXT REFERENCES users(id),
      from_facility TEXT NOT NULL,
      to_facility TEXT NOT NULL,
      reason TEXT NOT NULL,
      urgency TEXT NOT NULL CHECK (urgency IN ('routine','urgent','emergency')),
      status TEXT NOT NULL CHECK (status IN ('referred','reached','consulted','recovered')),
      due_date TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS appointments (
      id TEXT PRIMARY KEY,
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      doctor_user_id TEXT REFERENCES users(id),
      doctor_name TEXT NOT NULL,
      facility TEXT NOT NULL,
      scheduled_date TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'upcoming'
    );

    CREATE TABLE IF NOT EXISTS alerts (
      id TEXT PRIMARY KEY,
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      severity TEXT NOT NULL CHECK (severity IN ('green','amber','red')),
      target_role TEXT NOT NULL,
      title TEXT NOT NULL,
      detail TEXT NOT NULL,
      source TEXT NOT NULL,
      visit_note TEXT,
      resolved INTEGER DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      patient_id TEXT,
      actor_user_id TEXT,
      actor_name TEXT,
      actor_role TEXT,
      actor_credential TEXT,
      action TEXT NOT NULL,
      outcome TEXT NOT NULL,
      detail TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS password_resets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      code TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used INTEGER DEFAULT 0,
      created_at TEXT NOT NULL
    );
  `);

  // Safe migrations for existing pillbox.db files
  [
    "verification_state TEXT NOT NULL DEFAULT 'pending'",
    "not_taken_reason TEXT",
    "verified_by_user_id TEXT",
    "verified_by_name TEXT",
    "verified_at TEXT",
    "verification_method TEXT",
    "verification_note TEXT"
  ].forEach((col) => { try { db.exec(`ALTER TABLE dose_logs ADD COLUMN ${col};`); } catch {} });

  const count = db.prepare("SELECT COUNT(*) as c FROM users").get();
  if (count.c === 0) seedDemoData();
}

function logAudit({ patientId = null, actor = null, action, outcome = "ALLOWED", detail = "" }) {
  db.prepare(`
    INSERT INTO audit_logs (id, patient_id, actor_user_id, actor_name, actor_role, actor_credential, action, outcome, detail, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    "aud_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
    patientId,
    actor ? actor.id : null,
    actor ? actor.full_name : "System",
    actor ? actor.role : "system",
    actor ? (actor.credential_id || null) : null,
    action,
    outcome,
    detail,
    nowISO()
  );
}

function buildDueISO(dateStr, hhmm) {
  const [hh, mm] = String(hhmm || "08:00").split(":").map((x) => Number(x || 0));
  const d = new Date(`${dateStr}T00:00:00`);
  d.setHours(hh, mm, 0, 0);
  return d.toISOString();
}

function ensureTodayDoseLogs(patientId) {
  const today = relDate(0);
  const meds = db.prepare("SELECT * FROM medications WHERE patient_id = ? AND active = 1").all(patientId);
  const ins = db.prepare(`
    INSERT OR IGNORE INTO dose_logs (id, patient_id, medication_id, dose_date, scheduled_time, due_at, status)
    VALUES (?, ?, ?, ?, ?, ?, 'pending')
  `);
  for (const m of meds) {
    ins.run(`dl_${today}_${m.id}`, patientId, m.id, today, m.scheduled_time, buildDueISO(today, m.scheduled_time));
  }
}

function makePaperDocSVG(title, subtitle, lines) {
  const body = lines.map((l, i) => `<text x="36" y="${126 + i * 27}" font-family="Arial,sans-serif" font-size="14" fill="#1e293b">${l}</text>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="310" viewBox="0 0 600 310">
    <rect width="600" height="310" fill="#fcfdfb" stroke="#cbd5e1" stroke-width="2"/>
    <rect width="600" height="68" fill="#0b3b35"/>
    <text x="36" y="34" font-family="Arial,sans-serif" font-size="18" font-weight="bold" fill="#ffffff">${title}</text>
    <text x="36" y="54" font-family="Arial,sans-serif" font-size="12" fill="#a7f3d0">${subtitle}</text>
    ${body}
    <rect x="36" y="256" width="528" height="34" rx="6" fill="#ecfdf5" stroke="#a7f3d0"/>
    <text x="50" y="278" font-family="Arial,sans-serif" font-size="12" font-weight="bold" fill="#047857">Preserved Original Document — Paati's Pillbox / CareTrail Archive</text>
  </svg>`;
  return "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64");
}

function seedDemoData() {
  const now = nowISO();

  const insUser = db.prepare(`
    INSERT INTO users (id, email, password_hash, role, full_name, city, phone, credential_id, verification_status, assigned_ward, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insUser.run("usr_paati", "paati@pillbox.in", hashPassword("Paati@123"), "patient", "Paati (Kamakshi S.)", "Madurai", "+91 98400 20001", "CT-MDU-2041", "verified", "Ward 12", now);
  insUser.run("usr_meena", "meena@pillbox.in", hashPassword("Family@123"), "family", "Meena Krishnan", "Chennai", "+91 98400 20002", "CAREGIVER-CHENNAI", "verified", null, now);
  insUser.run("usr_asha", "rani@pillbox.in", hashPassword("Asha@123"), "asha", "Rani S. (ASHA)", "Madurai", "+91 98400 20003", "ASHA-MDU-12", "verified", "Ward 12", now);
  insUser.run("usr_doc", "dr.kavitha@pillbox.in", hashPassword("Doctor@123"), "doctor", "Dr. Kavitha R.", "Madurai", "+91 98400 20004", "TNMC-89412", "verified", null, now);
  insUser.run("usr_phr", "pharmacy@pillbox.in", hashPassword("Pharma@123"), "pharmacy", "Sri Madurai Medicals", "Madurai", "+91 98400 20005", "TN-MDU-2025-441", "verified", null, now);

  db.prepare(`
    INSERT INTO patients (id, user_id, caregiver_user_id, abha_code, age, gender, city, ward, language, blood_group, allergies_json, conditions_json, emergency_contact_name, emergency_contact_phone)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    "pat_paati", "usr_paati", "usr_meena", "91-5520-8831-2041", 74, "Female", "Anna Nagar, Madurai", "Ward 12", "en", "O+",
    JSON.stringify(["Penicillin", "NSAID Kidney Caution"]),
    JSON.stringify(["Essential Hypertension", "Type 2 Diabetes", "Hypothyroidism", "Mild Lumbar Spondylosis"]),
    "Meena Krishnan (Granddaughter, Chennai)", "+91 98400 20002"
  );

  // H-II OFFICIAL REQUIREMENT: 5 daily tablets for Paati!
  const medsSeed = [
    {
      id: "med_thyro", name: "Thyroxine 50 mcg", dosage: "1 small tablet", purpose: "Thyroid Balance",
      scheduled_time: "07:00", slot: "morning", food_timing: "Empty stomach (30 min before tea)",
      pill_color: "#f8fafc", pill_shape: "Tiny white tablet", critical: 1, tablets_remaining: 22, daily_qty: 1,
      en: "Take 1 tiny white tablet with water on an empty stomach, before morning tea.",
      ta: "காலை டீ குடிக்கும் முன் வெறும் வயிற்றில் 1 சிறிய வெள்ளை மாத்திரையை தண்ணீருடன் சாப்பிடுங்கள்.",
      hi: "सुबह चाय से पहले खाली पेट 1 छोटी सफेद गोली पानी के साथ लें।"
    },
    {
      id: "med_telmi", name: "Telmisartan 40 mg", dosage: "1 tablet", purpose: "Blood Pressure",
      scheduled_time: "08:30", slot: "morning", food_timing: "After breakfast",
      pill_color: "#99f6e4", pill_shape: "Round mint tablet", critical: 1, tablets_remaining: 11, daily_qty: 1,
      en: "Take 1 round mint tablet after breakfast for steady blood pressure.",
      ta: "காலை உணவுக்குப் பின் ரத்த அழுத்தத்திற்கு 1 பச்சை நிற மாத்திரையை சாப்பிடுங்கள்.",
      hi: "नाश्ते के बाद ब्लड प्रेशर के लिए 1 गोल गोली लें।"
    },
    {
      id: "med_metfo", name: "Metformin 500 mg", dosage: "1 tablet", purpose: "Blood Sugar",
      scheduled_time: "13:30", slot: "afternoon", food_timing: "After lunch",
      pill_color: "#fde68a", pill_shape: "Oval cream tablet", critical: 1, tablets_remaining: 5, daily_qty: 1,
      en: "Take 1 oval cream tablet right after lunch to keep sugar steady.",
      ta: "மதிய உணவுக்குப் பின் சர்க்கரை கட்டுப்பாட்டுக்கு 1 மஞ்சள் நிற மாத்திரையை சாப்பிடுங்கள்.",
      hi: "दोपहर के भोजन के बाद शुगर के लिए 1 क्रीम गोली लें।"
    },
    {
      id: "med_calc", name: "Calcium + Vitamin D3", dosage: "1 tablet", purpose: "Bone Strength",
      scheduled_time: "18:30", slot: "evening", food_timing: "After evening snack",
      pill_color: "#cbd5e1", pill_shape: "Large white tablet", critical: 0, tablets_remaining: 18, daily_qty: 1,
      en: "Take 1 calcium tablet after evening tiffin for strong bones.",
      ta: "மாலை சிற்றுண்டிக்குப் பின் எலும்பு வலிமைக்கு 1 வெள்ளை மாத்திரையை சாப்பிடுங்கள்.",
      hi: "शाम के नाश्ते के बाद हड्डियों के लिए 1 कैल्शियम गोली लें।"
    },
    {
      id: "med_atorv", name: "Atorvastatin 10 mg", dosage: "1 tablet", purpose: "Heart & Cholesterol",
      scheduled_time: "21:00", slot: "night", food_timing: "After dinner",
      pill_color: "#fca5a5", pill_shape: "Small peach tablet", critical: 1, tablets_remaining: 16, daily_qty: 1,
      en: "Take 1 small peach tablet after dinner before sleep.",
      ta: "இரவு உணவுக்குப் பின் தூங்கும் முன் இதயப் பாதுகாப்புக்கு 1 மாத்திரை சாப்பிடுங்கள்.",
      hi: "रात के खाने के बाद सोने से पहले 1 गोली लें।"
    }
  ];

  const insMed = db.prepare(`
    INSERT INTO medications (id, patient_id, name, dosage, purpose, scheduled_time, slot, food_timing, pill_color, pill_shape, critical, tablets_remaining, daily_qty, instruction_en, instruction_ta, instruction_hi, active, created_by_user_id, created_at)
    VALUES (?, 'pat_paati', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'usr_meena', ?)
  `);
  for (const m of medsSeed) {
    insMed.run(m.id, m.name, m.dosage, m.purpose, m.scheduled_time, m.slot, m.food_timing, m.pill_color, m.pill_shape, m.critical, m.tablets_remaining, m.daily_qty, m.en, m.ta, m.hi, now);
  }

  // Seed 28 days of realistic dose history so Weekly Adherence % charts look authentic!
  const insLog = db.prepare(`
    INSERT INTO dose_logs (id, patient_id, medication_id, dose_date, scheduled_time, due_at, status, taken_at, taken_by_role, overdue_alert_sent)
    VALUES (?, 'pat_paati', ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (let d = 27; d >= 1; d--) {
    const dateStr = relDate(-d);
    medsSeed.forEach((m, idx) => {
      // Deterministic pattern: ~90% week-3, ~80% week-2, ~86% this week (shows honest variance!)
      const miss =
        (d === 2 && idx === 2) ||
        (d === 3 && idx === 3) ||
        (d === 5 && idx === 2) ||
        (d === 6 && idx === 4) ||
        (d === 9 && idx === 2) ||
        (d === 10 && idx === 3) ||
        (d === 12 && idx === 0) ||
        (d === 13 && idx === 2) ||
        (d === 18 && idx === 3) ||
        (d === 21 && idx === 2) ||
        (d === 25 && idx === 4);
      const dueIso = buildDueISO(dateStr, m.scheduled_time);
      const takenIso = new Date(new Date(dueIso).getTime() + (idx * 3 + 4) * 60000).toISOString();
      insLog.run(`dl_${dateStr}_${m.id}`, m.id, dateStr, m.scheduled_time, dueIso, miss ? "missed" : "taken", miss ? null : takenIso, miss ? null : "patient", miss ? 1 : 0);
    });
  }

  // Today's 5 doses — morning first one SELF-REPORTED (awaiting caregiver cross-verify), second one PENDING (due shortly / demoable), rest pending!
  const today = relDate(0);
  const dueSoonTime = new Date(Date.now() - 12 * 60000).toISOString(); // 12 min ago (not yet 30 min overdue!)
  insLog.run(`dl_${today}_med_thyro`, "med_thyro", today, "07:00", buildDueISO(today, "07:00"), "taken", new Date(Date.now() - 3 * 3600000).toISOString(), "patient", 0);
  db.prepare("UPDATE dose_logs SET verification_state='self_reported_taken' WHERE id=?").run(`dl_${today}_med_thyro`);
  insLog.run(`dl_${today}_med_telmi`, "med_telmi", today, "08:30", dueSoonTime, "pending", null, null, 0);
  insLog.run(`dl_${today}_med_metfo`, "med_metfo", today, "13:30", new Date(Date.now() + 2 * 3600000).toISOString(), "pending", null, null, 0);
  insLog.run(`dl_${today}_med_calc`, "med_calc", today, "18:30", new Date(Date.now() + 5 * 3600000).toISOString(), "pending", null, null, 0);
  insLog.run(`dl_${today}_med_atorv`, "med_atorv", today, "21:00", new Date(Date.now() + 8 * 3600000).toISOString(), "pending", null, null, 0);
  db.prepare("UPDATE dose_logs SET verification_state='self_reported_taken' WHERE status='taken' AND verification_state='pending'").run();
  db.prepare("UPDATE dose_logs SET verification_state='unresponsive' WHERE status='missed' AND verification_state='pending'").run();

  // Records with Preserved Original Document SVGs
  const insRec = db.prepare(`
    INSERT INTO records (id, patient_id, record_date, record_type, test_code, title, facility, summary, cost_inr, confidence, original_document_data, original_file_name, uploaded_by_user_id, created_at)
    VALUES (?, 'pat_paati', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const mriSvg = makePaperDocSVG("MADURAI GOVT RAJAJI HOSPITAL — RADIOLOGY", `Patient: Kamakshi S. (74/F) · ${relDate(-9)}`, [
    "Study: MRI Lumbar Spine (T1/T2 Weighted)",
    "Findings: Mild spondylotic disc bulge at L4-L5.",
    "No acute nerve compression or fracture.",
    "Plan: Conservative care & gentle physiotherapy."
  ]);
  const labSvg = makePaperDocSVG("MEENAKSHI DIAGNOSTICS — BIOCHEMISTRY", `Patient: Kamakshi S. (74/F) · ${relDate(-24)}`, [
    "HbA1c (HPLC): 6.8% (Borderline controlled)",
    "Fasting Sugar: 122 mg/dL · Creatinine: 0.9 mg/dL",
    "TSH: 3.1 mIU/L (Within target range)"
  ]);
  insRec.run("rec_mri", relDate(-9), "imaging", "MRI_LUMBAR", "MRI Lumbar Spine", "Govt Rajaji Hospital, Madurai", "Mild L4-L5 disc bulge. Do NOT repeat within 90 days.", 4500, "high", mriSvg, "mri_lumbar_madurai.svg", "usr_meena", now);
  insRec.run("rec_hba1c", relDate(-24), "lab", "HBA1C", "HbA1c & Thyroid Panel", "Meenakshi Diagnostics", "HbA1c 6.8%, TSH 3.1 mIU/L. Well maintained on 5-pill regimen.", 850, "high", labSvg, "hba1c_thyroid.svg", "usr_meena", now);
  insRec.run("rec_cbc", relDate(-40), "lab", "CBC", "Complete Blood Count", "Madurai PHC Ward 12", "Hemoglobin 12.1 g/dL, WBC normal.", 300, "high", null, null, "usr_asha", now);

  // Active signed e-Prescription
  const issuedAt = new Date(Date.now() - 9 * 86400000).toISOString();
  const sigHash = signPrescriptionPayload({
    id: "rx_mdu_101",
    patient_id: "pat_paati",
    doctor_credential: "TNMC-89412",
    issued_at: issuedAt,
    items: medsSeed.map((m) => ({ drug_name: m.name, dose: m.dosage, slot: m.slot }))
  });
  db.prepare(`
    INSERT INTO prescriptions (id, patient_id, doctor_user_id, doctor_name, doctor_credential, issued_at, clinical_note, patient_advice_en, patient_advice_ta, patient_advice_hi, signature_hash, status)
    VALUES ('rx_mdu_101', 'pat_paati', 'usr_doc', 'Dr. Kavitha R.', 'TNMC-89412', ?, ?, ?, ?, ?, ?, 'active')
  `).run(
    issuedAt,
    "Maintain 5-tablet regimen strictly on time. Do NOT repeat MRI Lumbar Spine. Avoid NSAID painkillers (renal caution).",
    "Paati, your reports look steady. Please take all 5 tablets right on time and tap the big green button so Meena in Chennai can smile knowing you are safe.",
    "பாட்டி, உங்கள் அறிக்கைகள் நன்றாக உள்ளன. 5 மாத்திரைகளையும் நேரத்திற்குச் சாப்பிட்டு பெரிய பச்சை பொத்தானை அழுத்துங்கள் — சென்னையில் இருக்கும் மீனா நிம்மதியாக இருப்பார்.",
    "दादी, आपकी रिपोर्ट ठीक हैं। सभी 5 गोलियां समय पर लें और बड़ा हरा बटन दबाएं ताकि चेन्नई में मीना निश्चिंत रह सकें।",
    sigHash
  );

  // Vitals trend
  const insVit = db.prepare(`INSERT INTO vitals (id, patient_id, recorded_by_user_id, recorded_by_role, systolic, diastolic, blood_sugar, spo2, note, flagged_red, recorded_at) VALUES (?, 'pat_paati', ?, ?, ?, ?, ?, ?, ?, 0, ?)`);
  insVit.run("v1", "usr_asha", "asha", 148, 90, 152, 98, "After hospital discharge", relDate(-28));
  insVit.run("v2", "usr_asha", "asha", 142, 86, 138, 98, "Better consistency", relDate(-18));
  insVit.run("v3", "usr_doc", "doctor", 136, 84, 122, 99, "OPD review", relDate(-9));
  insVit.run("v4", "usr_asha", "asha", 134, 82, 126, 98, "Ward 12 visit", relDate(-2));

  // Voice as a Vital Sign history
  const insVc = db.prepare(`INSERT INTO voice_recordings (id, patient_id, recorded_by_user_id, is_baseline, duration_sec, rms_energy, zero_crossing_rate, voiced_ratio, pause_ratio, speech_rate_proxy, stability_score, deviation_pct, status, findings_json, deltas_json, source, note, recorded_at, created_at) VALUES (?, 'pat_paati', 'usr_paati', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  insVc.run("vc1", 1, 6.1, 0.145, 0.086, 0.73, 0.27, 3.6, 100, 0.0, "baseline", JSON.stringify(["Healthy resting baseline recorded in Tamil."]), JSON.stringify({ rms_energy: 0, zero_crossing_rate: 0, voiced_ratio: 0, pause_ratio: 0, speech_rate_proxy: 0 }), "seed_baseline", "Onboarding baseline", relDate(-25), now);
  insVc.run("vc2", 0, 6.0, 0.141, 0.089, 0.71, 0.29, 3.5, 96, 3.1, "normal", JSON.stringify(["Speech loudness, rhythm, and clarity match healthy baseline."]), JSON.stringify({ rms_energy: -2.8, zero_crossing_rate: 3.5, voiced_ratio: -2.7, pause_ratio: 7.4, speech_rate_proxy: -2.8 }), "microphone", "Weekly check-in", relDate(-14), now);
  insVc.run("vc3", 0, 6.4, 0.132, 0.095, 0.66, 0.34, 3.2, 85, 10.6, "normal", JSON.stringify(["Speech loudness, rhythm, and clarity match healthy baseline."]), JSON.stringify({ rms_energy: -9.0, zero_crossing_rate: 10.5, voiced_ratio: -9.6, pause_ratio: 25.9, speech_rate_proxy: -11.1 }), "microphone", "Mild evening tiredness", relDate(-4), now);

  // Active consent tokens
  db.prepare("INSERT INTO consent_tokens (id, patient_id, code, scope, expires_at, revoked, created_at) VALUES ('con_doc', 'pat_paati', '518294', 'doctor', ?, 0, ?)").run(new Date(Date.now() + 24 * 3600000).toISOString(), now);
  db.prepare("INSERT INTO consent_tokens (id, patient_id, code, scope, expires_at, revoked, created_at) VALUES ('con_phr', 'pat_paati', '642807', 'pharmacy', ?, 0, ?)").run(new Date(Date.now() + 3600000).toISOString(), now);

  // Referrals & Appointments (including 1 missed appointment alert!)
  db.prepare("INSERT INTO referrals (id, patient_id, created_by_user_id, from_facility, to_facility, reason, urgency, status, due_date, updated_at) VALUES ('ref_1', 'pat_paati', 'usr_doc', 'Madurai Ward 12 PHC', 'Govt Rajaji Hospital Ortho', 'Physiotherapy follow-up for mild lumbar disc bulge', 'routine', 'reached', ?, ?)").run(relDate(5), now);
  db.prepare("INSERT INTO appointments (id, patient_id, doctor_user_id, doctor_name, facility, scheduled_date, reason, status) VALUES ('apt_up', 'pat_paati', 'usr_doc', 'Dr. Kavitha R.', 'Madurai Ward 12 PHC', ?, 'BP, thyroid & 5-pill adherence check', 'upcoming')").run(relDate(10));
  db.prepare("INSERT INTO appointments (id, patient_id, doctor_user_id, doctor_name, facility, scheduled_date, reason, status) VALUES ('apt_ms', 'pat_paati', 'usr_doc', 'Dr. Kavitha R.', 'Madurai Ward 12 PHC', ?, 'Routine sugar panel review', 'missed')").run(relDate(-3));

  // Initial alerts
  const insAl = db.prepare("INSERT INTO alerts (id, patient_id, severity, target_role, title, detail, source, resolved, created_at) VALUES (?, 'pat_paati', ?, ?, ?, ?, ?, 0, ?)");
  insAl.run("alt_refill", "amber", "family", "Metformin 500 mg Running Low (5 left)", "Estimated to run out in 5 days. Order refill at Sri Madurai Medicals.", "Refill Monitor", now);
  insAl.run("alt_missed_apt", "amber", "family", "Missed PHC Review (3 days ago)", "Routine sugar panel review on " + relDate(-3) + " was missed. Please reschedule.", "Appointment Tracker", now);
  insAl.run("alt_asha_1", "amber", "asha", "Weekly Adherence & Refill Check", "Check Paati's Metformin pack count & record BP during Ward 12 round.", "Adherence Watch", now);

  // Audit & Dispense logs
  logAudit({ patientId: "pat_paati", actor: { id: "usr_meena", full_name: "Meena Krishnan", role: "family", credential_id: "CAREGIVER-CHENNAI" }, action: "MEDICINES_CONFIGURED", outcome: "ALLOWED", detail: "Configured Paati's 5 daily tablets with 30-min alert rule." });
  logAudit({ patientId: "pat_paati", actor: { id: "usr_doc", full_name: "Dr. Kavitha R.", role: "doctor", credential_id: "TNMC-89412" }, action: "PRESCRIPTION_SIGNED", outcome: "ALLOWED", detail: "Signed rx_mdu_101 with SHA-256 HMAC digital seal." });
  db.prepare("INSERT INTO dispense_logs (id, medication_id, patient_id, pharmacy_user_id, pharmacy_name, quantity_dispensed, batch_no, expiry_date, dispensed_at) VALUES ('dsp_1', 'med_telmi', 'pat_paati', 'usr_phr', 'Sri Madurai Medicals', 30, 'MDU-26-A9', '2028-06-30', ?)").run(relDate(-19) + "T10:15:00.000Z");
}

module.exports = { db, initDatabase, logAudit, ensureTodayDoseLogs, buildDueISO, relDate, nowISO };
