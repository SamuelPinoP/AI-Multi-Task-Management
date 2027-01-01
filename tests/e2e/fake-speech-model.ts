import type { BrowserContext, Page, Request } from "@playwright/test";

type FakeWindow = typeof window & { speechWorker: { waits: boolean; heard: number; send: (() => void)[] } };

/**
 * A speech model of the tests' own, in the place of the 80 MB that the browser gets from Hugging Face (#802): two small
 * networks and the words they know. The library, what runs the model and AI Multi's own rules are the real ones. It hears a
 * loud sound as one sentence, in the language it's told, and a quiet one as nobody speaking.
 */

const SENTENCES = { en: "We could take the early train.", es: "Podemos tomar el tren temprano." };
/** What the tests say it wrote. */
export const HEARD = SENTENCES.en;
export const HEARD_IN_SPANISH = SENTENCES.es;

/** The words as the model has them: a space is a letter of its own, written "Ġ". */
const wordsOf = (sentence: string) => (sentence.match(/ ?[^ .]+|\./g) ?? []).map((word) => word.replace(" ", "Ġ"));
const WORDS = [...new Set(Object.values(SENTENCES).flatMap(wordsOf))];
/** What isn't a word comes after them, the end first and then the start. The library knows these by name. */
const MARKS = ["<|endoftext|>", "<|startoftranscript|>", "<|en|>", "<|es|>", "<|translate|>", "<|transcribe|>", "<|nocaptions|>", "<|notimestamps|>"];
const TOKENS = [...WORDS, ...MARKS];
const token = (name: string) => TOKENS.indexOf(name);

// ---------------------------------------------------------------------------
// The networks, as files in ONNX's format, which is Protocol Buffers.

function varint(value: number) {
  const bytes = [];
  for (; value > 127; value = Math.floor(value / 128)) bytes.push((value % 128) | 128);
  return Buffer.from([...bytes, value]);
}
const number = (field: number, value: number) => Buffer.concat([varint(field * 8), varint(value)]);
const bytes = (field: number, value: Buffer | string) => Buffer.concat([varint(field * 8 + 2), varint(Buffer.byteLength(value)), Buffer.from(value as string)]);
const FLOAT = 1;
const INT64 = 7;
const BOOL = 9;

/** An input or an output. A size that's a word is one that changes. */
function value(name: string, type: number, sizes: (number | string)[]) {
  const shape = Buffer.concat(sizes.map((size) => bytes(1, typeof size === "number" ? number(1, size) : bytes(2, size))));
  return Buffer.concat([bytes(1, name), bytes(2, bytes(1, Buffer.concat([number(1, type), bytes(2, shape)])))]);
}

function constant(name: string, sizes: number[], values: number[], type = FLOAT) {
  const raw = type === FLOAT ? Buffer.from(new Float32Array(values).buffer) : Buffer.from(new BigInt64Array(values.map(BigInt)).buffer);
  return Buffer.concat([...sizes.map((size) => number(1, size)), number(2, type), bytes(8, name), bytes(9, raw)]);
}

/** A step, with settings that are whole numbers or lists of them. */
function step(type: string, inputs: string[], output: string, settings: Record<string, number | number[]> = {}) {
  const written = Object.entries(settings).map(([name, setting]) =>
    Buffer.concat([bytes(1, name), ...(typeof setting === "number" ? [number(3, setting), number(20, 2)] : [...setting.map((one) => number(8, one)), number(20, 7)])]),
  );
  return Buffer.concat([...inputs.map((name) => bytes(1, name)), bytes(2, output), bytes(4, type), ...written.map((setting) => bytes(5, setting))]);
}

function network({ inputs, outputs, constants, steps }: Record<"inputs" | "outputs" | "constants" | "steps", Buffer[]>) {
  const graph = Buffer.concat([
    ...steps.map((its) => bytes(1, its)),
    bytes(2, "tests"),
    ...constants.map((its) => bytes(5, its)),
    ...inputs.map((its) => bytes(11, its)),
    ...outputs.map((its) => bytes(12, its)),
  ]);
  return Buffer.concat([number(1, 8), bytes(7, graph), bytes(8, number(2, 13))]);
}

/** Hears how loud the loudest part of the sound is. */
const encoder = () =>
  network({
    inputs: [value("input_features", FLOAT, ["batch_size", 80, 3000])],
    outputs: [value("last_hidden_state", FLOAT, ["batch_size", 1, 1])],
    constants: [],
    steps: [step("ReduceMax", ["input_features"], "last_hidden_state", { axes: [1, 2], keepdims: 1 })],
  });

/** How sure it is of something, and how it is of something that goes before that. */
const SURE = 10;
const SURER = 20;
/** A hum at full volume is 1.4 and more, as the library writes loudness down, and one that's a two-hundredth of it 0.3. */
const QUIET = 0.9;

