"use client";

import { useEffect, useState } from "react";
import type { PublicAnnouncement } from "@school/types";
import { AnnouncementBanner, type AnnouncementBannerPlacement } from "../molecules/announcement-banner";

// One fetch per minute per tab, shared by every page: AppShell remounts on
// each navigation, and starting from the last list keeps the banner from
// disappearing and popping back in (and the page from jumping) each time.
const TTL_MS = 60_000;
let cache: { at: number; list: PublicAnnouncement[] } | null = null;
let inFlight: Promise<PublicAnnouncement[]> | null = null;

function loadAnnouncements(): Promise<PublicAnnouncement[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return Promise.resolve(cache.list);
  inFlight ??= fetch("/api/announcements", { cache: "no-store" })
    .then((res) => (res.ok ? res.json() : []))
    .then((data: unknown) => (Array.isArray(data) ? (data as PublicAnnouncement[]) : []))
    .catch(() => cache?.list ?? [])
    .then((list) => {
      cache = { at: Date.now(), list };
      return list;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/**
 * The announcement banner for pages rendered in the browser: the sign-in
 * pages (AuthLayout) and every page in the app (AppShell). The public site
 * renders it on the server instead (PublicLayout).
 */
export function SiteAnnouncementBanner({ placement }: { placement: AnnouncementBannerPlacement }) {
  const [list, setList] = useState<PublicAnnouncement[]>(() => cache?.list ?? []);

  useEffect(() => {
    let live = true;
    void loadAnnouncements().then((next) => {
      if (live) setList((prev) => (sameList(prev, next) ? prev : next));
    });
    return () => {
      live = false;
    };
  }, []);

  return list.length > 0 ? <AnnouncementBanner announcements={list} placement={placement} /> : null;
}

/** Keeps the same array when nothing changed, so the ticker doesn't restart. */
function sameList(a: PublicAnnouncement[], b: PublicAnnouncement[]) {
  return a.length === b.length && a.every((x, i) => JSON.stringify(x) === JSON.stringify(b[i]));
}
