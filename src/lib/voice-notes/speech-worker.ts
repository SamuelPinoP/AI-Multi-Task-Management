/**
 * Runs the speech model beside the page (#802), so that the page stays quick: it hears up to 30 seconds of sound and answers
 * with the words. write-words.ts starts it when there's something to write and ends it after, which gives back the 600 MB
 * that the model takes.
 *
 * It asks the network for nothing. The model and what runs it are in this browser by now (speech-model.ts), and the library
 * gets them from there or not at all.
 */
import { AutoProcessor, AutoTokenizer, env, LogitsProcessor, LogitsProcessorList, type Tensor, WhisperForConditionalGeneration } from "@huggingface/transformers";
import { isInvented, loopIn, speechLanguage, withoutLoops } from "@/lib/voice-notes/speech";
import { MODEL, MODEL_REVISION, modelFile } from "@/lib/voice-notes/speech-model";

/** Up to 30 seconds of sound, 16,000 samples a second, and the browser's name for its language. */
export type ToHear = { samples: Float32Array<ArrayBuffer>; language: string; runtime: string };
/** The words, "" when nobody spoke, and the files of AI Multi that it took to write them, beside the runtime. */
export type Heard = { words: string; files: string[] } | { problem: string };

/** What the model says about itself, in its files. */
type Rules = {
  /** The words end with it, and it's the first of the tokens that aren't words. */
  end: number;
  start: number;
  nobodySpeaks: number;
  /** What the text starts with: its language, that it's written down rather than translated, and that it has no times in it. */
  before: number[];
  /** Tokens that aren't speech, such as brackets and notes. */
  never: number[];
  /** What the words can't start with: a space alone, or nothing at all. */
  neverFirst: number[];
};

/** Chooses each next token, and notes how sure the model is. */
class Writing extends LogitsProcessor {
  noSpeech = 0;
  private sum = 0;
  private count = 0;

  constructor(private readonly rules: Rules) {
    super();
  }

  get confidence() {
    return this.sum / Math.max(1, this.count);
  }

  _call([said]: bigint[][], logits: Tensor) {
    const { before, end, start, never, neverFirst, nobodySpeaks } = this.rules;
    const scores = logits.data as Float32Array;
    const chance = (token: number) => {
      const most = scores.reduce((a, b) => Math.max(a, b), -Infinity);
      return Math.exp(scores[token] - most) / scores.reduce((sum, score) => sum + Math.exp(score - most), 0);
    };
    const words = said.length - 1 - before.length;
    if (words < 0) {
      if (said.length === 1) this.noSpeech = chance(nobodySpeaks);
      const next = before[said.length - 1];
      scores.fill(-Infinity);
      scores[next] = 0;
      return logits;
    }
    scores.fill(-Infinity, start);
    for (const token of words === 0 ? [...never, ...neverFirst] : never) scores[token] = -Infinity;
    // In circles: it has to go on with something else, or end.
    const tokens = said.slice(1 + before.length).map(Number);
    const loop = loopIn(tokens);
    if (loop) scores[tokens[tokens.length - loop]] = -Infinity;

    // The library takes the most likely one next.
    let best = end;
    for (let token = 0; token < start; token += 1) if (scores[token] > scores[best]) best = token;
    this.sum += Math.log(chance(best));
    this.count += 1;
    return logits;
  }
}

async function load(runtime: string) {
  Object.assign(env, {
    allowLocalModels: false,
    useBrowserCache: false,
    useWasmCache: false,
    useCustomCache: true,
    customCache: { match: modelFile, put: async () => undefined },
    fetch: async (address: string) => {
      throw new Error(`The speech model has no ${address} in this browser`);
    },
  });
  // Without an address, the library sets one at another company's server.
  env.backends.onnx.wasm!.wasmPaths = { wasm: runtime };
  env.backends.onnx.wasm!.wasmBinary = await (await modelFile(runtime))!.arrayBuffer();
  const version = { revision: MODEL_REVISION };
  const [tokenizer, processor, model] = await Promise.all([
    AutoTokenizer.from_pretrained(MODEL, version),
    AutoProcessor.from_pretrained(MODEL, version),
    WhisperForConditionalGeneration.from_pretrained(MODEL, { ...version, device: "wasm", dtype: "q8" }),
  ]);
  return { tokenizer, processor, model };
}

let loading: ReturnType<typeof load> | null = null;

async function hear({ samples, language, runtime }: ToHear): Promise<string> {
  loading ??= load(runtime);
  const { tokenizer, processor, model } = await loading;
  const said = model.generation_config as unknown as {
    decoder_start_token_id: number;
    eos_token_id: number;
    lang_to_id: Record<string, number>;
    task_to_id: Record<string, number>;
    no_timestamps_token_id: number;
    suppress_tokens: number[];
    begin_suppress_tokens: number[];
  };
  const [nobodySpeaks] = tokenizer.encode("<|nocaptions|>", { add_special_tokens: false });
  const writing = new Writing({
    end: said.eos_token_id,
    start: said.decoder_start_token_id,
    nobodySpeaks,
    before: [said.lang_to_id[`<|${speechLanguage(language)}|>`], said.task_to_id.transcribe, said.no_timestamps_token_id],
    never: said.suppress_tokens,
    neverFirst: said.begin_suppress_tokens,
  });
  const rules = new LogitsProcessorList();
  rules.push(writing);
  const { input_features: inputs } = await processor(samples);
  const tokens = (await model.generate({
    inputs,
    decoder_input_ids: [said.decoder_start_token_id],
    logits_processor: rules,
    // As much as the model has room for: some languages take many tokens.
    max_new_tokens: (model.config as unknown as { max_target_positions: number }).max_target_positions - 1,
    // The rules above are its own, and see how likely everything is before anything is ruled out.
    suppress_tokens: null,
    begin_suppress_tokens: null,
  } as unknown as Parameters<typeof model.generate>[0])) as Tensor;
  if (isInvented(writing)) return "";
  // What isn't a word, such as the start and the end, comes after the words in the model's list of tokens.
  const words = (tokens.tolist() as bigint[][])[0].map(Number).filter((token) => token < said.eos_token_id);
  return tokenizer.decode(withoutLoops(words)).trim();
}

/** The files of AI Multi that this worker is made of. */
function filesHere() {
  const loaded = performance.getEntriesByType("resource").map(({ name }) => name);
  // What comes after "#" isn't part of a file's address.
  const addresses = [self.location.href, ...loaded].map((address) => address.split("#")[0]);
  return [...new Set(addresses)].filter((address) => address.startsWith(self.location.origin));
}

self.onmessage = async ({ data }: MessageEvent<ToHear>) => {
  let answer: Heard;
  try {
    answer = { words: await hear(data), files: filesHere() };
  } catch (error) {
    answer = { problem: String(error) };
  }
  self.postMessage(answer);
};
