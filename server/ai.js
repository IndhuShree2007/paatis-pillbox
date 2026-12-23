// =====================================================================
// server/ai.js — Backend Gemini 2.5 Flash OCR & Translation Proxy
// Keeps API keys strictly off the browser. Safe fallback when unset.
// =====================================================================

function getGeminiKey() {
  return (process.env.GEMINI_API_KEY || "").trim();
}

async function analyzePrescriptionImage({ base64Data, mimeType = "image/jpeg", language = "en", fileName = "report.jpg" }) {
  const apiKey = getGeminiKey();
  if (!apiKey) {
    return {
      mode: "demo_fallback",
      title: `Scanned Paper: ${fileName}`,
      facility: "Madurai City Scan Centre (Verify)",
      record_type: "prescription",
      test_code: "MRI_LUMBAR",
      summary: "Parsed in offline/demo mode. Set GEMINI_API_KEY in .env to enable live handwriting OCR.",
      extracted: [
        { field: "Medication 1", value: "Tab. Telmisartan 40 mg — 08:00 AM after breakfast", confidence: "high" },
        { field: "Medication 2", value: "Tab. Metformin 500 mg — 01:30 PM after lunch", confidence: "high" },
        { field: "Imaging Mention", value: "MRI Lumbar Spine (check duplicate alert)", confidence: "medium" },
        { field: "Handwritten Note", value: "Review BP weekly — confirm wording", confidence: "low" }
      ]
    };
  }
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
  const prompt = `Extract structured facts from this medical report/prescription photo (do NOT diagnose). Return ONLY valid JSON (no markdown fences):
{"title":"short title","facility":"facility or Unknown","record_type":"prescription"|"lab"|"imaging","test_code":"MRI_LUMBAR"|"MRI_BRAIN"|"CT_CHEST"|"HBA1C"|"CBC"|"TSH"|"LIPID"|null,"summary":"1-2 simple sentences in ${language === "ta" ? "Tamil" : language === "hi" ? "Hindi" : "English"}","extracted":[{"field":"name","value":"value","confidence":"high"|"medium"|"low"}]}`;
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
  return parsed;
}

async function simplifyAdviceMultilingual(clinicalText) {
  const apiKey = getGeminiKey();
  if (!apiKey) {
    return {
      en: `${clinicalText} Please take your 5 daily tablets at the scheduled times and tap "I Took It".`,
      ta: `${clinicalText} உங்கள் 5 மாத்திரைகளையும் குறிப்பிட்ட நேரத்தில் சாப்பிட்டு "சாப்பிட்டேன்" என்று அழுத்துங்கள்.`,
      hi: `${clinicalText} कृपया अपनी 5 गोलियां समय पर लें और "मैंने ले ली" बटन दबाएं।`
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

module.exports = { analyzePrescriptionImage, simplifyAdviceMultilingual, getGeminiKey };