/** Says which word comes after the last one. In its memory it keeps all that it was told and said, so it knows the language. */
function decoder() {
  const next = TOKENS.map(() => TOKENS.map(() => 0));
  for (const sentence of Object.values(SENTENCES)) {
    const said = [...wordsOf(sentence), "<|endoftext|>"].map(token);
    for (const [index, word] of said.entries()) if (index > 0) next[said[index - 1]][word] = SURER;
  }
  next[token("<|startoftranscript|>")][token("<|en|>")] = SURE;
  next[token("<|notimestamps|>")][token(wordsOf(SENTENCES.en)[0])] = SURE / 2;
  const only = (name: string, sure: number) => TOKENS.map((its) => (its === name ? sure : 0));
  const memory = (name: string, length: string) => value(name, FLOAT, ["batch_size", 1, length, 1]);
  return network({
    inputs: [
      value("encoder_hidden_states", FLOAT, ["batch_size", "encoder_sequence_length", 1]),
      value("input_ids", INT64, ["batch_size", "decoder_sequence_length"]),
      memory("past_key_values.0.decoder.key", "past_decoder_sequence_length"),
      value("use_cache_branch", BOOL, [1]),
    ],
    outputs: [value("logits", FLOAT, ["batch_size", "decoder_sequence_length", TOKENS.length]), memory("present.0.decoder.key", "decoder_length")],
    constants: [
      constant("next", [TOKENS.length, TOKENS.length], next.flat()),
      constant("quiet", [1], [QUIET]),
      constant("nobody", [TOKENS.length], only("<|nocaptions|>", SURER)),
      constant("spanish", [1], [token("<|es|>")]),
      constant("spanish start", [TOKENS.length], only(wordsOf(SENTENCES.es)[0], SURE)),
      constant("half", [1], [0.5]),
      constant("as memory", [4], [1, 1, -1, 1], INT64),
      constant("as one", [3], [1, 1, 1], INT64),
    ],
    steps: [
      step("Gather", ["next", "input_ids"], "by word", { axis: 0 }),
      step("Less", ["encoder_hidden_states", "quiet"], "is quiet"),
      step("Cast", ["is quiet"], "is quiet 1", { to: FLOAT }),
      step("Mul", ["is quiet 1", "nobody"], "by loudness"),
      step("Add", ["by word", "by loudness"], "by both"),
      step("Cast", ["input_ids"], "told", { to: FLOAT }),
      step("Reshape", ["told", "as memory"], "told now"),
      step("Concat", ["past_key_values.0.decoder.key", "told now"], "present.0.decoder.key", { axis: 2 }),
      step("Sub", ["present.0.decoder.key", "spanish"], "from spanish"),
      step("Abs", ["from spanish"], "how far"),
      step("ReduceMin", ["how far"], "how far 1", { axes: [0, 1, 2, 3], keepdims: 0 }),
      step("Less", ["how far 1", "half"], "is spanish"),
      step("Cast", ["is spanish"], "is spanish 1", { to: FLOAT }),
      step("Reshape", ["is spanish 1", "as one"], "is spanish 3"),
      step("Mul", ["is spanish 3", "spanish start"], "by language"),
      step("Add", ["by both", "by language"], "logits"),
    ],
  });
}

// ---------------------------------------------------------------------------
// The other files

const mark = (content: string) => ({ id: token(content), content, single_word: false, lstrip: false, rstrip: false, normalized: false, special: true });

const FILES: Record<string, () => Buffer | object> = {
  "config.json": () => ({
    model_type: "whisper",
    architectures: ["WhisperForConditionalGeneration"],
    is_encoder_decoder: true,
    vocab_size: TOKENS.length,
    d_model: 1,
    encoder_layers: 1,
    encoder_attention_heads: 1,
    decoder_layers: 1,
    decoder_attention_heads: 1,
    num_mel_bins: 80,
    max_source_positions: 1500,
    max_target_positions: 448,
    decoder_start_token_id: token("<|startoftranscript|>"),
    eos_token_id: token("<|endoftext|>"),
    pad_token_id: token("<|endoftext|>"),
    bos_token_id: token("<|endoftext|>"),
  }),
  "generation_config.json": () => ({
    is_multilingual: true,
    decoder_start_token_id: token("<|startoftranscript|>"),
    eos_token_id: token("<|endoftext|>"),
    pad_token_id: token("<|endoftext|>"),
    bos_token_id: token("<|endoftext|>"),
    max_length: 448,
    lang_to_id: { "<|en|>": token("<|en|>"), "<|es|>": token("<|es|>") },
    task_to_id: { transcribe: token("<|transcribe|>"), translate: token("<|translate|>") },
    no_timestamps_token_id: token("<|notimestamps|>"),
    suppress_tokens: [],
    begin_suppress_tokens: [token("<|endoftext|>")],
  }),
  "preprocessor_config.json": () => ({
    feature_extractor_type: "WhisperFeatureExtractor",
    processor_class: "WhisperProcessor",
    chunk_length: 30,
    feature_size: 80,
    hop_length: 160,
    n_fft: 400,
    n_samples: 480_000,
    nb_max_frames: 3_000,
    padding_side: "right",
    padding_value: 0,
    return_attention_mask: false,
    sampling_rate: 16_000,
  }),
  "tokenizer_config.json": () => ({
    tokenizer_class: "WhisperTokenizer",
    clean_up_tokenization_spaces: true,
    model_max_length: 1_024,
    bos_token: "<|endoftext|>",
    eos_token: "<|endoftext|>",
    pad_token: "<|endoftext|>",
    unk_token: "<|endoftext|>",
    added_tokens_decoder: Object.fromEntries(MARKS.map((name) => [token(name), { ...mark(name), id: undefined }])),
  }),
  "tokenizer.json": () => ({
    version: "1.0",
    truncation: null,
    padding: null,
    added_tokens: MARKS.map(mark),
    normalizer: null,
    pre_tokenizer: { type: "ByteLevel", add_prefix_space: false, trim_offsets: true, use_regex: true },
    post_processor: null,
    decoder: { type: "ByteLevel", add_prefix_space: true, trim_offsets: true, use_regex: true },
    model: { type: "BPE", dropout: null, unk_token: null, continuing_subword_prefix: "", end_of_word_suffix: "", fuse_unk: false, vocab: Object.fromEntries(WORDS.map((word) => [word, token(word)])), merges: [] },
  }),
  "onnx/encoder_model_quantized.onnx": encoder,
  "onnx/decoder_model_merged_quantized.onnx": decoder,
};

