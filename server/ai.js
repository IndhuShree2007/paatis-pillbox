// =====================================================================
// server/ai.js — Smart Prescription Parser + Gemini 2.5 Flash OCR Proxy
// Handles plain-text reports like:
//   "Paracetamol 500mg 1-0-1"      -> Morning (08:00), Night (21:00)
//   "Amoxicillin 250mg 1-1-1-1"    -> Morning, Afternoon, Evening, Night
// Keeps Gemini API key strictly on the backend. Never fakes fake meds for text!
// =====================================================================

function getGeminiKey() {
  return (process.env.GEMINI_API_KEY || "").trim();
}

const SLOT_MAP_3 = [
  { slot: "morning", label: "Morning", time: "08:00", defaultFood: "After breakfast" },
  { slot: "afternoon", label: "Afternoon", time: "13:30", defaultFood: "After lunch" },
  { slot: "night", label: "Night (Dinner)", time: "21:00", defaultFood: "After dinner" }
];

const SLOT_MAP_4 = [
  { slot: "morning", label: "Morning", time: "08:00", defaultFood: "After breakfast" },
  { slot: "afternoon", label: "Afternoon", time: "13:30", defaultFood: "After lunch" },
  { slot: "evening", label: "Evening", time: "18:00", defaultFood: "After evening snack" },
  { slot: "night", label: "Night (Dinner)", time: "21:00", defaultFood: "After dinner" }
];

function decodeDosePattern(patternStr) {
  const parts = String(patternStr || "").split(/[-/]/).map((n) => Number(n.trim()));
  if (parts.length !== 3 && parts.length !== 4) return [];
  if (parts.some((n) => Number.isNaN(n) || n < 0 || n > 9)) return [];
  const map = parts.length === 4 ? SLOT_MAP_4 : SLOT_MAP_3;
  const active = [];
  parts.forEach((qty, i) => {
    if (qty > 0) {
      active.push({
        qty,
        slot: map[i].slot,
        label: map[i].label,
        scheduled_time: map[i].time,
        defaultFood: map[i].defaultFood
      });
    }
  });
  return active;
}

function parsePrescriptionText(rawText) {
  const lines = String(rawText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const medicines = [];
  const extracted = [];

  for (const line of lines) {
    // Match patterns like "1-0-1", "1-1-1-1", "1 - 0 - 1", "1/0/1"
    const patMatch = line.match(/\b([0-4]\s*[-/]\s*[0-4]\s*[-/]\s*[0-4](?:\s*[-/]\s*[0-4])?)\b/);
    if (!patMatch) continue;

    const rawPattern = patMatch[1].replace(/\s+/g, "").replace(/\//g, "-");
    const slots = decodeDosePattern(rawPattern);
    if (!slots.length) continue;

    // Extract medicine name (text before the pattern, strip leading numbering/bullets/"Tab.")
    let before = line.slice(0, patMatch.index).trim();
    before = before.replace(/^\d+[.)]\s*/, "").replace(/^[-*•]\s*/, "").replace(/^(tab|cap|syp|inj|tablet|capsule)\.?\s+/i, "").trim();
    // Clean trailing punctuation
    const name = before.replace(/[-:,;]+$/, "").trim();
    if (!name) continue;

    // Extract optional food timing
    let foodHint = "";
    if (/before\s+food|empty\s+stomach|ac\b/i.test(line)) foodHint = "Before food";
    else if (/after\s+food|pc\b|with\s+food/i.test(line)) foodHint = "After food";

    // Extract optional days count
    const daysMatch = line.match(/(\d+)\s*(?:days?|d)\b/i);
    const days = daysMatch ? Math.max(1, Math.min(180, Number(daysMatch[1]))) : 5;

    const scheduleLabel = slots.map((s) => `${s.label} (${s.scheduled_time})`).join(", ");

    medicines.push({
      name,
      pattern: rawPattern,
      days,
      food_timing: foodHint || null,
      slots: slots.map((s) => ({
        slot: s.slot,
        label: s.label,
        qty: s.qty,
        dosage: `${s.qty} tablet${s.qty > 1 ? "s" : ""}`,
        scheduled_time: s.scheduled_time,
        food_timing: foodHint || s.defaultFood
      }))
    });

    extracted.push({
      field: `${name} (${rawPattern})`,
      value: `${scheduleLabel}${foodHint ? " · " + foodHint : ""} · ${days} days`,
      confidence: "high"
    });
  }

  return {
    mode: "local_text_parser",
    title: medicines.length ? `Parsed Prescription (${medicines.length} medicine${medicines.length > 1 ? "s" : ""})` : "Plain Text Report",
    facility: "Uploaded / Entered Report",
    record_type: "prescription",
    test_code: null,
    summary: medicines.length
      ? `Scheduled ${medicines.map((m) => `${m.name} [${m.pattern}: ${m.slots.map((s) => s.label).join(" + ")}]`).join("; ")}.`
      : "No 1-0-1 or 1-1-1-1 dosage patterns found. Try writing e.g. 'Paracetamol 500mg 1-0-1' on a line.",
    raw_text: rawText,
    medicines,
    extracted: extracted.length
      ? extracted
      : [{ field: "Parsed Text", value: String(rawText || "").slice(0, 180) || "Empty text", confidence: "low" }]
  };
}

async function analyzePrescriptionImage({ base64Data, mimeType = "image/jpeg", language = "en", fileName = "report.jpg", rawText = "" }) {
  // 1. Direct plain-text or .txt file input — ALWAYS parse accurately locally!
  if (rawText && String(rawText).trim()) {
    return parsePrescriptionText(rawText);
  }
  if (String(mimeType).startsWith("text/") && base64Data) {
    const decoded = Buffer.from(base64Data, "base64").toString("utf8");
    const parsed = parsePrescriptionText(decoded);
    parsed.title = `Report: ${fileName}`;
    return parsed;
  }

  // 2. Image / PDF upload — use live Gemini 2.5 Flash OCR if API key is configured
  const apiKey = getGeminiKey();
  if (!apiKey) {
    return {
      mode: "needs_key_or_text",
      title: `Scanned Paper: ${fileName}`,
      facility: "Uploaded Document",
      record_type: "prescription",
      test_code: null,
      summary: "To read text directly from an image photo, either paste the report text in the box (e.g. 'Paracetamol 500mg 1-0-1') OR add a free GEMINI_API_KEY in .env.",
      medicines: [],
      extracted: [
        {
          field: "Action Needed",
          value: "Paste lines like 'Paracetamol 1-0-1' or 'Amoxicillin 1-1-1-1' to auto-schedule immediately",
          confidence: "low"
        }
      ]
    };
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
  const prompt = `Read ALL text from this medical prescription or report image (it may be plain text like "Paracetamol 1-0-1" or handwritten).
Return ONLY valid JSON (no markdown fences):
{
  "title": "short title",
  "facility": "facility name or Unknown",
  "record_type": "prescription" | "lab" | "imaging",
  "test_code": "MRI_LUMBAR" | "MRI_BRAIN" | "CT_CHEST" | "HBA1C" | "CBC" | "TSH" | "LIPID" | null,
  "raw_text": "exact medicine lines with dosage patterns preserved e.g. Paracetamol 500mg 1-0-1",
  "summary": "1-2 simple sentences in ${language === "ta" ? "Tamil" : language === "hi" ? "Hindi" : "English"}",
  "extracted": [{"field":"name","value":"value","confidence":"high"|"medium"|"low"}]
}`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mimeType, data: base64Data } }] }],
      generationConfig: { temperature: 0.1 }
    })
  });
  if (!res.ok) throw new Error(`Gemini error (${res.status})`);
  const data = await res.json();
  const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
  const parsed = JSON.parse(raw.replace(/```json/gi, "").replace(/```/g, "").trim());
  parsed.mode = "live_gemini";

  // Run our deterministic 1-0-1 / 1-1-1-1 parser over Gemini's raw_text + extracted values!
  const textToParse = [
    parsed.raw_text || "",
    ...(parsed.extracted || []).map((e) => `${e.field} ${e.value}`)
  ].join("\n");
  const local = parsePrescriptionText(textToParse);
  parsed.medicines = local.medicines;
  if (local.medicines.length) {
    parsed.summary = local.summary;
    parsed.extracted = local.extracted;
  }
  return parsed;
}

