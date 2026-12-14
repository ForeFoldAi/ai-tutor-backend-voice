const WHISPER_JUNK = new Set([
  "blank audio",
  "blank_audio",
  "inaudible",
  "music",
  "applause",
  "silence",
  "laughs",
  "laughter",
  "laughing",
  "mumbling",
  "murmuring",
  "murmur",
  "chattering",
  "chatter",
  "whispering",
  "whispers",
  "whisper",
  "clear throat",
  "clears throat",
  "cough",
  "coughs",
  "sigh",
  "sighs",
  "breathing",
  "background noise",
  "background",
  "static",
  "noise",
  "bell",
  "bells",
  "ding",
  "dings",
  "chime",
  "beep",
  "click",
  "clicks",
  "typing",
  "footsteps",
  "crowd",
  "thank you for watching",
  "thanks for watching",
  "subscribe",
  "subtitles by",
  "amara org",
  "and guess what",
  "for a specific update editor",
  "speaking in foreign language",
  "speaking foreign language",
  "foreign language",
]);

/** Whisper YouTube/silence hallucinations that look like English sentences. */
const HALLUCINATION_RE = [
  /^and guess what\??$/i,
  /^for a specific update editor\.?$/i,
  /speaking in (a )?foreign language/i,
  /subtitles? by/i,
];

const SHORT_OK = new Set(["ok", "okay", "yes", "no", "hi", "hey", "bye", "stop", "wait", "why", "how"]);
/** Quiz answers are often a single short number. Keep in sync with _NUMBER_WORDS in voice_stt_postprocess.py. */
const NUMBER_WORDS = new Set(
  (
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen " +
    "sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety " +
    "hundred thousand million half"
  ).split(" "),
);
const NUMERIC_TOKEN = /^[-−]?\d+(?:[.,/]\d+)?%?$/;
const NUMBER_FILLER = new Set(["minus", "negative", "and", "point", "a"]);

/** A bare spoken number: "6", "Fifteen.", "minus 3", "twenty one", "2.5", "3/4". */
export function isNumericAnswer(text: string): boolean {
  const words = (text || "")
    .split(/\s+/)
    .map((w) => w.replace(/^[^\w−-]+|[^\w%]+$/g, "").toLowerCase())
    .filter((w) => w && !NUMBER_FILLER.has(w));
  if (!words.length || words.length > 4) return false;
  return words.every((w) => NUMERIC_TOKEN.test(w) || NUMBER_WORDS.has(w));
}

/** Whisper often hallucinates bracketed stage directions on silence/noise. */
const BRACKET_ONLY_RE = /^[\[(]([^[\]()]{1,64})[\])]\.?$/i;

function junkKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\[\](){}]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[ .,!?-]+|[ .,!?-]+$/g, "");
}

function isBracketNoise(text: string): boolean {
  // ponytail: students never speak in parentheses; Whisper does on silence
  return BRACKET_ONLY_RE.test((text || "").trim());
}

export function isMeaningfulTranscript(text: string): boolean {
  const raw = (text || "").trim();
  if (isNumericAnswer(raw)) return true;
  if (raw.length < 2 && !/^\d$/.test(raw)) return false;
  if (isBracketNoise(raw)) return false;
  const key = junkKey(raw);
  if (WHISPER_JUNK.has(key)) return false;
  if (HALLUCINATION_RE.some((re) => re.test(raw) || re.test(key))) return false;
  if (!/[a-zA-Z0-9]/.test(raw)) return false;
  const words = raw.split(/\s+/).map((w) => w.replace(/^[^\w]+|[^\w]+$/g, "")).filter(Boolean);
  if (!words.length) return false;
  if (words.length === 1) {
    const w = junkKey(words[0]);
    if (WHISPER_JUNK.has(w)) return false;
    return SHORT_OK.has(w) || NUMBER_WORDS.has(w) || /^\d+$/.test(w) || w.length >= 4;
  }
  return words.some((w) => w.length >= 2);
}

const PHRASE_FIXES: Array<[RegExp, string]> = [
  [/\bphoto\s+synthesis\b/gi, "photosynthesis"],
  [/\bphoto\s+synesis\b/gi, "photosynthesis"],
  [/\bchloro\s+plast(s)?\b/gi, "chloroplast$1"],
  [/\bmulti\s+plication\b/gi, "multiplication"],
  [/\bmultiply\s+cation\b/gi, "multiplication"],
  [/\bdivi\s+sion\b/gi, "division"],
  [/\bex\s+squared\b/gi, "x squared"],
  [/\bwhy\s+squared\b/gi, "y squared"],
  [/\bex\s+cubed\b/gi, "x cubed"],
  [/\bmito\s+chondria\b/gi, "mitochondria"],
  [/\bnu\s+cleus\b/gi, "nucleus"],
];

const WORD_FIXES: Record<string, string> = {
  photosynthisis: "photosynthesis",
  photosynthsis: "photosynthesis",
  cloroplast: "chloroplast",
  multipication: "multiplication",
  eqation: "equation",
  denomenator: "denominator",
  numirator: "numerator",
  mitocondria: "mitochondria",
  mitachondria: "mitochondria",
};

