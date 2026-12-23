export type ByteRange = { start: number; end: number };

/**
 * Parses a single-range `Range: bytes=...` header against a body of `size`
 * bytes. Returns null when the whole body should be sent (no header, an
 * unsupported unit or several ranges) and "unsatisfiable" for a 416.
 */
export function parseByteRange(header: string | null, size: number): ByteRange | "unsatisfiable" | null {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;

  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return null;
  if (size <= 0) return "unsatisfiable";

  if (rawStart === "") {
    // Suffix range: the last N bytes.
    const length = Number(rawEnd);
    if (length <= 0) return "unsatisfiable";
    return { start: Math.max(0, size - length), end: size - 1 };
  }

  const start = Number(rawStart);
  const end = rawEnd === "" ? size - 1 : Math.min(Number(rawEnd), size - 1);
  if (start >= size || end < start) return "unsatisfiable";
  return { start, end };
}

/** Answers with a file's bytes, or the part of them the request asks for (Range), so videos can seek (Safari won't play video at all without it). */
export function bytesResponse(req: Pick<Request, "headers">, body: Uint8Array, contentHeaders: Record<string, string>) {
  const size = body.byteLength;
  const headers = { ...contentHeaders, "Accept-Ranges": "bytes" };
  const range = parseByteRange(req.headers.get("range"), size);
  if (range === "unsatisfiable") return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
  if (!range) return new Response(body as Uint8Array<ArrayBuffer>, { headers: { ...headers, "Content-Length": String(size) } });
  return new Response(body.subarray(range.start, range.end + 1) as Uint8Array<ArrayBuffer>, {
    status: 206,
    headers: { ...headers, "Content-Length": String(range.end - range.start + 1), "Content-Range": `bytes ${range.start}-${range.end}/${size}` },
  });
}
