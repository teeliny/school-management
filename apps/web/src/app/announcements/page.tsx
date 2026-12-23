"use client";

import { useCurrentUser } from "../../lib/use-current-user";
import { AppShell } from "../../components/templates/app-shell";
import { PageLoadingSkeleton } from "../../components/templates/page-loading-skeleton";
import { Letterhead } from "../../components/molecules/letterhead";
import { Card } from "../../components/molecules/card";
import { AnnouncementManager } from "../../components/organisms/announcement-manager";

export default function AnnouncementsPage() {
  const { user, loading, logout } = useCurrentUser();

  if (loading) return <PageLoadingSkeleton />;
  if (!user) return null;

  // Matches the API's "manage Announcement" grant (ability.factory.ts).
  const canManage = user.roles.includes("SUPER_ADMIN") || user.roles.includes("ADMIN");

  return (
    <AppShell user={user} onLogout={logout}>
      <Letterhead eyebrow="Connect · Website" title="Announcements" />
      {canManage ? (
        <AnnouncementManager />
      ) : (
        <Card>
          <p className="text-sm text-muted">Only Admins can manage the website&apos;s announcements.</p>
        </Card>
      )}
    </AppShell>
  );
}
