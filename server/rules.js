// =====================================================================
// server/rules.js — Deterministic Clinical Safety & Adherence Rules
// =====================================================================

const TEST_VALIDITY_RULES = {
  MRI_LUMBAR: { name: "MRI Lumbar Spine", category: "imaging", validDays: 90, avgCostINR: 4500 },
  MRI_BRAIN: { name: "MRI Brain", category: "imaging", validDays: 90, avgCostINR: 5200 },
  CT_CHEST: { name: "CT Chest", category: "imaging", validDays: 90, avgCostINR: 3500 },
  HBA1C: { name: "HbA1c Diabetes Panel", category: "lab", validDays: 90, avgCostINR: 450 },
  CBC: { name: "Complete Blood Count (CBC)", category: "lab", validDays: 30, avgCostINR: 300 },
  TSH: { name: "Thyroid Profile (TSH)", category: "lab", validDays: 90, avgCostINR: 400 },
  LIPID: { name: "Lipid Profile", category: "lab", validDays: 180, avgCostINR: 550 }
};

const ALLERGY_CONFLICT_RULES = [
  {
    allergyMatch: "penicillin",
    label: "Penicillin Allergy",
    severity: "high",
    keywords: ["penicillin", "amoxicillin", "augmentin", "ampicillin"],
    guidance: "Documented anaphylaxis/allergy risk. Select a non-penicillin alternative."
  },
  {
    allergyMatch: "sulfa",
    label: "Sulfa Allergy",
    severity: "high",
    keywords: ["sulfa", "bactrim", "cotrimoxazole", "sulfamethoxazole"],
    guidance: "Documented sulfa hypersensitivity."
  },
  {
    allergyMatch: "nsaid",
    label: "NSAID Kidney Caution",
    severity: "high",
    keywords: ["diclofenac", "ibuprofen", "aceclofenac", "ketorolac", "naproxen"],
    guidance: "Renal caution documented — avoid NSAIDs or justify carefully."
  }
];

function daysAgo(isoDate) {
  const then = new Date(isoDate + "T00:00:00Z");
  const now = new Date();
  now.setUTCHours(0, 0, 0, 0);
  return Math.max(0, Math.round((now - then) / 86400000));
}

function computeDuplicateTestGuards(records) {
  const seen = new Set();
  const out = [];
  const sorted = [...records].sort((a, b) => (a.record_date < b.record_date ? 1 : -1));
  for (const r of sorted) {
    if (!r.test_code || seen.has(r.test_code)) continue;
    const rule = TEST_VALIDITY_RULES[r.test_code];
    if (!rule) continue;
    const age = daysAgo(r.record_date);
    if (age <= rule.validDays) {
      out.push({
        test_code: r.test_code,
        test_name: rule.name,
        category: rule.category,
        days_ago: age,
        remaining_days: rule.validDays - age,
        facility: r.facility,
        record_date: r.record_date,
        summary: r.summary,
        saved_inr: rule.avgCostINR
      });
      seen.add(r.test_code);
    }
  }
  return out;
}

function checkPrescriptionSafety({ patientAllergies = [], activeMedNames = [], items = [], clinicalNote = "" }) {
  const warnings = [];
  const combined = patientAllergies.map((a) => String(a).toLowerCase()).join(" | ");
  const text = [...items.map((i) => `${i.drug_name || ""} ${i.dose || ""}`), clinicalNote].join(" ").toLowerCase();
  for (const rule of ALLERGY_CONFLICT_RULES) {
    if (!combined.includes(rule.allergyMatch)) continue;
    const hit = rule.keywords.find((kw) => text.includes(kw));
    if (hit) {
      warnings.push({
        type: "ALLERGY_CONFLICT",
        severity: rule.severity,
        title: `${rule.label} — Matched "${hit}"`,
        message: rule.guidance
      });
    }
  }
  const activeBase = activeMedNames.map((n) => n.trim().split(" ")[0].toLowerCase()).filter((x) => x.length > 3);
  for (const it of items) {
    const base = String(it.drug_name || "").trim().split(" ")[0].toLowerCase();
    if (base && activeBase.includes(base)) {
      warnings.push({
        type: "DUPLICATE_ACTIVE_MED",
        severity: "medium",
        title: `Already active: "${it.drug_name}"`,
        message: "Confirm intended renewal or dosage change."
      });
    }
  }
  return warnings;
}