async function simplifyAdviceMultilingual(clinicalText) {
  const apiKey = getGeminiKey();
  if (!apiKey) {
    return {
      en: `${clinicalText} Please take your scheduled tablets on time and tap "Taken".`,
      ta: `${clinicalText} உங்கள் மாத்திரைகளை குறிப்பிட்ட நேரத்தில் சாப்பிட்டு "சாப்பிட்டேன்" என்று அழுத்துங்கள்.`,
      hi: `${clinicalText} कृपया अपनी गोलियां समय पर लें और "मैंने ले ली" बटन दबाएं।`
    };
  }
  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
    const prompt = `Simplify this doctor advice warmly for an elderly patient. Do NOT change doses or invent diagnoses. Return ONLY JSON: {"en":"...","ta":"Tamil...","hi":"Hindi..."}.\n\n${clinicalText}`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.2 } })
    });
    if (!res.ok) throw new Error("fail");
    const data = await res.json();
    const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    return JSON.parse(raw.replace(/```json/gi, "").replace(/```/g, "").trim());
  } catch {
    return { en: clinicalText, ta: clinicalText, hi: clinicalText };
  }
}

async function translateText({ text, sourceLang = "en", targetLang = "ta" }) {
  const clean = String(text || "").trim();
  if (!clean) throw new Error("Enter text to translate.");
  const norm = (l) => (l === "ta" || l === "hi" || l === "en" ? l : "en");
  const src = norm(sourceLang);
  const tgt = norm(targetLang);
  if (src === tgt) {
    return { translated: clean, source: src, target: tgt, engine: "same_language" };
  }

  const langName = (l) => (l === "ta" ? "Tamil" : l === "hi" ? "Hindi" : "English");
  const apiKey = getGeminiKey();
  if (apiKey) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
    const prompt = `Translate this medical/health text accurately from ${langName(src)} to ${langName(tgt)}. Preserve ALL medicine names, mg/ml numbers, dosage patterns (like 1-0-1), and dates unchanged. Return ONLY the translated text.\n\n${clean}`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.1 } })
    });
    if (res.ok) {
      const data = await res.json();
      const out = (data?.candidates?.[0]?.content?.parts?.[0]?.text || "").trim();
      if (out) return { translated: out, source: src, target: tgt, engine: "gemini_2.5_flash" };
    }
  }

  // Free public translation fallback (no API key required)
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(clean.slice(0, 480))}&langpair=${src}|${tgt}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(9000) });
  if (!res.ok) throw new Error(`Translation service error (${res.status})`);
  const data = await res.json();
  const out = String(data?.responseData?.translatedText || "").trim();
  if (!out || out.toLowerCase().includes("mymemory warning")) {
    throw new Error("Translation quota reached. Add a free GEMINI_API_KEY in Render for unlimited translation.");
  }
  return { translated: out, source: src, target: tgt, engine: "mymemory_free" };
}

module.exports = { analyzePrescriptionImage, parsePrescriptionText, decodeDosePattern, simplifyAdviceMultilingual, translateText, getGeminiKey };
