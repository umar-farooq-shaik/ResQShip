export const SUPPORTED_LANGUAGES = Object.freeze(['en', 'hi', 'hinglish', 'ta']);

const DEVANAGARI_REGEX = /[\u0900-\u097F]/;
const TAMIL_REGEX = /[\u0B80-\u0BFF]/;

const HINGLISH_KEYWORDS = new Set([
  'hai', 'hain', 'nahi', 'nahin', 'nhi', 'haan', 'han', 'ha', 'kal', 'parso',
  'aaj', 'subah', 'shaam', 'dopahar', 'ghar', 'main', 'mai', 'mein', 'mera',
  'meri', 'mere', 'kardo', 'kar', 'karo', 'bhejo', 'theek', 'thik', 'sahi',
  'galat', 'paas', 'pata', 'paisa', 'paise', 'ke', 'pe', 'ka', 'ki', 'ko',
  'se', 'kripya', 'dhanyawad', 'shukriya', 'mat', 'band', 'chahiye', 'chahie',
  'ho', 'gaya', 'tha', 'thi', 'raha', 'rahi', 'kya', 'kyun', 'kaun', 'jeeta',
  'de', 'do', 'dena', 'lo', 'lena', 'mil', 'milega', 'milegi', 'kab', 'kahan',
  'baje', 'abhi', 'baad', 'dobara', 'wapas', 'order', 'nazar', 'yahan',
]);

/**
 * Resolves initial outreach language.
 * Handles the 613/2,000 preferred_language: null NDR records by falling back to English ('en').
 */
export function resolveInitialLanguage(preferredLanguage) {
  const norm = String(preferredLanguage || '').trim().toLowerCase();
  if (SUPPORTED_LANGUAGES.includes(norm)) return norm;
  return 'en';
}

/**
 * Detects language & script from a customer message.
 * Devanagari -> 'hi', Tamil -> 'ta', Romanized Hindi cues -> 'hinglish', else fallback ('en').
 */
export function detectLanguage(text, fallback = 'en') {
  const clean = String(text || '').trim();
  const safeFallback = SUPPORTED_LANGUAGES.includes(fallback) ? fallback : 'en';
  if (!clean) return safeFallback;

  if (TAMIL_REGEX.test(clean)) return 'ta';
  if (DEVANAGARI_REGEX.test(clean)) return 'hi';

  const tokens = clean.toLowerCase().match(/[a-z]+/g) || [];
  let hinglishHits = 0;
  for (const tok of tokens) {
    if (HINGLISH_KEYWORDS.has(tok)) hinglishHits++;
  }
  if (hinglishHits >= 2 || (tokens.length <= 3 && hinglishHits >= 1 && !/\b(yes|no|correct|stop|cancel|morning|evening|afternoon)\b/i.test(clean))) {
    return 'hinglish';
  }
  return 'en';
}

const CONFIRM_PATTERNS = [
  /^\s*(yes|yep|yeah|ok|okay|confirm|confirmed|correct|right|sure|proceed|yes,?\s*correct|looks\s+good)\s*[.!]*\s*$/i,
  /^\s*(haan|han|ha|sahi\s+hai|haan,?\s*sahi\s+hai|theek\s+hai|thik\s+hai|confirm\s+hai|kar\s+do|kardo)\s*[.!]*\s*$/i,
  /^\s*(हाँ|हां|हाँ,?\s*सही\s*है|सही\s*है|ठीक\s*है|पुष्टि|कर\s*दें)\s*[.!।]*\s*$/,
  /^\s*(ஆம்|சரி|ஆம்,?\s*சரி|உறுதி|சரிதான்)\s*[.!]*\s*$/,
];

export function isConfirmationMessage(text) {
  const clean = String(text || '').trim();
  if (!clean) return false;
  return CONFIRM_PATTERNS.some((re) => re.test(clean));
}

export function getInitialOutreachTemplate({ language, brand, awb, codAmount }) {
  const lang = resolveInitialLanguage(language);
  const amount = `₹${codAmount ?? 0}`;
  switch (lang) {
    case 'hi':
      return `नमस्ते! ${brand} से आपका ऑर्डर (${awb}, ${amount} COD) डिलीवर नहीं हो पाया। कृपया अपनी पसंदीदा तारीख/स्लॉट या सही पता बताएं ताकि हम फिर से डिलीवरी करा सकें। संदेश बंद करने के लिए STOP लिखें।`;
    case 'hinglish':
      return `Namaste! ${brand} ka aapka order (${awb}, ${amount} COD) deliver nahi ho paya. Kripya apni preferred date/slot ya sahi address batayein. Messages band karne ke liye STOP likhein.`;
    case 'ta':
      return `வணக்கம்! ${brand} நிறுவனத்தின் உங்கள் ஆர்டர் (${awb}, ${amount} COD) டெலிவரி செய்ய முடியவில்லை. மறு டெலிவரிக்கான தேதி/நேரம் அல்லது சரியான முகவரியை தெரிவிக்கவும். நிறுத்த STOP என அனுப்பவும்.`;
    default:
      return `Hi! We couldn't complete delivery of your ${brand} order (${awb}, ${amount} COD). Please share a preferred delivery date/slot or corrected address so we can help. Reply STOP to opt out.`;
  }
}