function evaluateVitalsRedFlags({ systolic, diastolic, bloodSugar, spo2 }) {
  const flags = [];
  if (systolic >= 180 || diastolic >= 120) flags.push(`Severe High BP: ${systolic}/${diastolic} mmHg (>=180/120)`);
  if (bloodSugar >= 300) flags.push(`Critical High Sugar: ${bloodSugar} mg/dL (>=300)`);
  else if (bloodSugar > 0 && bloodSugar <= 70) flags.push(`Low Sugar Warning: ${bloodSugar} mg/dL (<=70)`);
  if (spo2 > 0 && spo2 < 92) flags.push(`Low Oxygen SpO2: ${spo2}% (<92%)`);
  return flags;
}

function pctDiff(curr, base) {
  if (!base || base <= 0) return 0;
  return ((curr - base) / base) * 100;
}

function analyzeVoiceVital({ baseline, sample }) {
  if (!baseline) {
    return {
      is_baseline: 1,
      stability_score: 100,
      deviation_pct: 0,
      status: "baseline",
      findings: ["Baseline resting voice profile saved. Future checks compare against this vocal signature."],
      deltas: { rms_energy: 0, zero_crossing_rate: 0, voiced_ratio: 0, pause_ratio: 0, speech_rate_proxy: 0 }
    };
  }
  const dRms = pctDiff(sample.rms_energy, baseline.rms_energy);
  const dZcr = pctDiff(sample.zero_crossing_rate, baseline.zero_crossing_rate);
  const dVoiced = pctDiff(sample.voiced_ratio, baseline.voiced_ratio);
  const dPause = pctDiff(sample.pause_ratio, baseline.pause_ratio);
  const dRate = pctDiff(sample.speech_rate_proxy, baseline.speech_rate_proxy);

  const drift =
    Math.min(Math.abs(dRms), 80) * 0.24 +
    Math.min(Math.abs(dZcr), 80) * 0.20 +
    Math.min(Math.abs(dVoiced), 80) * 0.20 +
    Math.min(Math.abs(dPause), 80) * 0.18 +
    Math.min(Math.abs(dRate), 80) * 0.18;

  const deviationPct = Number(drift.toFixed(1));
  const stabilityScore = Math.round(Math.max(20, Math.min(100, 100 - deviationPct * 1.4)));
  const findings = [];
  if (dRms <= -22) findings.push(`Lower vocal energy (${dRms.toFixed(0)}%) — possible fatigue or breathlessness.`);
  if (dPause >= 28) findings.push(`Higher pause ratio (+${dPause.toFixed(0)}%) — slower pacing.`);
  if (dRate <= -20) findings.push(`Slower speech rhythm (${dRate.toFixed(0)}%) — monitor closely.`);
  if (Math.abs(dZcr) >= 24) findings.push(`Pitch/clarity shift (${dZcr > 0 ? "+" : ""}${dZcr.toFixed(0)}%) — possible hoarseness.`);
  if (!findings.length) findings.push("Speech loudness, rhythm, and clarity match healthy baseline.");

  const status = deviationPct >= 25 ? "alert" : deviationPct >= 14 ? "watch" : "normal";
  return {
    is_baseline: 0,
    stability_score: stabilityScore,
    deviation_pct: deviationPct,
    status,
    findings,
    deltas: {
      rms_energy: Number(dRms.toFixed(1)),
      zero_crossing_rate: Number(dZcr.toFixed(1)),
      voiced_ratio: Number(dVoiced.toFixed(1)),
      pause_ratio: Number(dPause.toFixed(1)),
      speech_rate_proxy: Number(dRate.toFixed(1))
    }
  };
}

module.exports = {
  TEST_VALIDITY_RULES,
  computeDuplicateTestGuards,
  checkPrescriptionSafety,
  evaluateVitalsRedFlags,
  analyzeVoiceVital
};
