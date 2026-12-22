"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Trash2 } from "lucide-react";
import { blogBodyImageIds, renderBlogBodyHtml, type BlogBody } from "@school/types";
import { apiFetch } from "../../lib/api";
import {
  BLOG_STAGE_LABEL,
  BLOG_STAGE_VARIANT,
  formatBlogDate,
  personName,
  type BlogMediaItem,
  type BlogPostDetail,
} from "../../lib/blog";
import { Badge } from "../atoms/badge";
import { Button } from "../atoms/button";
import { Input } from "../atoms/input";
import { Label } from "../atoms/label";
import { Textarea } from "../atoms/textarea";
import { Card, CardHeader } from "../molecules/card";
import { BlogStageTracker } from "../molecules/blog-stage-tracker";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../molecules/select";
import dynamic from "next/dynamic";
import { BlogPostActions } from "./blog-post-actions";
import { BlogPostComments, BlogPostTimeline } from "./blog-post-activity";

const NO_COVER = "none";

// Tiptap is most of this page's weight and only writers/editors need it, so
// read-only viewers (the Principal tier, Admins at their stage) never load it.
const BlogRichTextEditor = dynamic(() => import("./blog-rich-text-editor").then((m) => m.BlogRichTextEditor), {
  ssr: false,
  loading: () => <div className="min-h-[360px] rounded-lg border border-border bg-card-inset" />,
});

interface Draft {
  title: string;
  excerpt: string;
  body: BlogBody;
  coverMediaId: string | null;
}

const draftOf = (p: BlogPostDetail): Draft => ({
  title: p.title,
  excerpt: p.excerpt ?? "",
  body: p.body,
  coverMediaId: p.cover?.mediaId ?? null,
});

/**
 * One blog post in-app (BUILD_PLAN Phase 9 step 8): where it is in the
 * approval chain, its content (editable while the API says this viewer may
 * edit it, read-only otherwise), the stage buttons this viewer may press,
 * the timeline and the review comments. Every rule comes from the API's
 * `viewer` block; nothing here decides permissions on its own.
 */
