// The small picture of a photo or a video that other devices show until its file is there (#743). The device that adds
// the file makes it, and it travels with the attachment.
import { PREVIEW_MAX_BYTES } from "@/lib/attachments/core";
import type { AttachmentKind } from "@/lib/attachments/display";
import { compactPicture, decodeImage } from "@/lib/project-photo-client";

/** The longest side, in pixels, tried from the biggest: enough to recognize the picture, and a few KB. */
const SIDES = [240, 160, 96];
/** A video that shows no picture in this long goes without one. */
const VIDEO_WITHIN_MS = 5_000;

type Picture = { source: CanvasImageSource; width: number; height: number; close: () => void };

/** A video's first picture. */
async function videoFrame(file: Blob): Promise<Picture> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  const close = () => {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  };
  try {
    await new Promise<void>((resolve, reject) => {
      setTimeout(() => reject(new Error("The video showed no picture.")), VIDEO_WITHIN_MS);
      video.onerror = () => reject(new Error("The video can't be played here."));
      video.onseeked = () => resolve();
      // The very first frame is often black.
      video.onloadeddata = () => {
        video.currentTime = Math.min(0.1, video.duration || 0);
      };
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
      video.src = url;
    });
    return { source: video, width: video.videoWidth, height: video.videoHeight, close };
  } catch (error) {
    close();
    throw error;
  }
}

/** A photo's or a video's preview in base64, or null for another kind of file, or one this browser can't draw. */
export async function makePreview(file: Blob, kind: AttachmentKind): Promise<string | null> {
  if (kind !== "image" && kind !== "video") return null;
  let picture: Picture | null = null;
  try {
    picture = kind === "image" ? await decodeImage(file) : await videoFrame(file);
    const { width, height, source } = picture;
    if (!width || !height) return null;
    for (const side of SIDES) {
      const scale = Math.min(1, side / Math.max(width, height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext("2d");
      if (!context) return null;
      // JPEG has no transparency, so transparent parts turn white in every format alike.
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.imageSmoothingQuality = "high";
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      const blob = await compactPicture(canvas, 0.6);
      if (blob && blob.size <= PREVIEW_MAX_BYTES) return btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
    }
    return null;
  } catch {
    // Without one, its name shows until the file is there.
    return null;
  } finally {
    picture?.close();
  }
}
