/**
 * SchoolProfile.logoUrl and User.avatarUrl hold a storage object key
 * ("school-logo/…", "student-photos/…"), signed or read from storage on every
 * use. Despite the column names they are not URLs: they used to hold a 7-day
 * signed URL, which went stale and silently dropped the logo and photos from
 * report cards. Rows written back then still work, because the key is
 * recoverable from the (expired) URL's path.
 */
const KEY_PATTERN = /^(?:https?:\/\/.+?\/)?((?:school-logo|student-photos)\/.+)$/i;

/** The object key behind a stored logo/photo value, or null when it's empty or an ordinary external URL. */
export function storedImageKey(value: string | null | undefined): string | null {
  if (!value) return null;
  if (!/^https?:\/\//i.test(value)) return KEY_PATTERN.exec(value)?.[1] ?? null;
  if (!value.includes("X-Amz-Signature=")) return null;
  try {
    return KEY_PATTERN.exec(decodeURIComponent(value.split("?")[0]!))?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * Logo address for outbound email. An inbox can open a message months later,
 * so this can't be a signed URL (7 days at most): it's the web app's public
 * /school-logo route. `v` changes with each upload so mail clients and the
 * CDN don't keep showing a replaced logo.
 */
export function emailLogoUrl(storedLogo: string | null | undefined, webBaseUrl: string | undefined): string | null {
  const key = storedImageKey(storedLogo);
  if (!key) return storedLogo && /^https?:\/\//i.test(storedLogo) ? storedLogo : null;
  if (!webBaseUrl) return null;
  const version = /^school-logo\/(\d+)/.exec(key)?.[1] ?? "1";
  return `${webBaseUrl.replace(/\/+$/, "")}/school-logo?v=${version}`;
}