export function BlogPostWorkspace({ postId }: { postId: string }) {
  const [post, setPost] = useState<BlogPostDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  // Bumped whenever the server's copy replaces the local one, so the editor
  // remounts with it rather than keeping stale content.
  const [editorKey, setEditorKey] = useState(0);

  const adopt = useCallback((p: BlogPostDetail) => {
    setPost(p);
    setDraft(draftOf(p));
    setDirty(false);
    setEditorKey((k) => k + 1);
  }, []);

  useEffect(() => {
    apiFetch<BlogPostDetail>(`/blog/posts/${postId}`)
      .then(adopt)
      .catch((e: Error) => setLoadError(e.message));
  }, [postId, adopt]);

  // Warn before leaving with unsaved edits.
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  const edit = (patch: Partial<Draft>) => {
    setDraft((d) => (d ? { ...d, ...patch } : d));
    setDirty(true);
    setSavedAt(null);
  };

  async function save(): Promise<boolean> {
    if (!post || !draft || !dirty) return true;
    if (!draft.title.trim()) {
      setSaveError("The post needs a title.");
      return false;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const updated = await apiFetch<BlogPostDetail>(`/blog/posts/${post.id}`, {
        method: "PATCH",
        body: {
          title: draft.title.trim(),
          excerpt: draft.excerpt.trim() || null,
          body: draft.body,
          coverMediaId: draft.coverMediaId,
        },
      });
      // Keep the editor as it is (the user may still be typing); only the
      // server-side fields (media URLs, viewer, events) are refreshed.
      setPost(updated);
      setDirty(false);
      setSavedAt(new Date());
      return true;
    } catch (e) {
      setSaveError((e as Error).message);
      return false;
    } finally {
      setSaving(false);
    }
  }

  const mediaUrl = useMemo(() => {
    const byId = new Map((post?.media ?? []).map((m) => [m.id, m.url]));
    return (id: string) => byId.get(id) ?? null;
  }, [post?.media]);

  if (loadError) {
    return (
      <Card>
        <p className="text-[13px] text-danger">{loadError}</p>
      </Card>
    );
  }
  if (!post || !draft) return <Card><p className="text-[13px] text-muted">Loading…</p></Card>;

  const editable = post.viewer.canEditContent;
  const live = post.stage === "PUBLISHED";

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="space-y-4">
        <Card>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <Badge variant={BLOG_STAGE_VARIANT[post.stage]}>{BLOG_STAGE_LABEL[post.stage]}</Badge>
            <span className="font-mono text-[11px] text-muted">Since {formatBlogDate(post.stageChangedAt)}</span>
          </div>
          <BlogStageTracker stage={post.stage} publishAt={post.publishAt} direct={!post.commission} />
          <div className="mt-4 border-t border-border pt-4">
            <BlogPostActions post={post} beforeAction={save} onDone={adopt} />
            {!editable && post.viewer.editBlockedReason && post.viewer.allowedActions.length === 0 && (
              <p className="text-[12.5px] text-muted">{post.viewer.editBlockedReason}.</p>
            )}
          </div>
        </Card>

        {editable ? (
          <Card>
            <CardHeader
              title={live ? "Edit the live post" : "Write"}
              sub={live ? "Saving changes updates the public site at once, and is recorded as a revision" : undefined}
              action={
                <div className="flex items-center gap-2">
                  {saving ? (
                    <span className="text-[11.5px] text-muted">Saving…</span>
                  ) : dirty ? (
                    <span className="text-[11.5px] text-warning">Unsaved changes</span>
                  ) : savedAt ? (
                    <span className="text-[11.5px] text-muted">Saved</span>
                  ) : null}
                  <Button type="button" size="sm" onClick={() => void save()} disabled={saving || !dirty}>
                    Save
                  </Button>
                </div>
              }
            />
            <div className="space-y-3">
              <div>
                <Label htmlFor="blog-title">Title</Label>
                <Input id="blog-title" maxLength={200} value={draft.title} onChange={(e) => edit({ title: e.target.value })} />
              </div>
              <div>
                <Label htmlFor="blog-excerpt">Summary (shown in the post list and when shared)</Label>
                <Textarea id="blog-excerpt" rows={2} maxLength={500} value={draft.excerpt} onChange={(e) => edit({ excerpt: e.target.value })} />
              </div>
              <div>
                <Label htmlFor="blog-cover">Cover image</Label>
                <Select
                  value={draft.coverMediaId ?? NO_COVER}
                  onValueChange={(v) => edit({ coverMediaId: v === NO_COVER ? null : v })}
                >
                  <SelectTrigger id="blog-cover">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_COVER}>No cover image</SelectItem>
                    {post.media.map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        {m.fileName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {post.media.length === 0 && (
                  <p className="mt-1 text-[11.5px] text-muted">Upload an image with the toolbar&apos;s image button to use it as the cover.</p>
                )}
              </div>
              <div>
                <Label>Post</Label>
                <BlogRichTextEditor
                  key={editorKey}
                  postId={post.id}
                  initialBody={draft.body}
                  media={post.media}
                  onChange={(body) => edit({ body })}
                  onMediaUploaded={(item: BlogMediaItem) => setPost((p) => (p ? { ...p, media: [...p.media, item] } : p))}
                />
              </div>
              {saveError && <p className="text-[12.5px] text-danger">{saveError}</p>}
            </div>
          </Card>
        ) : (
          <Card>
            <BlogPostReadOnly post={post} imageSrc={mediaUrl} />
          </Card>
        )}

        {editable && post.media.length > 0 && (
          <BlogPostMedia
            post={post}
            body={draft.body}
            coverMediaId={draft.coverMediaId}
            onRemoved={(id) => setPost((p) => (p ? { ...p, media: p.media.filter((m) => m.id !== id) } : p))}
          />
        )}
      </div>

      <div className="space-y-4">
        <BlogPostDetails post={post} onSlugSaved={adopt} />
        <BlogPostTimeline events={post.events} />
        <BlogPostComments postId={post.id} />
      </div>
    </div>
  );
}

function BlogPostReadOnly({ post, imageSrc }: { post: BlogPostDetail; imageSrc: (id: string) => string | null }) {
  // renderBlogBodyHtml escapes every text and attribute value and emits only
  // the allowlisted tags (packages/types/src/blog-content.ts), so this HTML
  // is safe to inject: the same renderer the public site uses.
  const html = useMemo(() => renderBlogBodyHtml(post.body, { imageSrc }), [post.body, imageSrc]);
  return (
    <article>
      <h2 className="font-display text-2xl font-semibold leading-tight">{post.title}</h2>
      {post.excerpt && <p className="mt-2 text-[14px] text-muted">{post.excerpt}</p>}
      {post.cover && (
        <img src={post.cover.url} alt="" className="mt-4 max-h-[360px] w-full rounded-lg object-cover" />
      )}
      {post.body.content.length === 0 ? (
        <p className="mt-4 text-[13px] text-muted">Nothing written yet.</p>
      ) : (
        <div className="blog-prose mt-4" dangerouslySetInnerHTML={{ __html: html }} />
      )}
    </article>
  );
}

