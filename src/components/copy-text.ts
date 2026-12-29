import { toast } from "@/components/ui/toaster";

/** Copies `text` and says so with `message`, or that it couldn't. */
export async function copyText(text: string, message: string, description?: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(message, description ? { description } : undefined);
  } catch {
    toast.error("Could not copy it. The browser didn't allow it.");
  }
}
