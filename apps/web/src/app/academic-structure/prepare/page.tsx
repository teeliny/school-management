"use client";

import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCurrentUser } from "../../../lib/use-current-user";
import { AppShell } from "../../../components/templates/app-shell";
import { PageLoadingSkeleton } from "../../../components/templates/page-loading-skeleton";
import { Letterhead } from "../../../components/molecules/letterhead";
import { Card } from "../../../components/molecules/card";
import { Button } from "../../../components/atoms/button";
import { TermPreparationChecklist } from "../../../components/organisms/term-preparation-checklist";

export default function PrepareTermPage() {
  return (
    <Suspense fallback={null}>
      <PrepareTermPageInner />
    </Suspense>
  );
}

function PrepareTermPageInner() {
  const { user, loading, logout } = useCurrentUser();
  const termId = useSearchParams().get("termId");

  if (loading) return <PageLoadingSkeleton />;
  if (!user) return null;

  // Same audience as the Academic structure page (CASL `manage AcademicStructure`).
  const canManage =
    user.roles.includes("SUPER_ADMIN") ||
    user.roles.includes("ADMIN") ||
    ["PRINCIPAL", "HEADTEACHER", "VICE_PRINCIPAL"].some((t) => user.assignmentTypes.includes(t));

  return (
    <AppShell user={user} onLogout={logout}>
      <Letterhead eyebrow="Academics · Structure" title="Prepare term" />
      <div className="mb-4">
        <Button asChild size="sm" variant="outline">
          <Link href="/academic-structure?tab=terms">← Back to terms</Link>
        </Button>
      </div>
      {!canManage ? (
        <Card>
          <p className="text-sm text-muted">You don&apos;t have permission to prepare terms.</p>
        </Card>
      ) : !termId ? (
        <Card>
          <p className="text-sm text-muted">Choose a term to prepare from the Terms tab.</p>
        </Card>
      ) : (
        <TermPreparationChecklist termId={termId} />
      )}
    </AppShell>
  );
}
