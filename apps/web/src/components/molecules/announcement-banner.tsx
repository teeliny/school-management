"use client";

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { ArrowRight, Pause, Play } from "lucide-react";
import { formatChipDate, type PublicAnnouncement } from "@school/types";
import { cn } from "../../lib/cn";

// Scroll speed, so a long message takes longer rather than moving faster.
const PIXELS_PER_SECOND = 45;
const MIN_LOOP_SECONDS = 12;
// Copies of the message in each half of the track, so a short one still
// fills a wide screen without a gap.
const COPIES = 3;

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
const subscribeMotion = (onChange: () => void) => {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};
const getReducedMotion = () => window.matchMedia(REDUCED_MOTION).matches;
const getServerReducedMotion = () => false;

// Where the banner sits decides its side padding: on the public site it lines
// the chip up with the header's content column (max-w-6xl, px-5); in the app
// with the page content (AppShell's px-5 sm:px-8); in the form's preview box
// it just keeps clear of the edges.
const PADDING = {
  site: ["pl-[max(1.25rem,calc((100vw-72rem)/2+1.25rem))]", "pr-[max(0.5rem,calc((100vw-72rem)/2+0.5rem))]"],
  app: ["pl-5 sm:pl-8", "pr-2 sm:pr-5"],
  preview: ["pl-4", "pr-1"],
} as const;
export type AnnouncementBannerPlacement = keyof typeof PADDING;

// Colours: the strip gets its own ground so it never blends into the header
// below it (cream in light mode, the raised card navy in dark). The chip is
// navy with an orange eyebrow in light mode and crest orange with navy text
// in dark, where a navy chip vanished against the navy page.

/**
 * The announcement banner shown on every page ("date chip" design): a fixed navy
 * chip on the left ("RESUMES / 11 JAN") and the message scrolling beside it.
 * Several announcements take turns, one full pass each. It pauses on hover,
 * while its link has keyboard focus, and with its pause button (WCAG 2.2.2), and doesn't
 * move at all when the visitor's device asks for reduced motion.
 */
export function AnnouncementBanner({
  announcements,
  placement = "site",
}: {
  announcements: PublicAnnouncement[];
  placement?: AnnouncementBannerPlacement;
}) {
  const [padLeft, padRight] = PADDING[placement];
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [loopSeconds, setLoopSeconds] = useState<number | null>(null);
  const halfRef = useRef<HTMLSpanElement>(null);
  const reducedMotion = useSyncExternalStore(subscribeMotion, getReducedMotion, getServerReducedMotion);

  const current = announcements[index % announcements.length];

  // Time one loop by the measured width of half the track.
  useLayoutEffect(() => {
    const width = halfRef.current?.getBoundingClientRect().width ?? 0;
    setLoopSeconds(width > 0 ? Math.max(MIN_LOOP_SECONDS, width / PIXELS_PER_SECOND) : null);
  }, [current?.id, reducedMotion]);

  // A list that changed under us (a revalidation) restarts from the first.
  useEffect(() => setIndex(0), [announcements]);

  if (!current) return null;

  const next = () => {
    if (announcements.length > 1) setIndex((i) => (i + 1) % announcements.length);
  };

  const message = (copy: number) => (
    <span key={copy} className="inline-flex items-center gap-8 pr-8" aria-hidden={copy > 0 || undefined}>
      <span>{current.message}</span>
      <span aria-hidden="true" className="h-[5px] w-[5px] flex-none rotate-45 bg-foreground/70" />
    </span>
  );

  return (
    <section
      aria-label={placement === "preview" ? "Banner preview" : "School announcements"}
      className="announcement-banner flex min-h-14 items-stretch border-b border-border bg-[#F5EED4] text-foreground dark:bg-card"
    >
      <div
        className={cn(
          "flex flex-none flex-col justify-center bg-[#001B3A] py-2 pr-4 text-white dark:bg-[#F7A033] dark:text-[#001B3A] sm:pr-5",
          padLeft,
        )}
      >
        <span className="font-mono text-[9.5px] font-medium uppercase tracking-[0.14em] text-[#F7A033] dark:font-semibold dark:text-[#001B3A]">{current.label}</span>
        {current.eventDate && (
          <span className="font-mono text-[17px] font-semibold leading-tight">{formatChipDate(current.eventDate)}</span>
        )}
      </div>
      <div
        aria-hidden="true"
        className="h-0 w-0 flex-none self-center border-y-[10px] border-l-[10px] border-y-transparent border-l-[#001B3A] dark:border-l-[#F7A033]"
      />

      {reducedMotion ? (
        <div className="flex min-w-0 flex-1 flex-col justify-center gap-1 py-2 pl-4 pr-2 text-[14px]">
          {announcements.map((a) => (
            <p key={a.id}>{a.message}</p>
          ))}
        </div>
      ) : (
        <div className="flex min-w-0 flex-1 items-center overflow-hidden pl-4 text-[14px]" aria-live="off">
          <div
            key={current.id}
            className="announcement-track flex w-max whitespace-nowrap"
            data-paused={paused || loopSeconds === null || undefined}
            style={loopSeconds ? { animationDuration: `${loopSeconds}s` } : undefined}
            onAnimationIteration={next}
          >
            <span ref={halfRef} className="inline-flex">
              {Array.from({ length: COPIES }, (_, i) => message(i))}
            </span>
            <span className="inline-flex" aria-hidden="true">
              {Array.from({ length: COPIES }, (_, i) => message(i + 1))}
            </span>
          </div>
        </div>
      )}

      <div className={cn("flex flex-none items-center gap-1 pl-2", padRight)}>
        {current.linkUrl && current.linkLabel && <AnnouncementLink href={current.linkUrl} label={current.linkLabel} />}
        {!reducedMotion && (
          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            aria-label={paused ? "Play announcements" : "Pause announcements"}
            aria-pressed={paused}
            className="flex h-11 w-11 items-center justify-center rounded-full text-foreground hover:bg-foreground/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-muted"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-full border border-foreground/30">
              {paused ? <Play className="h-3 w-3" aria-hidden="true" /> : <Pause className="h-3 w-3" aria-hidden="true" />}
            </span>
          </button>
        )}
      </div>
    </section>
  );
}

function AnnouncementLink({ href, label }: { href: string; label: string }) {
  const className =
    "flex h-11 items-center gap-1 rounded-md px-2 text-[12.5px] font-semibold text-foreground underline underline-offset-[3px] hover:no-underline focus:outline-none focus-visible:ring-2 focus-visible:ring-muted";
  const content = (
    <>
      <span className="sr-only sm:not-sr-only">{label}</span>
      <ArrowRight className="h-4 w-4 sm:hidden" aria-hidden="true" />
    </>
  );
  return href.startsWith("/") ? (
    <Link href={href} className={className} aria-label={label}>
      {content}
    </Link>
  ) : (
    <a href={href} className={className} aria-label={label} rel="noopener noreferrer">
      {content}
    </a>
  );
}
