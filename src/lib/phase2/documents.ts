/**
 * Phase 2 — document bytes.
 *
 * Phase 1 stores WhatsApp media id, mime type, filename, and sha256 on Message.
 * TODO: Download the binary with
 * GET https://graph.facebook.com/{version}/{media-id}
 * then PUT it to S3 or Cloudflare R2. Persist bucket, key, and size.
 * Never store access keys in the database.
 */

export type StoredDocument = {
  messageId: string;
  bucket: string;
  key: string;
  bytes: number;
};

export function archiveWhatsappMedia(messageId: string): Promise<StoredDocument> {
  void messageId;
  return Promise.reject(
    new Error(
      "Document storage is not in Phase 1. Media metadata is saved; bytes are not. See src/lib/phase2/documents.ts.",
    ),
  );
}