/** Conservative term cleanup only — does not rewrite names or place names. */
export function postprocessTranscript(text: string, subjectName = ""): string {
  const raw = (text || "").trim();
  if (!raw) return "";
  let out = raw;
  for (const [pattern, repl] of PHRASE_FIXES) {
    out = out.replace(pattern, repl);
  }
  if (subjectName.toLowerCase().includes("math")) {
    out = out.replace(/(\d)\s+into\s+(\d)/gi, "$1 * $2");
    out = out.replace(/\bmultiplied\s+by\b/gi, "*");
    out = out.replace(/\bdivided\s+by\b/gi, "/");
  }
  return out
    .split(/\s+/)
    .map((w) => {
      const core = w.replace(/^[^\w]+|[^\w]+$/g, "");
      const repl = WORD_FIXES[core.toLowerCase()];
      return repl ? w.replace(core, repl) : w;
    })
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Short transcript Whisper was unsure of. On noise, breath or speaker bleed it
 * produces fluent stock lines ("Thank you.", "I'm not sure.", "It's a very good
 * time.") with a low avg_logprob; a real short reply decodes confidently.
 */
export function isLowConfidenceShort(
  text: string,
  confidence: number | undefined,
  minConfidence: number,
  opts: { awaitingAnswer?: boolean } = {},
): boolean {
  if (confidence === undefined) return false;
  // "Six" said alone has no context, so Whisper is never very sure of it — yet it is exactly
  // what a student says to "What do you get?". Noise hallucinates stock phrases, not numbers.
  if (opts.awaitingAnswer && isNumericAnswer(text) && confidence >= minConfidence - 0.6) return false;
  const words = (text || "").trim().split(/\s+/).filter(Boolean).length;
  return words <= 3 && confidence < minConfidence;
}

/** Spoken hesitation before the real question ("Um, so what is…") — not part of the ask. */
const LEAD_IN_RE = /^(?:(?:um+|uh+|erm+|hmm+|ah+)\b[\s,.…-]*)+/i;
const SO_BEFORE_QUESTION_RE = /^so[\s,]+(?=(?:what|why|how|who|where|when|which|can|could|is|are|do|does|tell|explain)\b)/i;

export function stripLeadIn(text: string): string {
  const out = (text || "").replace(LEAD_IN_RE, "").replace(SO_BEFORE_QUESTION_RE, "").trim();
  return out ? out.charAt(0).toUpperCase() + out.slice(1) : (text || "").trim();
}

function echoWords(text: string): string[] {
  return junkKey(text)
    .replace(/[^a-z0-9' ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * True when STT is the tutor's own line coming back through the speaker: a
 * near-verbatim run of the last answer, not just the same topic words.
 * (Word overlap alone dropped real follow-ups — "What are the properties of a
 * parallelogram?" after an answer about parallelograms — so students had to
 * repeat themselves many times. The client already mutes the mic while the
 * tutor is audible; this only catches the leak that slips past.)
 */
export function isLikelyEcho(user: string, assistant: string): boolean {
  const uw = echoWords(user);
  const aw = echoWords(assistant);
  if (uw.length < 4 || aw.length < 4) return false;
  const a = ` ${aw.join(" ")} `;
  if (uw.length >= 5 && a.includes(` ${uw.join(" ")} `)) return true;
  const tri = (w: string[]) => w.slice(0, -2).map((_, i) => `${w[i]} ${w[i + 1]} ${w[i + 2]}`);
  const ut = tri(uw);
  if (ut.length < 3) return false;
  const at = new Set(tri(aw));
  return ut.filter((t) => at.has(t)).length / ut.length >= 0.9;
}

/**
 * Short leak of the tutor's own closing question: "What do you?" heard right after the
 * tutor said "What do you get?". isLikelyEcho needs 4+ words, so this one became a turn
 * and got a confused "I think you meant…" reply. Only a contiguous run of that question,
 * most of it, with no number in it — "What do you mean?" or "Is it 15?" are real replies.
 */
export function isShortQuestionEcho(user: string, assistant: string): boolean {
  if (/\d/.test(user)) return false;
  const uw = echoWords(user);
  if (uw.length < 3 || uw.length > 6) return false;
  const asked = (assistant || "").match(/[^.!?]*\?/g)?.pop() || "";
  const qw = echoWords(asked);
  if (!qw.length || uw.length / qw.length < 0.6) return false;
  return ` ${qw.join(" ")} `.includes(` ${uw.join(" ")} `);
}

/**
 * Drop the VAD hang (trailing silence that only exists to detect the end of
 * speech), keeping `padMs` so the last word isn't clipped. Shorter audio is
 * faster STT and keeps the loudness gate from averaging in 1.5 s of silence.
 */
export function trimTrailingHang(pcm: Int16Array, hangMs: number, padMs = 300, sampleRate = 16000): Int16Array {
  const drop = Math.floor((sampleRate * Math.max(0, hangMs - padMs)) / 1000);
  return drop > 0 && pcm.length - drop >= sampleRate * 0.2 ? pcm.subarray(0, pcm.length - drop) : pcm;
}

/** RMS of int16 PCM — gate silence/noise before Whisper hallucinates. */
export function pcmSpeechRms(pcm: Int16Array): number {
  if (!pcm.length) return 0;
  let sum = 0;
  for (let i = 0; i < pcm.length; i++) {
    const x = pcm[i] / 32768;
    sum += x * x;
  }
  return Math.sqrt(sum / pcm.length);
}
