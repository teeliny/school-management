"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Newspaper, PenLine } from "lucide-react";
import { useCurrentUser } from "../../lib/use-current-user";
import { apiFetch } from "../../lib/api";
import { invalidateBlogViewer, useBlogViewer, type BlogPostDetail, type BlogPostListItem } from "../../lib/blog";
import { AppShell } from "../../components/templates/app-shell";
import { PageLoadingSkeleton } from "../../components/templates/page-loading-skeleton";
import { Letterhead } from "../../components/molecules/letterhead";
import { Card } from "../../components/molecules/card";
import { EmptyState } from "../../components/molecules/empty-state";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../components/molecules/tabs";
import { Button } from "../../components/atoms/button";
import { BlogPostList } from "../../components/organisms/blog-post-list";
import { BlogCommissions } from "../../components/organisms/blog-commissions";
import { BlogEditorialTeam } from "../../components/organisms/blog-editorial-team";

/**
 * The in-app side of the public blog (PRD §6.10, BUILD_PLAN Phase 9 step 8).
 * Under /editorial rather than /blog, which belongs to the public site.
 * Which tabs show comes from `/blog/me`, read fresh from the database, not
 * from the JWT: blog roles (editor, writer) aren't roles at all.
 */
export default function EditorialPage() {
  const { user, loading, logout } = useCurrentUser();
  const { viewer, loaded } = useBlogViewer(Boolean(user));
  const router = useRouter();
  const [posts, setPosts] = useState<BlogPostListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (!viewer?.isParticipant) return;
    apiFetch<BlogPostListItem[]>("/blog/posts")
      .then(setPosts)
      .catch((e: Error) => setError(e.message));
  }, [viewer?.isParticipant]);

  if (loading || (user && !loaded)) return <PageLoadingSkeleton />;
  if (!user) return null;

  async function writeDirectly() {
    setCreating(true);
    setError(null);
    try {
      const post = await apiFetch<BlogPostDetail>("/blog/posts", { method: "POST", body: { title: "Untitled post" } });
      invalidateBlogViewer();
      router.push(`/editorial/posts/${post.id}`);
    } catch (e) {
      setError((e as Error).message);
      setCreating(false);
    }
  }

  if (!viewer?.isParticipant) {
    return (
      <AppShell user={user} onLogout={logout}>
        <Letterhead eyebrow="Overview · Blog" title="Blog" />
        <Card>
          <EmptyState
            icon={Newspaper}
            title="You're not working on any blog posts"
            description="Editors invite staff and students to write for the school blog. You'll see your posts here once you're asked."
          />
        </Card>
      </AppShell>
    );
  }

  const waiting = posts?.filter((p) => p.viewer.waitingOnYou) ?? [];
  const seesTeam = viewer.isSuperAdmin || viewer.isAdmin || viewer.isPrincipalTier || viewer.isEditor;
  const seesCommissions = seesTeam || viewer.isWriter;

  return (
    <AppShell user={user} onLogout={logout}>
      <Letterhead eyebrow="Overview · Blog" title="Blog" />
      <Tabs defaultValue="waiting">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <TabsList>
            <TabsTrigger value="waiting">Waiting for you{waiting.length > 0 && ` (${waiting.length})`}</TabsTrigger>
            <TabsTrigger value="posts">All posts</TabsTrigger>
            {seesCommissions && <TabsTrigger value="commissions">Commissions</TabsTrigger>}
            {seesTeam && <TabsTrigger value="team">Editorial team</TabsTrigger>}
          </TabsList>
          {viewer.isSuperAdmin && (
            <Button type="button" size="sm" variant="outline" onClick={writeDirectly} disabled={creating} className="mb-2">
              <PenLine className="h-3.5 w-3.5" />
              {creating ? "Creating…" : "Write a post directly"}
            </Button>
          )}
        </div>
        {error && <p className="mt-3 text-[12.5px] text-danger">{error}</p>}

        <TabsContent value="waiting">
          <Card>
            {posts === null ? (
              <p className="text-[12.5px] text-muted">Loading…</p>
            ) : (
              <BlogPostList posts={waiting} emptyTitle="Nothing is waiting for you" emptyDescription="Posts that need your writing, sign-off or approval appear here." />
            )}
          </Card>
        </TabsContent>
        <TabsContent value="posts">
          <Card>
            {posts === null ? (
              <p className="text-[12.5px] text-muted">Loading…</p>
            ) : (
              <BlogPostList posts={posts} emptyTitle="No posts yet" />
            )}
          </Card>
        </TabsContent>
        {seesCommissions && (
          <TabsContent value="commissions">
            <BlogCommissions canRun={viewer.isEditor || viewer.isSuperAdmin} canChangeLead={viewer.canManageEditorialTeam} />
          </TabsContent>
        )}
        {seesTeam && (
          <TabsContent value="team">
            <BlogEditorialTeam canManage={viewer.canManageEditorialTeam} />
          </TabsContent>
        )}
      </Tabs>
    </AppShell>
  );
}
