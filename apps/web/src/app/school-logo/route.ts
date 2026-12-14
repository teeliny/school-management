import { NextResponse } from "next/server";

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";
const DAY_SECONDS = 24 * 60 * 60;

/**
 * Public school logo, used by outbound emails (emailLogoUrl in @school/types),
 * which need an address that never expires. Cached here and at the CDN so an
 * email opened while the API is asleep still shows it.
 */
export async function GET(req: Request) {
  // The version is passed on so a newly uploaded logo gets its own cache entry.
  const version = new URL(req.url).searchParams.get("v")?.replace(/\D/g, "") ?? "";
  const res = await fetch(`${API_BASE_URL}/api/v1/school-profile/logo?v=${version}`, { next: { revalidate: DAY_SECONDS } }).catch(() => null);
  if (!res?.ok) return new NextResponse(null, { status: res?.status === 404 ? 404 : 503, headers: { "Cache-Control": "no-store" } });
  return new NextResponse(await res.arrayBuffer(), {
    headers: {
      "Content-Type": res.headers.get("Content-Type") ?? "image/png",
      "Cache-Control": `public, max-age=${DAY_SECONDS}, s-maxage=${DAY_SECONDS}, stale-while-revalidate=${30 * DAY_SECONDS}`,
    },
  });
}
