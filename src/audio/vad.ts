import { PCM_SAMPLE_RATE } from "./pcm";

export type VadEvent = "start" | "stop" | "speech" | "silence";
export type SileroInfer = (frame: Float32Array, state: Float32Array) => Promise<{ p: number; state: Float32Array }>;

export const SILERO_WINDOW = 512;
const STATE_LEN = 2 * 1 * 128;
const START_P = 0.5;
const END_P = 0.35;
const MODEL_ID = "onnx-community/silero-vad";

let loaded: Promise<SileroInfer> | null = null;

export function loadSilero(): Promise<SileroInfer> {
  if (!loaded) {
    loaded = (async () => {
      const { AutoModel, Tensor } = await import("@huggingface/transformers");
      const model = await AutoModel.from_pretrained(MODEL_ID, {
        config: { model_type: "custom" } as never,
        dtype: "fp32",
        // One tiny model per 32 ms window per student: extra threads only contend.
        session_options: { intraOpNumThreads: 1, interOpNumThreads: 1 },
      } as never);
      const sr = new Tensor("int64", BigInt64Array.from([BigInt(PCM_SAMPLE_RATE)]), []);
      return async (frame, state) => {
        const input = new Tensor("float32", frame, [1, frame.length]);
        const st = new Tensor("float32", state, [2, 1, 128]);
        const out = await model({ input, state: st, sr });
        const p = Number(out.output.data[0]);
        const next = new Float32Array(STATE_LEN);
        next.set(out.stateN.data as ArrayLike<number>);
        input.dispose();
        st.dispose();
        out.output.dispose();
        out.stateN.dispose();
        return { p, state: next };
      };
    })();
    // A transient download failure must not leave the server deaf until restart.
    loaded.catch(() => {
      loaded = null;
    });
  }
  return loaded;
}

export class SileroVad {
  private leftover = new Float32Array(0);
  private state = new Float32Array(STATE_LEN);
  private speaking = false;
  /** Audio heard so far, in ms. Silence is timed by the audio itself: arrival time ends turns early on a network stall. */
  private clockMs = 0;
  private lastVoiceAt = 0;
  private voicedFrames = 0;
  private endedVoicedFrames = 0;
  private infer: SileroInfer | null;
  private readonly hangMs: number;

  constructor(opts: { hangMs?: number; infer?: SileroInfer } = {}) {
    this.hangMs = opts.hangMs ?? 900;
    this.infer = opts.infer ?? null;
  }

  get active(): boolean {
    return this.speaking;
  }

  /**
   * Voiced audio (frames above the start threshold) in the segment that last
   * stopped. Hang frames don't count, so a click plus 1.5 s of hang is ~32 ms.
   */
  get lastVoicedMs(): number {
    return (this.endedVoicedFrames * SILERO_WINDOW * 1000) / PCM_SAMPLE_RATE;
  }

  /** Voiced audio so far in the segment being captured. */
  get voicedMs(): number {
    return (this.voicedFrames * SILERO_WINDOW * 1000) / PCM_SAMPLE_RATE;
  }

  async ready(): Promise<void> {
    if (!this.infer) this.infer = await loadSilero();
  }

  async push(samples: Int16Array): Promise<VadEvent[]> {
    if (!this.infer) this.infer = await loadSilero();
    const f32 = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i++) f32[i] = samples[i] / 32768;
    const merged = new Float32Array(this.leftover.length + f32.length);
    merged.set(this.leftover);
    merged.set(f32, this.leftover.length);
    const events: VadEvent[] = [];
    let o = 0;
    while (o + SILERO_WINDOW <= merged.length) {
      const frame = merged.subarray(o, o + SILERO_WINDOW);
      const { p, state } = await this.infer(frame, this.state);
      this.state = new Float32Array(state);
      this.clockMs += (SILERO_WINDOW * 1000) / PCM_SAMPLE_RATE;
      events.push(this.step(p, this.clockMs));
      o += SILERO_WINDOW;
    }
    this.leftover = new Float32Array(merged.length - o);
    this.leftover.set(merged.subarray(o));
    if (!events.length) return [this.speaking ? "speech" : "silence"];
    return events;
  }

  reset(): void {
    this.leftover = new Float32Array(0);
    this.state = new Float32Array(STATE_LEN);
    this.speaking = false;
    this.lastVoiceAt = 0;
    this.voicedFrames = 0;
    this.endedVoicedFrames = 0;
  }

  private step(p: number, now: number): VadEvent {
    if (p >= START_P) {
      const started = !this.speaking;
      this.voicedFrames = started ? 1 : this.voicedFrames + 1;
      this.speaking = true;
      this.lastVoiceAt = now;
      return started ? "start" : "speech";
    }
    if (this.speaking) {
      if (p >= END_P) this.lastVoiceAt = now;
      if (now - this.lastVoiceAt >= this.hangMs) {
        this.speaking = false;
        this.endedVoicedFrames = this.voicedFrames;
        return "stop";
      }
      return "speech";
    }
    return "silence";
  }
}