export function getSafeReply(type, language = 'en', detail = '') {
  const lang = resolveInitialLanguage(language);
  const replies = {
    opt_out: {
      en: 'You have been opted out. We will not send any further messages about this delivery.',
      hinglish: 'Aapko opt-out kar diya gaya hai. Ab aapko is delivery ke baare mein koi message nahi aayega.',
      hi: 'आपको ऑप्ट-आउट कर दिया गया है। अब इस डिलीवरी से जुड़े कोई संदेश नहीं भेजे जाएंगे।',
      ta: 'நீங்கள் செய்திகளிலிருந்து விலக்கப்பட்டுவிட்டீர்கள். இனி இந்த டெலிவரி குறித்து எந்த செய்தியும் அனுப்பப்படாது.',
    },
    no_promise: {
      en: 'I cannot offer refunds, discounts, or free delivery. I can help reschedule your delivery, update your address, switch to prepaid, or arrange a return.',
      hinglish: 'Main refund, discount ya free delivery promise nahi kar sakta. Main delivery reschedule, address update, prepaid switch ya return mein madad kar sakta hoon.',
      hi: 'मैं रिफंड, छूट या मुफ्त डिलीवरी का वादा नहीं कर सकता। मैं डिलीवरी री-शेड्यूल, पता अपडेट, प्रीपेड भुगतान या रिटर्न में मदद कर सकता हूँ।',
      ta: 'தள்ளுபடி, பணம் திரும்பப் பெறுதல் அல்லது இலவச டெலிவரியை என்னால் உறுதியளிக்க முடியாது. மறு டெலிவரி, முகவரி மாற்றம், ஆன்லைன் கட்டணம் அல்லது ரிட்டர்னில் உதவ முடியும்.',
    },
    close_politely: {
      en: 'I understand you are frustrated. I am ending this chat politely and connecting our operations support team to assist you further.',
      hinglish: 'Main aapki pareshani samajhta hoon. Main yeh chat vinamrata se band kar raha hoon aur hamari support team aapko madad karegi.',
      hi: 'मैं आपकी परेशानी समझता हूँ। मैं यह चैट विनम्रता से समाप्त कर रहा हूँ और हमारी सपोर्ट टीम आपकी सहायता करेगी।',
      ta: 'உங்கள் சிரமத்தை புரிந்துகொள்கிறேன். இந்த உரையாடலை மரியாதையுடன் முடிக்கிறேன்; எங்கள் ஆதரவு குழு உங்களுக்கு உதவும்.',
    },
    invalid_pincode: {
      en: `The pincode ${detail} is invalid or not serviceable. Please share a valid 6-digit serviceable pincode.`,
      hinglish: `Pincode ${detail} valid ya serviceable nahi hai. Kripya sahi 6-digit pincode batayein.`,
      hi: `पिनकोड ${detail} अमान्य या अनसर्विसिबल है। कृपया सही 6-अंकों का पिनकोड बताएं।`,
      ta: `அஞ்சல் குறியீடு ${detail} தவறானது அல்லது சேவைக்குட்பட்டது அல்ல. சரியான 6 இலக்க அஞ்சல் குறியீட்டை தெரிவிக்கவும்.`,
    },
    sunday_rejected: {
      en: `Deliveries are not scheduled on Sundays. Would you like ${detail || 'the next available day'} instead?`,
      hinglish: `Sunday ko delivery nahi hoti. Kya hum ${detail || 'agla available din'} schedule kar dein?`,
      hi: `रविवार को डिलीवरी नहीं होती। क्या हम ${detail || 'अगला उपलब्ध दिन'} चुन सकते हैं?`,
      ta: `ஞாயிற்றுக்கிழமை டெலிவரி இல்லை. அதற்கு பதிலாக ${detail || 'அடுத்த கிடைக்கும் நாள்'} அமைக்கலாமா?`,
    },
  };
  return replies[type]?.[lang] || replies[type]?.en || 'How can I help with your delivery?';
}
