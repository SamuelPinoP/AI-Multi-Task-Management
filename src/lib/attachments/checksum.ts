/** A file's SHA-256 as hex: what says that a copy that arrived is the file that was attached (#743). */
export async function fileChecksum(bytes: BufferSource) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
