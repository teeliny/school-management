// Duplicated from apps/worker/src/storage/storage-adapter.ts — same
// "duplicate per app, don't cross-import" precedent as PrismaService/
// parseCorsOrigins(). This is apps/api's first use of StorageAdapter
// (Phase 5 Slice 2c — Bursar-uploaded proof-of-payment files).
export const STORAGE_ADAPTER = Symbol("STORAGE_ADAPTER");

export interface StorageAdapter {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  // downloadName, when given, makes the browser save the file under that
  // name (Content-Disposition: attachment) instead of the key's last segment.
  getSignedUrl(key: string, expiresInSeconds: number, downloadName?: string): Promise<string>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}
