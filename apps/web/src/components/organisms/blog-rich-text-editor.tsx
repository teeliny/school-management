"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import {
  Bold,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Quote,
  Redo2,
  Undo2,
  Unlink,
} from "lucide-react";
import { isSafeBlogHref, type BlogBody } from "@school/types";
import { apiFetch } from "../../lib/api";
import { cn } from "../../lib/cn";
import { blogEditorExtensions } from "../../lib/blog-editor-extensions";
import type { BlogMediaItem } from "../../lib/blog";
import { Input } from "../atoms/input";
import { Button } from "../atoms/button";
import { Label } from "../atoms/label";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../molecules/dialog";

const IMAGE_TYPES = "image/jpeg,image/png,image/webp";
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * The blog post body editor (Tiptap, configured in blog-editor-extensions.ts
 * to emit only the FR10.13 allowlist). Images are uploaded to the post
 * first (`POST /blog/posts/:id/media`) and inserted by their media id.
 */
export function BlogRichTextEditor({
  postId,
  initialBody,
  media,
  onChange,
  onMediaUploaded,
}: {
  postId: string;
  initialBody: BlogBody;
  media: BlogMediaItem[];
  onChange: (body: BlogBody) => void;
  onMediaUploaded: (item: BlogMediaItem) => void;
}) {
  // renderHTML reads the latest signed URLs through this ref, so uploads made
  // after the editor mounted still show.
  const mediaRef = useRef(media);
  mediaRef.current = media;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const extensions = useMemo(
    () => blogEditorExtensions({ resolveSrc: (id) => mediaRef.current.find((m) => m.id === id)?.url ?? null }),
    [],
  );
  const editor = useEditor({
    extensions,
    content: initialBody,
    // Next renders this page on the server first; Tiptap must wait for the client.
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class: "blog-prose min-h-[320px] px-4 py-3 focus:outline-none",
        "aria-label": "Post body",
      },
    },
    onUpdate: ({ editor: e }) => onChangeRef.current(e.getJSON() as BlogBody),
  });

  return (
    <div className="rounded-lg border border-border bg-card-inset">
      {editor && (
        <Toolbar
          editor={editor}
          postId={postId}
          onMediaUploaded={(item) => {
            // Known to renderHTML before the image node is inserted, not after
            // the parent re-renders, or the image first renders without a src.
            mediaRef.current = [...mediaRef.current, item];
            onMediaUploaded(item);
          }}
        />
      )}
      <EditorContent editor={editor} />
    </div>
  );
}