const HUGGING_FACE = "https://huggingface.co/";

/**
 * Hugging Face for the pages that open from now on, with that model. No page gets anything else there, and every request is
 * kept to look at.
 */
export async function fakeSpeechModel(pages: Page | BrowserContext) {
  const asked: { file: string; method: string; body: string | null; referrer?: string }[] = [];
  let isBroken = false;
  let isAway = false;
  /** Files that don't come until the test lets them. */
  const held = new Map<string, Promise<void>>();

  await pages.route(`${HUGGING_FACE}**`, async (route) => {
    const request: Request = route.request();
    const file = new URL(request.url()).pathname.replace(/^\/onnx-community\/whisper-base\/resolve\/[0-9a-f]{40}\//, "");
    asked.push({ file, method: request.method(), body: request.postData(), referrer: request.headers().referer });
    await held.get(file);
    const make = FILES[file];
    if (isAway || !make) return route.fulfill({ status: isAway ? 503 : 404, headers: { "Access-Control-Allow-Origin": "*" } }).catch(() => undefined);
    const made = make();
    const body = Buffer.isBuffer(made) ? (isBroken ? made.subarray(0, made.length / 2) : made) : JSON.stringify(made);
    // The page may have gone meanwhile.
    await route.fulfill({ status: 200, headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" }, contentType: "application/octet-stream", body }).catch(() => undefined);
  });

  // The page's worker writes the words, so the test holds what the page asks of it.
  await pages.addInitScript(() => {
    // Also in the next page of the tab, while the test says so.
    const speechWorker: FakeWindow["speechWorker"] = { waits: sessionStorage.getItem("speech-waits") !== null, heard: 0, send: [] };
    const { postMessage } = Worker.prototype;
    Worker.prototype.postMessage = function (this: Worker, message: unknown, transfer?: StructuredSerializeOptions | Transferable[]) {
      const send = () => {
        speechWorker.heard += 1;
        postMessage.call(this, message, transfer as StructuredSerializeOptions);
      };
      if (speechWorker.waits) speechWorker.send.push(send);
      else send();
    };
    Object.assign(window, { speechWorker });
  });

  return {
    asked,
    /** Everything it has. */
    files: Object.keys(FILES),
    /** Its two networks come as files that can't run. */
    breakIt: (broken = true) => {
      isBroken = broken;
    },
    /** Hugging Face answers that it can't now. */
    goAway: (away = true) => {
      isAway = away;
    },
    /** How many times it was asked to hear up to 30 seconds since the page opened. */
    heard: (page: Page) => page.evaluate(() => (window as FakeWindow).speechWorker.heard),
    /**
     * It writes nothing in this tab until what this returns is called: all of it then, or with `justOne` only what it was
     * asked first.
     */
    async takeItsTime(page: Page) {
      await page.evaluate(() => {
        sessionStorage.setItem("speech-waits", "1");
        (window as FakeWindow).speechWorker.waits = true;
      });
      return (justOne = false) =>
        page.evaluate((one) => {
          const { speechWorker } = window as FakeWindow;
          speechWorker.waits = one;
          if (!one) sessionStorage.removeItem("speech-waits");
          for (const send of speechWorker.send.splice(0)) send();
        }, justOne);
    },
    /** Its biggest file, which comes last, doesn't come until what this returns is called. */
    hold() {
      const file = "onnx/decoder_model_merged_quantized.onnx";
      let release = () => {};
      held.set(file, new Promise<void>((resolve) => (release = resolve)));
      return () => {
        held.delete(file);
        release();
      };
    },
  };
}

/** Too little memory for the speech model, in the pages that open from now on. */
export async function withoutMemory(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "deviceMemory", { configurable: true, get: () => 1 });
  });
}
