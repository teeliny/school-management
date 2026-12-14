import { CallHandler, ExecutionContext, Inject, Injectable, NestInterceptor } from "@nestjs/common";
import { storedImageKey } from "@school/types";
import { Observable } from "rxjs";
import { mergeMap } from "rxjs/operators";
import { STORAGE_ADAPTER, type StorageAdapter } from "../storage/storage-adapter";

const SIGNED_URL_TTL_MS = 24 * 60 * 60 * 1000;
// Reuse a signed URL for half its life, so the browser can cache the image
// across page loads and every URL handed out still has 12+ hours left.
const REUSE_MS = SIGNED_URL_TTL_MS / 2;
const IMAGE_FIELDS = ["avatarUrl", "logoUrl"];

/**
 * Replaces stored logo/photo object keys (see @school/types' storedImageKey)
 * with freshly signed URLs, anywhere in the response. Put it on every
 * controller whose avatarUrl/logoUrl the web app displays.
 */
@Injectable()
export class StoredImageUrlInterceptor implements NestInterceptor {
  private readonly signed = new Map<string, { url: string; reuseUntil: number }>();

  constructor(@Inject(STORAGE_ADAPTER) private readonly storage: StorageAdapter) {}

  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      mergeMap(async (response: unknown) => {
        await this.signImages(response);
        return response;
      }),
    );
  }

  private async signImages(value: unknown): Promise<void> {
    if (Array.isArray(value)) {
      await Promise.all(value.map((item) => this.signImages(item)));
      return;
    }
    // Plain objects only: not Date, Decimal, StreamableFile, Buffer…
    if (value === null || typeof value !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return;
    const record = value as Record<string, unknown>;
    await Promise.all(
      Object.entries(record).map(async ([field, child]) => {
        if (IMAGE_FIELDS.includes(field) && typeof child === "string") {
          const key = storedImageKey(child);
          if (key) record[field] = await this.sign(key);
        } else {
          await this.signImages(child);
        }
      }),
    );
  }

  private async sign(key: string): Promise<string> {
    const existing = this.signed.get(key);
    if (existing && existing.reuseUntil > Date.now()) return existing.url;
    const url = await this.storage.getSignedUrl(key, SIGNED_URL_TTL_MS / 1000);
    this.signed.set(key, { url, reuseUntil: Date.now() + REUSE_MS });
    return url;
  }
}
