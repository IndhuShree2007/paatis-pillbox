// =====================================================================
// public/i18n.js — Multilingual Strings (EN / தமிழ் / हिन्दी) + Audio
// =====================================================================
const I18N = {
  en: {
    disclaimer: "Decision support, adherence verification & screening tool — not a medical diagnosis. In emergencies call 108.",
    taken: "Taken",
    not_taken: "Not Taken",
    need_help: "Need Help",
    listen: "Listen",
    morning: "Morning",
    afternoon: "Afternoon",
    evening: "Evening",
    night: "Night",
    next_reminder: "Next Medication Reminder",
    self_reported_label: "Self-reported taken",
    verified_label: "Caregiver verified",
    not_taken_label: "Reported not taken",
    unresponsive_label: "Unresponsive / Overdue",
    device_label: "Device-assisted",
    pending_label: "Scheduled"
  },
  ta: {
    disclaimer: "மருத்துவ உதவி மற்றும் நினைவூட்டல் அமைப்பு — நோய் கண்டறிதல் அல்ல. அவசரத்திற்கு 108 அழைக்கவும்.",
    taken: "சாப்பிட்டேன்",
    not_taken: "சாப்பிடவில்லை",
    need_help: "உதவி தேவை",
    listen: "கேட்க",
    morning: "காலை",
    afternoon: "மதியம்",
    evening: "மாலை",
    night: "இரவு",
    next_reminder: "அடுத்த மருந்து நினைவூட்டல்",
    self_reported_label: "நோயாளி குறிப்பிட்டது",
    verified_label: "பராமரிப்பாளர் உறுதிசெய்தது",
    not_taken_label: "எடுக்கவில்லை எனப் பதிவு",
    unresponsive_label: "பதில் இல்லை / தாமதம்",
    device_label: "சாதன பதிவு",
    pending_label: "காத்திருப்பில்"
  },
  hi: {
    disclaimer: "चिकित्सा सहायता एवं दवा निगरानी प्रणाली — यह निदान नहीं है। आपात स्थिति में 108 पर कॉल करें।",
    taken: "मैंने ले ली",
    not_taken: "नहीं ली",
    need_help: "मदद चाहिए",
    listen: "सुनें",
    morning: "सुबह",
    afternoon: "दोपहर",
    evening: "शाम",
    night: "रात",
    next_reminder: "अगली दवा का समय",
    self_reported_label: "मरीज़ ने दर्ज किया",
    verified_label: "देखभालकर्ता द्वारा सत्यापित",
    not_taken_label: "नहीं लेने की सूचना",
    unresponsive_label: "कोई उत्तर नहीं / विलंब",
    device_label: "डिवाइस द्वारा दर्ज",
    pending_label: "निर्धारित"
  }
};

function speakText(text, lang = "en") {
  if (!("speechSynthesis" in window)) {
    showToast("Audio playback is supported best in Google Chrome.");
    return;
  }
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang === "ta" ? "ta-IN" : lang === "hi" ? "hi-IN" : "en-IN";
  u.rate = 0.9;
  window.speechSynthesis.speak(u);
  showToast(`Playing audio instruction (${lang === "ta" ? "Tamil" : lang === "hi" ? "Hindi" : "English"}).`);
}
