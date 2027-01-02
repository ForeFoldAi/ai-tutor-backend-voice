export type VoiceSessionHandle = { id: string };

export interface IVoiceProvider {
  startSession(): Promise<VoiceSessionHandle>;
  stopSession(): Promise<void>;
  interrupt(): Promise<void>;
}

export type SttHints = {
  /** Student JWT, used only when VOICE_INTERNAL_TOKEN is unset. */
  token?: string;
  subject?: string;
  /** Lesson vocabulary (chapter / topic) to bias decoding. */
  prompt?: string;
};

export type SttResult = {
  text: string;
  /** Mean Whisper avg_logprob (0 is certain, below -1 is a guess); undefined when not reported. */
  confidence?: number;
  /** groq | faster-whisper — a run of local fallbacks means Groq is rate-limited. */
  provider?: string;
};

export interface ISTTProvider {
  /** Mono 16 kHz PCM. */
  transcribe(pcm: Int16Array, hints?: SttHints): Promise<SttResult>;
}

export interface ITTSProvider {
  /** `accessToken` is only used by providers that call back into FastAPI. */
  synthesize(
    text: string,
    accessToken?: string,
    rateOffset?: number,
    /** Resolve with the first sound; the remaining audio follows in `rest`. */
    stream?: boolean,
  ): Promise<SpokenAudio>;
}

export type SpokenAudio = { pcm: Float32Array; sampleRate: number; rest?: AsyncIterable<Float32Array> };
