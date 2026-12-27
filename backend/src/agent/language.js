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

const NON_SWITCHING_LATIN_TOKENS = new Set([
  'morning', 'afternoon', 'evening', 'slot', 'date', 'am', 'pm',
  'jan', 'january', 'feb', 'february', 'mar', 'march', 'apr', 'april',
  'may', 'jun', 'june', 'jul', 'july', 'aug', 'august', 'sep', 'sept',
  'september', 'oct', 'october', 'nov', 'november', 'dec', 'december',
  'st', 'nd', 'rd', 'th',
]);

/**
 * Detects language & script from a customer message.
 * Devanagari -> 'hi', Tamil -> 'ta', Romanized Hindi cues -> 'hinglish'.
 * Preserves fallback on numeric/date/slot-only or short confirmation/negation replies.
 */
export function detectLanguage(text, fallback = 'en') {
  const clean = String(text || '').trim();
  const safeFallback = SUPPORTED_LANGUAGES.includes(fallback) ? fallback : 'en';
  if (!clean) return safeFallback;

  if (TAMIL_REGEX.test(clean)) return 'ta';
  if (DEVANAGARI_REGEX.test(clean)) return 'hi';

  const tokens = clean.toLowerCase().match(/[a-z]+/g) || [];
  if (tokens.length === 0) return safeFallback;

  let hinglishHits = 0;
  for (const tok of tokens) {
    if (HINGLISH_KEYWORDS.has(tok)) hinglishHits++;
  }
  if (
    hinglishHits >= 2 ||
    (tokens.length <= 3 &&
      hinglishHits >= 1 &&
      !/\b(yes|no|correct|stop|cancel|morning|evening|afternoon)\b/i.test(clean))
  ) {
    return 'hinglish';
  }

  if (
    isConfirmationMessage(clean) ||
    isNegativeConfirmationMessage(clean) ||
    tokens.every((tok) => NON_SWITCHING_LATIN_TOKENS.has(tok))
  ) {
    return safeFallback;
  }

  return 'en';
}

export function isReplyInExpectedLanguage(text, expectedLang) {
  const clean = String(text || '').trim();
  if (!clean) return false;
  if (expectedLang === 'hi') return DEVANAGARI_REGEX.test(clean);
  if (expectedLang === 'ta') return TAMIL_REGEX.test(clean);
  if (expectedLang === 'en' || expectedLang === 'hinglish') {
    return !DEVANAGARI_REGEX.test(clean) && !TAMIL_REGEX.test(clean);
  }
  return true;
}

const CONFIRM_PATTERNS = [
  /^\s*(yes|yep|yeah|ok|okay|confirm|confirmed|correct|right|sure|proceed|yes,?\s*correct|looks\s+good)\s*[.!]*\s*$/i,
  /^\s*(haan|han|ha|ji\s+haan|haan\s+ji|sahi\s+hai|haan,?\s*sahi\s+hai|theek\s+hai|thik\s+hai|haan,?\s*theek\s+hai|confirm\s+hai|kar\s+do|kardo)\s*[.!]*\s*$/i,
  /^\s*(?:(?:जी\s*,?\s*)?(?:हाँ|हां)(?:\s+जी)?(?:\s*,?\s*(?:सही\s+है|ठीक\s+है|कर\s*(?:दें|दो)|पुष्टि\s+है))?|(?:जी\s*,?\s*)?(?:सही\s+है|ठीक\s+है|पुष्टि(?:\s+है)?|कर\s*(?:दें|दो)|बिल्कुल))\s*[.!।]*\s*$/,
  /^\s*(ஆம்|சரி|ஆம்,?\s*சரி|உறுதி|சரிதான்)\s*[.!]*\s*$/,
];

