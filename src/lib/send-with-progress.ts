import { pageUserHeadersFor } from "@/components/session-watch";
import { noticeRequest } from "@/lib/kept-pages";

/** Like fetch, but reports upload progress, which fetch can't. The project chat's uploads and attachments (#743) use it. */
export function sendWithProgress(
  url: string,
  init: { method: string; headers?: Record<string, string>; body: XMLHttpRequestBodyInit; signal?: AbortSignal },
  onProgress: (fraction: number) => void,
) {
  return new Promise<Response>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(init.method, url);
    // To this site's API it says who the page was made for, as fetch does (#611); storage gets only its own headers.
    for (const [name, value] of Object.entries({ ...init.headers, ...pageUserHeadersFor(url) })) {
      xhr.setRequestHeader(name, value);
    }
    xhr.onloadend = noticeRequest(url, init) ?? null;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      const hasBody = ![204, 205, 304].includes(xhr.status);
      resolve(
        new Response(hasBody ? xhr.responseText : null, {
          status: xhr.status,
          headers: { "Content-Type": xhr.getResponseHeader("Content-Type") || "text/plain" },
        }),
      );
    };
    xhr.onerror = () => reject(new Error("The upload was interrupted. Check your connection and try again."));
    xhr.onabort = () => reject(new Error("The upload was cancelled."));
    if (init.signal?.aborted) return reject(new Error("The upload was cancelled."));
    init.signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(init.body);
  });
}
