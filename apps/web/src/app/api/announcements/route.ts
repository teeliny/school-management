import { NextResponse } from "next/server";
import { currentAnnouncements } from "@school/types";
import { fetchPublicAnnouncements } from "../../../lib/public-announcements";

/**
 * Today's announcements, for the pages rendered in the browser (sign-in
 * pages and the app), which can't use the public layout's server fetch.
 * Same tagged, cached fetch, so the API's revalidation call refreshes this
 * too, and the API isn't hit on every page view. Filtered per request, so
 * each announcement still starts and stops on its own days.
 */
export async function GET() {
  const announcements = currentAnnouncements(await fetchPublicAnnouncements());
  return NextResponse.json(announcements, { headers: { "Cache-Control": "no-store" } });
}