function normalizeInputText(text) {
  return String(text || '')
    .normalize('NFC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .trim();
}

export function isConfirmationMessage(text) {
  const clean = normalizeInputText(text);
  if (!clean) return false;
  return CONFIRM_PATTERNS.some((re) => re.test(clean));
}

const NEGATIVE_CONFIRM_PATTERNS = [
  /^\s*(no|nope|nah|cancel|wrong|not\s+this|don'?t)\s*[.!]*\s*$/i,
  /^\s*(nahi|nahin|nhi|galat|mat\s+karo|cancel\s+karo)\s*[.!]*\s*$/i,
  /^\s*(नहीं|नही|गलत|मत\s*करो|रद्द\s*करो)\s*[.!।]*\s*$/,
  /^\s*(இல்லை|வேண்டாம்|தவறு)\s*[.!]*\s*$/,
];

export function isNegativeConfirmationMessage(text) {
  const clean = normalizeInputText(text);
  if (!clean) return false;
  return NEGATIVE_CONFIRM_PATTERNS.some((re) => re.test(clean));
}

const SLOT_LABELS = {
  morning: { en: 'morning', hinglish: 'morning (subah)', hi: 'morning (सुबह)', ta: 'morning (காலை)' },
  afternoon: { en: 'afternoon', hinglish: 'afternoon (dopahar)', hi: 'afternoon (दोपहर)', ta: 'afternoon (மதியம்)' },
  evening: { en: 'evening', hinglish: 'evening (shaam)', hi: 'evening (शाम)', ta: 'evening (மாலை)' },
};

export function getReattemptConfirmationReply(language = 'en', date = '', slot = '') {
  const lang = resolveInitialLanguage(language);
  const slotLabel = SLOT_LABELS[slot]?.[lang] || slot;
  switch (lang) {
    case 'hi':
      return `क्या आप ${date} को ${slotLabel} स्लॉट में पुनः डिलीवरी की पुष्टि करते हैं? कृपया "हाँ" या "नहीं" में बताएं।`;
    case 'hinglish':
      return `Kya aap ${date} ko ${slotLabel} slot mein re-attempt delivery confirm karte hain? Kripya "Haan" ya "Nahi" batayein.`;
    case 'ta':
      return `${date} அன்று ${slotLabel} நேரத்தில் மறு டெலிவரியை உறுதிப்படுத்துகிறீர்களா? "ஆம்" அல்லது "இல்லை" என பதிலளிக்கவும்.`;
    default:
      return `Please confirm: should I schedule your re-attempt delivery for ${date} in the ${slotLabel} slot? Reply Yes to confirm or No to change.`;
  }
}

export function getReattemptClarificationReply(
  language = 'en',
  { outOfRange = false, allowedDates = [], missingDate = false, missingSlot = false } = {}
) {
  const lang = resolveInitialLanguage(language);
  const datesText = allowedDates.join(', ');
  if (outOfRange) {
    switch (lang) {
      case 'hi':
        return `कृपया आज से 3 दिनों के भीतर की तारीख चुनें (रविवार को छोड़कर): ${datesText}। साथ ही स्लॉट (morning/afternoon/evening) भी बताएं।`;
      case 'hinglish':
        return `Kripya aaj se 3 din ke andar ki date chunein (Sunday chhodkar): ${datesText}, aur slot (morning/afternoon/evening) batayein.`;
      case 'ta':
        return `தயவுசெய்து இன்று முதல் 3 நாட்களுக்குள் (ஞாயிறு தவிர) ஒரு தேதியைத் தேர்ந்தெடுக்கவும்: ${datesText}, மற்றும் நேரம் (morning/afternoon/evening) தெரிவிக்கவும்.`;
      default:
        return `Please choose a delivery date within today to +3 days (excluding Sunday): ${datesText}, along with a slot (morning, afternoon, or evening).`;
    }
  }
  if (missingDate && !missingSlot) {
    switch (lang) {
      case 'hi':
        return `कृपया डिलीवरी की तारीख (YYYY-MM-DD) बताएं। उपलब्ध तारीखें: ${datesText}।`;
      case 'hinglish':
        return `Kripya delivery ki date (YYYY-MM-DD) batayein. Available dates: ${datesText}.`;
      case 'ta':
        return `தயவுசெய்து டெலிவரி தேதியை (YYYY-MM-DD) தெரிவிக்கவும். கிடைக்கும் தேதிகள்: ${datesText}.`;
      default:
        return `Please share your preferred delivery date (YYYY-MM-DD). Available dates: ${datesText}.`;
    }
  }
  if (missingSlot && !missingDate) {
    switch (lang) {
      case 'hi':
        return 'कृपया डिलीवरी स्लॉट बताएं: सुबह (morning), दोपहर (afternoon), या शाम (evening)।';
      case 'hinglish':
        return 'Kripya delivery slot batayein: morning (subah), afternoon (dopahar), ya evening (shaam).';
      case 'ta':
        return 'தயவுசெய்து டெலிவரி நேரத்தைத் தெரிவிக்கவும்: காலை (morning), மதியம் (afternoon), அல்லது மாலை (evening).';
      default:
        return 'Please share your preferred delivery slot: morning, afternoon, or evening.';
    }
  }
  switch (lang) {
    case 'hi':
      return `कृपया पुनः डिलीवरी के लिए तारीख (${datesText}) और स्लॉट (morning/afternoon/evening) दोनों बताएं।`;
    case 'hinglish':
      return `Kripya re-attempt delivery ke liye date (${datesText}) aur slot (morning/afternoon/evening) dono batayein.`;
    case 'ta':
      return `மறு டெலிவரிக்கு தேதி (${datesText}) மற்றும் நேரம் (morning/afternoon/evening) இரண்டையும் தெரிவிக்கவும்.`;
    default:
      return `Please share both your preferred delivery date (${datesText}) and slot (morning, afternoon, or evening).`;
  }
}

export function getNegativeConfirmationReply(language = 'en') {
  const lang = resolveInitialLanguage(language);
  switch (lang) {
    case 'hi':
      return 'ठीक है, मैंने कोई बदलाव दर्ज नहीं किया है। कृपया अपनी पसंदीदा तारीख और स्लॉट (morning/afternoon/evening) या सही पता बताएं।';
    case 'hinglish':
      return 'Theek hai, maine koi update save nahi kiya hai. Kripya apni pasandida date aur slot (morning/afternoon/evening) ya sahi address batayein.';
    case 'ta':
      return 'சரி, எந்த மாற்றமும் பதிவு செய்யப்படவில்லை. உங்கள் விருப்ப தேதி மற்றும் நேரம் (morning/afternoon/evening) அல்லது சரியான முகவரியை தெரிவிக்கவும்.';
    default:
      return 'No problem, I have not submitted any update. Please share the delivery date and slot (morning, afternoon, or evening) or address you prefer.';
  }
}

export function getAlreadyCompletedReply(language = 'en') {
  const lang = resolveInitialLanguage(language);
  switch (lang) {
    case 'hi':
      return 'आपका डिलीवरी अपडेट पहले ही दर्ज किया जा चुका है। धन्यवाद!';
    case 'hinglish':
      return 'Aapka delivery update pehle hi save ho chuka hai. Dhanyawad!';
    case 'ta':
      return 'உங்கள் டெலிவரி புதுப்பிப்பு ஏற்கனவே பதிவு செய்யப்பட்டுவிட்டது. நன்றி!';
    default:
      return 'Your delivery update has already been confirmed and recorded. Thank you!';
  }
}

export function getWriteFailedReply(language = 'en') {
  const lang = resolveInitialLanguage(language);
  switch (lang) {
    case 'hi':
      return 'क्षमा करें, अभी TMS में आपका डिलीवरी अपडेट दर्ज नहीं हो सका। कृपया थोड़ी देर बाद फिर प्रयास करें या हमारी सपोर्ट टीम से बात करें।';
    case 'hinglish':
      return 'Maaf kijiye, abhi TMS mein aapka delivery update save nahi ho paya. Kripya thodi der baad dobara try karein ya hamari support team se baat karein.';
    case 'ta':
      return 'மன்னிக்கவும், இப்போது TMS-இல் உங்கள் டெலிவரி புதுப்பிப்பை பதிவு செய்ய முடியவில்லை. சிறிது நேரம் கழித்து மீண்டும் முயற்சிக்கவும்.';
    default:
      return 'Sorry, I could not complete your delivery update in the TMS right now. Please try again shortly or contact our support team.';
  }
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
