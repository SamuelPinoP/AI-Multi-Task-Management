// Reads a recording's sound for the speech model (#802). Only a page can decode it, not a worker.
import { SAMPLE_RATE, WINDOW, windowEnd } from "@/lib/voice-notes/speech";
import { cutWebm } from "@/lib/voice-notes/webm";

/** How much is decoded at once: 4 MB of samples, where all of a long recording would be 150. */
const PIECE_SECONDS = 60;

/** One channel, with the samples that the model hears. Rejects when this browser can't play the file. */
async function decode(file: ArrayBuffer) {
  const sound = await new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(file);
  const channels = Array.from({ length: sound.numberOfChannels }, (_, index) => sound.getChannelData(index));
  return channels.length === 1 ? channels[0] : channels[0].map((_, index) => channels.reduce((sum, samples) => sum + samples[index], 0) / channels.length);
}

/** The sound from second `from` on, as much at once as the model hears, and the second that each part ends at. */
export async function* soundFrom(recording: Blob, from: number) {
  const bytes = new Uint8Array(await recording.arrayBuffer());
  const pieces = cutWebm(bytes, PIECE_SECONDS) ?? [{ bytes, startsAt: 0 }];
  let endsAt = from;
  let samples = new Float32Array(0);
  for (const [index, piece] of pieces.entries()) {
    const isLast = index === pieces.length - 1;
    // It was heard before, all of it.
    if (!isLast && pieces[index + 1].startsAt <= from) continue;
    const decoded = (await decode(piece.bytes.buffer)).subarray(Math.max(0, Math.round((from - piece.startsAt) * SAMPLE_RATE)));
    const before = samples;
    samples = new Float32Array(before.length + decoded.length);
    samples.set(before);
    samples.set(decoded, before.length);
    while (samples.length > WINDOW || (isLast && samples.length > 0)) {
      const end = windowEnd(samples);
      endsAt += end / SAMPLE_RATE;
      yield { samples: samples.slice(0, end), endsAt };
      samples = samples.slice(end);
    }
  }
}