function BlogPostDetails({ post, onSlugSaved }: { post: BlogPostDetail; onSlugSaved: (p: BlogPostDetail) => void }) {
  const c = post.commission;
  const [slug, setSlug] = useState(post.slug ?? "");
  const [slugError, setSlugError] = useState<string | null>(null);
  const [savingSlug, setSavingSlug] = useState(false);
  useEffect(() => setSlug(post.slug ?? ""), [post.slug]);

  async function saveSlug() {
    setSavingSlug(true);
    setSlugError(null);
    try {
      onSlugSaved(await apiFetch<BlogPostDetail>(`/blog/posts/${post.id}`, { method: "PATCH", body: { slug: slug.trim() } }));
    } catch (e) {
      setSlugError((e as Error).message);
    } finally {
      setSavingSlug(false);
    }
  }

  return (
    <Card>
      <CardHeader title="Details" />
      <dl className="space-y-2.5 text-[12.5px]">
        {c ? (
          <>
            <Row label="Commission">{c.topic}</Row>
            {c.brief && <Row label="Brief"><span className="whitespace-pre-wrap">{c.brief}</span></Row>}
            <Row label="Lead editor">{personName(c.leadEditor)}</Row>
            <Row label="Writers">{c.writers.map(personName).join(", ")}</Row>
            <Row label="Writing closes">
              {formatBlogDate(c.writingClosesAt)}
              {c.status !== "OPEN" && ` · commission ${c.status.toLowerCase()}`}
            </Row>
          </>
        ) : (
          <Row label="Origin">Written directly by the Super-Admin</Row>
        )}
        {post.bylineSnapshot && (
          <Row label="Byline">{post.bylineSnapshot.authors.map((a) => a.name).join(", ") || "—"}</Row>
        )}
        {post.hasImages && (
          <Row label="Photo consent">
            {post.photoConsentConfirmedAt ? `Confirmed ${formatBlogDate(post.photoConsentConfirmedAt)}` : "Not yet confirmed"}
          </Row>
        )}
        {post.publishAt && post.stage === "SCHEDULED" && <Row label="Goes live">{formatBlogDate(post.publishAt)}</Row>}
        {post.publishedAt && <Row label="Published">{formatBlogDate(post.publishedAt)}</Row>}
        {!post.viewer.canEditSlug && post.slug && (
          <Row label="Address">
            <span className="font-mono">/blog/{post.slug}</span>
          </Row>
        )}
      </dl>
      {post.viewer.canEditSlug && (
        <div className="mt-4 border-t border-border pt-3">
          <Label htmlFor="blog-slug">Web address</Label>
          <div className="flex items-center gap-2">
            <span className="font-mono text-[12px] text-muted">/blog/</span>
            <Input
              id="blog-slug"
              value={slug}
              maxLength={80}
              onChange={(e) => setSlug(e.target.value.toLowerCase())}
              placeholder={post.slug ? undefined : "set at editor sign-off"}
              className="font-mono text-[12.5px]"
            />
            <Button type="button" size="sm" variant="outline" onClick={saveSlug} disabled={savingSlug || !slug.trim() || slug === post.slug}>
              Save
            </Button>
          </div>
          <p className="mt-1 text-[11px] text-muted">Fixed once the post is first published.</p>
          {slugError && <p className="mt-1 text-[12px] text-danger">{slugError}</p>}
        </div>
      )}
    </Card>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[10.5px] uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}

function BlogPostMedia({
  post,
  body,
  coverMediaId,
  onRemoved,
}: {
  post: BlogPostDetail;
  body: BlogBody;
  coverMediaId: string | null;
  onRemoved: (id: string) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const used = useMemo(() => new Set(blogBodyImageIds(body)), [body]);

  async function remove(m: BlogMediaItem) {
    setError(null);
    try {
      await apiFetch(`/blog/posts/${post.id}/media/${m.id}`, { method: "DELETE" });
      onRemoved(m.id);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <Card>
      <CardHeader title="Images" sub="Uploaded to this post. Remove an image from the post (and as cover) before deleting it." />
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {post.media.map((m) => {
          const inUse = used.has(m.id) || coverMediaId === m.id;
          return (
            <li key={m.id} className="overflow-hidden rounded-lg border border-border">
              <img src={m.url} alt={m.fileName} className="h-28 w-full object-cover" />
              <div className="flex items-center justify-between gap-1 px-2 py-1.5">
                <span className="truncate text-[11px]" title={m.fileName}>
                  {m.fileName}
                  {inUse && <span className="text-muted"> · in use</span>}
                </span>
                <button
                  type="button"
                  aria-label={`Delete ${m.fileName}`}
                  disabled={inUse}
                  onClick={() => remove(m)}
                  className="text-muted hover:text-danger disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {error && <p className="mt-2 text-[12px] text-danger">{error}</p>}
    </Card>
  );
}
