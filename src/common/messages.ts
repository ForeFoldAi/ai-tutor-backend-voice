/** Student-facing copy. Override with env VOICE_MSG_* if needed. */

export const MSG = {
  notInTextbook:
    process.env.VOICE_MSG_NOT_IN_TEXTBOOK ||
    "I can help with the topics covered in your textbook, but I don't have enough information about that in the material we're studying.",
  outOfScope: (classLevel: string, subject: string) =>
    process.env.VOICE_MSG_OUT_OF_SCOPE ||
    `I can help you with your ${classLevel} ${subject} topics. Let's continue with your lesson.`,
  didntCatch:
    process.env.VOICE_MSG_DIDNT_CATCH ||
    "Sorry, I didn't catch that. Could you say it again?",
  sttFail: "Sorry, I didn't catch that. Could you say it again?",
  llmFail: "I had a little trouble thinking just now. Could you ask that again?",
  /** The AI is busy or did not answer. Never blame the textbook: the topic may well be in it. */
  ragFail: "Sorry, I'm a little busy right now. Please ask me that again in a moment.",
  authExpired: "Your session expired. Please sign in again to continue voice tutoring.",
  notYourChapter: "This chapter is not in your subjects. Please open a chapter from My Learning, and we can start.",
  ttsFail: "I have an answer, but I couldn't speak it. Check the transcript.",
  webrtcFail: "We couldn't start the voice connection. Tap Start Talking to try again.",
  micDenied: "I need the microphone to hear you. Allow it in your browser, then try again.",
  unsupported: "This browser can't do live voice yet. Try Chrome on this device.",
  network: "We lost the connection. I'll listen again when you're back.",
  emptySpeech: "Sorry, I didn't catch that. Could you say it again?",
  timeout: "That took a bit too long. Let's try once more.",
  sessionLost: "I lost track of our session. Tap Start Talking to continue.",
  /** Student reacted instead of answering — keep the open question alive. */
  questionStillOpen: "Take a shot at that question whenever you're ready.",
  /** Quiz asked for before anything was taught — quiz questions only come from this session. */
  quizNothingYet:
    "We haven't covered anything together yet. Ask me about a topic first, and then I'll quiz you on it.",
};