function Toolbar({
  editor,
  postId,
  onMediaUploaded,
}: {
  editor: Editor;
  postId: string;
  onMediaUploaded: (item: BlogMediaItem) => void;
}) {
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      h2: e.isActive("heading", { level: 2 }),
      h3: e.isActive("heading", { level: 3 }),
      bullet: e.isActive("bulletList"),
      ordered: e.isActive("orderedList"),
      quote: e.isActive("blockquote"),
      link: e.isActive("link"),
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });
  const [linkOpen, setLinkOpen] = useState(false);
  const [href, setHref] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ file: File; preview: string } | null>(null);
  const [alt, setAlt] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  // The chosen file waits in a dialog for its description before uploading.
  useEffect(() => {
    if (!pending) return;
    return () => URL.revokeObjectURL(pending.preview);
  }, [pending]);

  function choose(file: File) {
    setUploadError(null);
    if (fileRef.current) fileRef.current.value = "";
    if (!IMAGE_TYPES.split(",").includes(file.type)) return setUploadError("Images must be JPEG, PNG or WebP.");
    if (file.size > MAX_IMAGE_BYTES) return setUploadError("Images must be 5 MB or smaller.");
    setAlt("");
    setPending({ file, preview: URL.createObjectURL(file) });
  }

  useEffect(() => {
    if (linkOpen) setHref((editor.getAttributes("link").href as string | undefined) ?? "");
  }, [linkOpen, editor]);

  function applyLink() {
    const value = href.trim();
    if (!value) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      setLinkOpen(false);
      return;
    }
    const normalized = /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith("/") ? value : `https://${value}`;
    if (!isSafeBlogHref(normalized)) {
      setLinkError("Use a web address (https://…), an email (mailto:…) or a page on this site (/admissions).");
      return;
    }
    editor.chain().focus().extendMarkRange("link").setLink({ href: normalized }).run();
    setLinkError(null);
    setLinkOpen(false);
  }

  async function upload() {
    if (!pending) return;
    setUploading(true);
    setUploadError(null);
    try {
      const form = new FormData();
      form.append("file", pending.file);
      const item = await apiFetch<BlogMediaItem>(`/blog/posts/${postId}/media`, { method: "POST", body: form });
      onMediaUploaded(item);
      // Inserted after the selection, never over it: a selected word (say,
      // one just linked) would otherwise be replaced by the image.
      editor
        .chain()
        .focus()
        .setTextSelection(editor.state.selection.to)
        .insertBlogImage({ mediaId: item.id, alt: alt.trim().slice(0, 300) || null })
        .run();
      setPending(null);
    } catch (e) {
      setUploadError((e as Error).message);
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="border-b border-border">
      <div className="flex flex-wrap items-center gap-0.5 px-2 py-1.5" role="toolbar" aria-label="Formatting">
        <ToolButton label="Bold" active={state.bold} onClick={() => editor.chain().focus().toggleBold().run()}>
          <Bold className="h-4 w-4" />
        </ToolButton>
        <ToolButton label="Italic" active={state.italic} onClick={() => editor.chain().focus().toggleItalic().run()}>
          <Italic className="h-4 w-4" />
        </ToolButton>
        <Divider />
        <ToolButton label="Heading" active={state.h2} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}>
          <Heading2 className="h-4 w-4" />
        </ToolButton>
        <ToolButton label="Subheading" active={state.h3} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}>
          <Heading3 className="h-4 w-4" />
        </ToolButton>
        <Divider />
        <ToolButton label="Bulleted list" active={state.bullet} onClick={() => editor.chain().focus().toggleBulletList().run()}>
          <List className="h-4 w-4" />
        </ToolButton>
        <ToolButton label="Numbered list" active={state.ordered} onClick={() => editor.chain().focus().toggleOrderedList().run()}>
          <ListOrdered className="h-4 w-4" />
        </ToolButton>
        <ToolButton label="Quote" active={state.quote} onClick={() => editor.chain().focus().toggleBlockquote().run()}>
          <Quote className="h-4 w-4" />
        </ToolButton>
        <Divider />
        <ToolButton label="Link" active={state.link || linkOpen} onClick={() => setLinkOpen((o) => !o)}>
          <Link2 className="h-4 w-4" />
        </ToolButton>
        {state.link && (
          <ToolButton label="Remove link" onClick={() => editor.chain().focus().extendMarkRange("link").unsetLink().run()}>
            <Unlink className="h-4 w-4" />
          </ToolButton>
        )}
        <ToolButton label={uploading ? "Uploading image…" : "Insert image"} disabled={uploading} onClick={() => fileRef.current?.click()}>
          <ImagePlus className="h-4 w-4" />
        </ToolButton>
        <input
          ref={fileRef}
          type="file"
          accept={IMAGE_TYPES}
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) choose(file);
          }}
        />
        <Divider />
        <ToolButton label="Undo" disabled={!state.canUndo} onClick={() => editor.chain().focus().undo().run()}>
          <Undo2 className="h-4 w-4" />
        </ToolButton>
        <ToolButton label="Redo" disabled={!state.canRedo} onClick={() => editor.chain().focus().redo().run()}>
          <Redo2 className="h-4 w-4" />
        </ToolButton>
        {uploading && <span className="ml-2 text-[11.5px] text-muted">Uploading…</span>}
      </div>
      {linkOpen && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2">
          <Input
            autoFocus
            value={href}
            onChange={(e) => setHref(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                applyLink();
              }
              if (e.key === "Escape") setLinkOpen(false);
            }}
            placeholder="https://… or /admissions"
            className="h-8 max-w-sm flex-1 text-[12.5px]"
            aria-label="Link address"
          />
          <Button type="button" size="sm" onClick={applyLink}>
            {href.trim() ? "Apply" : "Remove link"}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setLinkOpen(false)}>
            Cancel
          </Button>
          {linkError && <p className="w-full text-[12px] text-danger">{linkError}</p>}
        </div>
      )}
      {uploadError && !pending && <p className="border-t border-border px-3 py-1.5 text-[12px] text-danger">{uploadError}</p>}

      <Dialog open={pending !== null} onOpenChange={(o) => !o && !uploading && setPending(null)}>
        <DialogContent className="max-w-md">
          <DialogTitle className="font-display text-base font-semibold">Insert image</DialogTitle>
          <DialogDescription className="mt-1 text-[12.5px] text-muted">
            Only use photos the school has consent to publish. The editor confirms consent at sign-off.
          </DialogDescription>
          {pending && (
            <img src={pending.preview} className="mt-3 max-h-56 w-full rounded-lg object-contain" alt="" />
          )}
          <div className="mt-3">
            <Label htmlFor="blog-image-alt">Describe the image (for readers who can&apos;t see it)</Label>
            <Input
              id="blog-image-alt"
              value={alt}
              maxLength={300}
              onChange={(e) => setAlt(e.target.value)}
              placeholder="Runners crossing the finish line"
            />
          </div>
          {uploadError && <p className="mt-2 text-[12px] text-danger">{uploadError}</p>}
          <div className="mt-5 flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setPending(null)} disabled={uploading}>
              Cancel
            </Button>
            <Button type="button" onClick={() => void upload()} disabled={uploading}>
              {uploading ? "Uploading…" : "Insert image"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ToolButton({
  label,
  active,
  disabled,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn(
        "flex h-8 w-8 items-center justify-center rounded-md text-foreground/80 transition-colors hover:bg-card hover:text-foreground",
        "disabled:cursor-not-allowed disabled:opacity-40",
        active && "bg-card text-foreground ring-1 ring-border",
      )}
    >
      {children}
    </button>
  );
}

function Divider() {
  return <span className="mx-1 h-5 w-px bg-border" aria-hidden />;
}
