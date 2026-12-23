import type { ReactNode } from "react";
import { ThemeToggle } from "../molecules/theme-toggle";
import { SiteAnnouncementBanner } from "../organisms/site-announcement-banner";

export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col">
      <SiteAnnouncementBanner placement="app" />
      <main className="relative flex flex-1 items-center justify-center p-5">
        <div className="absolute right-4 top-4">
          <ThemeToggle />
        </div>
        {children}
      </main>
    </div>
  );
}
