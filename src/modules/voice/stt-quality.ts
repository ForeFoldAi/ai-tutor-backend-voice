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

/** Two- and three-letter sounds that are not an answer. "Sun", "ice", "cow" are. Keep in sync with voice_stt_postprocess.py. */
const FILLER_WORDS = new Set("um uh uhm hm hmm mm mmm ah aah oh ooh eh er erm huh the an and so of to is it in on at".split(" "));

export function isMeaningfulTranscript(text: string, opts: { awaitingAnswer?: boolean } = {}): boolean {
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
    if (SHORT_OK.has(w) || NUMBER_WORDS.has(w) || /^\d+$/.test(w)) return true;
    // Whisper writes "you" on silence, but it is also the answer to "What does 'thou' mean?".
    if (w === "you") return !!opts.awaitingAnswer;
    return w.length >= 2 && /[aeiouy]/.test(w) && !FILLER_WORDS.has(w);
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
/** One-word lines Whisper makes up on noise. */
const STOCK_ONE_WORD = /^(?:thanks|bye|goodbye|you|so|oh|okay)\b[.!?]*$/i;

/** Two- and three-word lines it makes up on noise. */
const STOCK_PHRASE = /^(?:thank|thanks|i'?m|i am|it'?s|that'?s|bye|good ?bye|see you|you|oh|so|the|and|all right|very good|please (?:like|subscribe))\b/i;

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
  // One word answering the tutor ("Red.") has no context either: it decodes around -0.6 to -0.9.
  if (opts.awaitingAnswer && words === 1 && !STOCK_ONE_WORD.test(text.trim())) return confidence < minConfidence - 0.25;
  // "Hey tutor!" came back at -0.78 and "Okay, start." at -0.79: nobody answered the child.
  if (words >= 2 && words <= 3 && !STOCK_PHRASE.test(text.trim())) return confidence < minConfidence - 0.25;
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
/** Last words that always lead on to something: nobody ends a question with "the" or "because". */
const LEADS_ON =
  /\b(?:and|or|but|because|the|a|an|my|your|of|to|in|at|with|from|for|by|if|when|than|between|about|is|are|was|were|um+|uh+|like|as|into|i|explain|why does|why do|how do|how does|what does|what do|tell me|can you|could you|i think)$/i;

/** The transcript stops mid-sentence. Whisper puts a full stop there all the same. */
export function soundsUnfinished(text: string): boolean {
  const t = text.trim();
  if (/(?:\.\.\.|…|,|[-–—])$/.test(t)) return true;
  if (/^(?:yes|yeah|no|ok|okay)\b/i.test(t)) return false; // "Yes, it is."
  const words = t.replace(/[\s.?!]+$/, "");
  // "What is it about?", "Which group is it in?" are whole questions; "What is the?" is not.
  if (/\?$/.test(t) && /\b(?:of|to|in|on|at|with|from|for|by|about|like|is|are|was|were|as|into)$/i.test(words) && words.split(/\s+/).length > 3) return false;
  return LEADS_ON.test(words);
}

export function trimTrailingHang(pcm: Int16Array, hangMs: number, padMs = 300, sampleRate = 16000): Int16Array {
  const drop = Math.floor((sampleRate * Math.max(0, hangMs - padMs)) / 1000);
  return drop > 0 && pcm.length - drop >= sampleRate * 0.2 ? pcm.subarray(0, pcm.length - drop) : pcm;
}

/** Loudest quarter second: averaging a soft one-word answer with the silence around it hid it. */
export function loudestRms(pcm: Int16Array, sampleRate = 16000): number {
  const win = sampleRate / 4;
  if (pcm.length <= win) return pcmSpeechRms(pcm);
  let best = 0;
  for (let i = 0; i + win <= pcm.length; i += win / 2) best = Math.max(best, pcmSpeechRms(pcm.subarray(i, i + win)));
  return best;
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

/**
 * Whisper's sound-alikes for a number said on its own. Out of context "two" is
 * acoustically "do / to / too", "four" is "for", "eight" is "ate" — and a bare
 * number is exactly what a student says to "What is 2 to the power 3?".
 */
const NUMBER_HOMOPHONES: Record<string, string> = {
  do: "2", doo: "2", due: "2", dew: "2", tu: "2", tew: "2", to: "2", too: "2", two: "2",
  for: "4", fore: "4", four: "4", foe: "4",
  ate: "8", eight: "8", ait: "8",
  won: "1", one: "1", wan: "1", wun: "1", vun: "1", wannu: "1", vannu: "1", onnu: "1",
  tree: "3", three: "3",
  sicks: "6", six: "6",
  nein: "9", nine: "9",
  zero: "0",
  five: "5", seven: "7", ten: "10",
};
/** Words that may sit in a spoken numeric answer without making it a sentence. */
const ANSWER_GLUE = new Set([
  "minus", "plus", "times", "into", "by", "divided", "over", "equals", "equal", "is", "it's", "its", "it",
  "the", "answer", "power", "to", "of", "and", "um", "uh", "hmm", "so", "i", "think", "x", "-", "+", "×", "÷", "=", "^",
]);
const DIGIT_TOKEN = /^[-−]?\d+(?:[.,/]\d+)?%?$/;

/**
 * When the tutor is waiting on a number, turn a transcript made only of numbers,
 * operators and number sound-alikes into digits: "Do!" → "2", "4 - 2. Do!" → "4 - 2. 2",
 * "do do do do" → "2". Anything with a real word in it is returned unchanged, so
 * "Do you mean 10 to the power 2?" is never touched.
 */
export function fixNumberHomophones(text: string, expectNumber: boolean): string {
  const raw = (text || "").trim();
  if (!expectNumber || !raw) return raw;
  const tokens = raw.split(/\s+/);
  const cores = tokens.map((t) => t.replace(/^[^\w−+×÷=^-]+|[^\w%]+$/g, "").toLowerCase());
  let swapped = false;
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const core = cores[i];
    if (!core) {
      out.push(tokens[i]);
      continue;
    }
    if (DIGIT_TOKEN.test(core) || NUMBER_WORDS.has(core) && !NUMBER_HOMOPHONES[core]) {
      out.push(tokens[i]);
      continue;
    }
    // "10 to the power 2", "equal to 4": "to" is the word there, not the number.
    const next = cores[i + 1] || "";
    const prev = cores[i - 1] || "";
    const wordUse = (core === "to" || core === "too" || core === "for") && (next === "the" || prev === "equal");
    if (NUMBER_HOMOPHONES[core] && !wordUse) {
      out.push(tokens[i].replace(new RegExp(core, "i"), NUMBER_HOMOPHONES[core]));
      swapped = true;
      continue;
    }
    if (ANSWER_GLUE.has(core)) {
      out.push(tokens[i]);
      continue;
    }
    return raw; // a real word: this is a sentence, leave it alone
  }
  if (!swapped) return raw;
  const joined = out.join(" ");
  // "Do do do do." is one answer said several times, not 2222.
  const digits = joined.match(/\d+/g) || [];
  const onlyRepeats = digits.length > 1 && digits.every((d) => d === digits[0]) &&
    joined.replace(/\d+|[\s.,!?]/g, "") === "";
  return onlyRepeats ? (digits[0] ?? joined) : joined;
}

/** Is the tutor's last line a question whose answer is a number? */
export function expectsNumericAnswer(lastAssistant: string, subject = "", awaitingAnswer = false): boolean {
  const asked: string = (lastAssistant || "").match(/[^.!?]*\?/g)?.pop() ?? "";
  if (!asked) return false;
  const mathy = /\d|\b(power|times|plus|minus|multipl|divid|square|cube|sum|product|how many|how much|what number|equals?|exponent|base)\b/i.test(asked);
  if (!mathy) return false;
  return awaitingAnswer || /math/i.test(subject) || /\b(what is|what's|how many|how much|calculate|find|work out)\b/i.test(asked);
}

/**
 * Whisper decodes a very short clip much better with silence around it: a lone
 * "two" with speech right at the edges is where "do" comes from. Pads clips under
 * 1.5 s with 250 ms of silence on each side.
 */
export function padShortClip(pcm: Int16Array, sampleRate = 16000, maxMs = 1500, padMs = 250): Int16Array {
  if (pcm.length >= (sampleRate * maxMs) / 1000) return pcm;
  const pad = Math.floor((sampleRate * padMs) / 1000);
  const out = new Int16Array(pcm.length + pad * 2);
  out.set(pcm, pad);
  return out;
}


/**
 * Whisper sometimes writes its prompt back before the student's words: the tutor's last question
 * goes into the prompt, and "Which use sounds most interesting to you? Tell me about the uses of
 * concave mirrors." came back after a barge-in (live voice test 2026-12-21). Drop that copy.
 */
export function stripPromptLeak(text: string, lastAssistant: string): string {
  const t = (text || "").trim();
  const asked = (lastAssistant || "").match(/[^.!?]*\?/g)?.pop()?.trim() || "";
  const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9' ]+/g, " ").split(/\s+/).filter(Boolean);
  const q = norm(asked);
  if (q.length < 3) return t;
  const words = t.split(/\s+/);
  let i = 0;
  let k = 0;
  // Walk the transcript's words while they repeat the question, word for word.
  while (i < words.length && k < q.length) {
    const w = norm(words[i]);
    if (!w.length) { i++; continue; }
    if (w.join(" ") !== q.slice(k, k + w.length).join(" ")) break;
    k += w.length;
    i++;
  }
  if (k < q.length) return t;
  const rest = words.slice(i).join(" ").trim();
  return rest || t;
}
