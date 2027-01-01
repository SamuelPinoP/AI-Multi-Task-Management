// The speech model that writes a recording's words on the device (#802): Whisper base, which Hugging Face gives to anyone for
// free, and never gets the sound. It comes once and stays in a cache of its own. Nothing in it is anyone's, so it's still
// there after logging out.

export const MODEL = "onnx-community/whisper-base";
/** One version of it, so that every device has the files that were tried. */
export const MODEL_REVISION = "27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c";
const HOST = "https://huggingface.co/";

/** Its files and their size in bytes, the small ones first: without a connection, that's noticed at once. */
const FILES = (
  [
    ["config.json", 2_243],
    ["generation_config.json", 3_832],
    ["preprocessor_config.json", 339],
    ["tokenizer_config.json", 282_682],
    ["tokenizer.json", 2_480_466],
    ["onnx/encoder_model_quantized.onnx", 23_201_314],
    ["onnx/decoder_model_merged_quantized.onnx", 53_693_315],
  ] as const
).map(([file, bytes]) => ({ address: `${HOST}${MODEL}/resolve/${MODEL_REVISION}/${file}`, bytes }));
/** About as big as the part of AI Multi that runs it, which comes along. It travels compressed, as 4 MB. */
const RUNTIME_BYTES = 15_000_000;

const CACHE_PREFIX = "ai-multi-speech-";
const CACHE = CACHE_PREFIX + MODEL_REVISION.slice(0, 8);

/** A download that nothing arrives of for so many seconds has stopped. None go by while a phone has the page asleep. */
const STALLED_SECONDS = 30;

/** Whether all of it is in this browser, which may clear it to make room. */
export async function isModelHere() {
  if (!(await caches.has(CACHE))) return false;
  const cache = await caches.open(CACHE);
  return (await Promise.all(FILES.map(({ address }) => cache.match(address)))).every(Boolean);
}

/**
 * Gets what isn't here yet of the model and of `runtime`, the file of AI Multi that runs it. `onPart` hears how much there
 * is, from 0 to 1. It rejects when that couldn't come or `stop` was used, which leaves the files that were done, and with a
 * QuotaExceededError when there's no room for it.
 */
export async function getModel(runtime: string, onPart: (part: number) => void = () => undefined, stop = new AbortController()) {
  for (const name of await caches.keys()) if (name.startsWith(CACHE_PREFIX) && name !== CACHE) await caches.delete(name);
  const cache = await caches.open(CACHE);
  const files = [...FILES, { address: runtime, bytes: RUNTIME_BYTES }];
  const all = files.reduce((sum, { bytes }) => sum + bytes, 0);
  let before = 0;
  for (const { address, bytes } of files) {
    if (!(await cache.match(address))) await getFile(cache, address, (arrived) => onPart((before + Math.min(arrived, bytes)) / all), stop);
    before += bytes;
    onPart(before / all);
  }
}

/** Puts a file in the cache as it arrives, so that it's never in memory whole. One that stops halfway leaves nothing there. */
async function getFile(cache: Cache, address: string, onBytes: (arrived: number) => void, stop: AbortController) {
  let arrived = 0;
  let quietFor = 0;
  const timer = setInterval(() => {
    quietFor += 1;
    if (quietFor >= STALLED_SECONDS) stop.abort();
  }, 1_000);
  try {
    const response = await fetch(address, { signal: stop.signal, credentials: "omit", referrerPolicy: "no-referrer" });
    if (!response.ok || !response.body) throw new Error(`A file of the speech model didn't come: ${response.status}`);
    const counted = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(piece, through) {
          quietFor = 0;
          arrived += piece.length;
          onBytes(arrived);
          through.enqueue(piece);
        },
      }),
    );
    await cache.put(address, new Response(counted, { headers: { "Content-Type": "application/octet-stream" } }));
  } finally {
    clearInterval(timer);
  }
}

/** A file of all that, for the library that runs the model. It asks for some with a version after the address. */
export async function modelFile(address: string) {
  const cache = await caches.open(CACHE);
  return cache.match(address, { ignoreSearch: true });
}

/**
 * Keeps the other files of AI Multi that ran the model beside it, and lets go of an older version's. The service worker looks
 * here too (public/sw.js): it keeps only the latest few hundred of AI Multi's files itself, so after some updates these would
 * be gone, and the words with them while there's no connection.
 */
export async function keepBesideModel(addresses: readonly string[]) {
  const cache = await caches.open(CACHE);
  const own = (await cache.keys()).map(({ url }) => url).filter((url) => !url.startsWith(HOST));
  await Promise.all(own.filter((url) => !addresses.includes(url)).map((url) => cache.delete(url)));
  await Promise.all(addresses.filter((address) => !own.includes(address)).map((address) => cache.add(address)));
}

export function deleteModel() {
  return caches.delete(CACHE);
}
