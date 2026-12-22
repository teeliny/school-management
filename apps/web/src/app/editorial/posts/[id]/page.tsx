"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { useCurrentUser } from "../../../../lib/use-current-user";
import { AppShell } from "../../../../components/templates/app-shell";
import { PageLoadingSkeleton } from "../../../../components/templates/page-loading-skeleton";
import { Letterhead } from "../../../../components/molecules/letterhead";
import { BlogPostWorkspace } from "../../../../components/organisms/blog-post-workspace";

export default function EditorialPostPage() {
  const { id } = useParams<{ id: string }>();
  const { user, loading, logout } = useCurrentUser();

  if (loading) return <PageLoadingSkeleton />;
  if (!user) return null;

  return (
    <AppShell user={user} onLogout={logout}>
      <Link href="/editorial" className="mb-2 inline-flex items-center gap-1 text-[12px] text-muted hover:text-foreground">
        <ArrowLeft className="h-3.5 w-3.5" />
        All blog posts
      </Link>
      <Letterhead eyebrow="Overview · Blog" title="Blog post" />
      <BlogPostWorkspace postId={id} />
    </AppShell>
  );
}
