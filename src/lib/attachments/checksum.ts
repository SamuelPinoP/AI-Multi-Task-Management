// What a file's contents add up to, so a device that received one knows it's the same file (#743). It's the SHA-256 of
// the SHA-256 of each 1 MiB block, in order, as lowercase hex: browsers hash only what's in memory, and a file can be
// too big to be in it whole. Every device computes it the same way, so this can't change once files have one.

const BLOCK_BYTES = 1024 * 1024;
const DIGEST_BYTES = 32;

export async function fileChecksum(file: Blob) {
  const digests = new Uint8Array(Math.ceil(file.size / BLOCK_BYTES) * DIGEST_BYTES);
  for (let block = 0; block * BLOCK_BYTES < file.size; block += 1) {
    const bytes = await file.slice(block * BLOCK_BYTES, (block + 1) * BLOCK_BYTES).arrayBuffer();
    digests.set(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), block * DIGEST_BYTES);
  }
  const whole = new Uint8Array(await crypto.subtle.digest("SHA-256", digests));
  return Array.from(whole, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
