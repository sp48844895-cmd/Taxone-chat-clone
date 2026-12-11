import "server-only";

import { MAX_MEDIA_BYTES } from "@/lib/desk/doc-extract";
import { graphApiVersion } from "@/lib/whatsapp/send";
import { loadWhatsappRuntime } from "@/server/wa-runtime";

export type DownloadedMedia = { bytes: Buffer; mime: string };

/** Files that mock-mode tests "upload", keyed by media id. Lives only in this process. */
const globalStore = globalThis as unknown as { __mockMedia?: Map<string, DownloadedMedia> };
const mockMedia = (globalStore.__mockMedia ??= new Map<string, DownloadedMedia>());

export function putMockMedia(id: string, media: DownloadedMedia): void {
  mockMedia.set(id, media);
  if (mockMedia.size > 50) mockMedia.delete(mockMedia.keys().next().value as string);
}

/**
 * Downloads a media file a customer sent: the Cloud API first returns a short-lived URL for the
 * media id, and that URL is fetched with the same access token. Returns null when it cannot be had.
 */
export async function downloadMedia(mediaId: string): Promise<DownloadedMedia | null> {
  const runtime = await loadWhatsappRuntime();
  if (runtime.mode === "mock") return mockMedia.get(mediaId) ?? null;
  const token = runtime.accessToken;
  if (!token) return null;
  try {
    const meta = await fetch("https://graph.facebook.com/" + graphApiVersion() + "/" + encodeURIComponent(mediaId), {
      headers: { Authorization: "Bearer " + token },
      signal: AbortSignal.timeout(20000),
    });
    if (!meta.ok) return null;
    const info = (await meta.json()) as { url?: string; mime_type?: string; file_size?: number };
    if (!info.url || (info.file_size && info.file_size > MAX_MEDIA_BYTES)) return null;
    const file = await fetch(info.url, { headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(30000) });
    if (!file.ok) return null;
    const bytes = Buffer.from(await file.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_MEDIA_BYTES) return null;
    return { bytes, mime: info.mime_type ?? file.headers.get("content-type") ?? "application/octet-stream" };
  } catch {
    return null;
  }
}
