import { z } from "zod";

/**
 * PRD FR10.13: the only rich-text a blog post may contain. The web editor
 * (Tiptap) produces this JSON, the API validates every write against
 * `blogBodySchema` and stores the *parsed* result (unknown attributes are
 * stripped, unknown node or mark types are rejected), and both the web app
 * and the RSS feed turn it into HTML with `renderBlogBodyHtml`. So the
 * allowlist is defined once, here, and nothing stored can render as script.
 *
 * Node and mark names match Tiptap's defaults (StarterKit + Link), with one
 * custom shape: `image` carries a `mediaId` (a BlogMedia row of the same
 * post), never a URL, because public image URLs are minted per request.
 *
 * This file ships in the web bundle: no Node-only imports, and no regex
 * lookbehind (older iOS Safari can't parse it; see CLAUDE.md).
 */

export const BLOG_BODY_MAX_CHARS = 200_000;
export const BLOG_BODY_MAX_DEPTH = 12;
export const BLOG_BODY_MAX_BLOCKS = 600;

const SAFE_PROTOCOLS = ["http:", "https:", "mailto:"];

// Browsers read "\" as "/" in a URL and silently drop tabs and newlines, so
// "/\evil.example" or "/<tab>/evil.example" opens another site, though it
// starts with a single "/". No real link needs either.
const UNSAFE_URL_CHARS = /[\\\u0000-\u001F\u007F]/;

/** http(s)/mailto links, or a same-site path ("/admissions"). Never javascript:, data:, etc. */
export function isSafeBlogHref(href: string): boolean {
  const value = href.trim();
  if (UNSAFE_URL_CHARS.test(value)) return false;
  if (value.startsWith("/")) return !value.startsWith("//");
  try {
    return SAFE_PROTOCOLS.includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

const boldMark = z.object({ type: z.literal("bold") });
const italicMark = z.object({ type: z.literal("italic") });
const linkMark = z.object({
  type: z.literal("link"),
  attrs: z.object({
    href: z
      .string()
      .trim()
      .min(1)
      .max(2000)
      .refine(isSafeBlogHref, { message: "Links must be http(s), mailto, or a path on this site" }),
  }),
});
const markSchema = z.discriminatedUnion("type", [boldMark, italicMark, linkMark]);

const textNode = z.object({
  type: z.literal("text"),
  text: z.string().min(1).max(20_000),
  marks: z.array(markSchema).max(3).optional(),
});
const hardBreakNode = z.object({ type: z.literal("hardBreak") });
const inlineNode = z.discriminatedUnion("type", [textNode, hardBreakNode]);
const inlineContent = z.array(inlineNode).max(2_000).optional();

const paragraphNode = z.object({ type: z.literal("paragraph"), content: inlineContent });
const headingNode = z.object({
  type: z.literal("heading"),
  // H1 is the post title; the body only gets H2/H3.
  attrs: z.object({ level: z.union([z.literal(2), z.literal(3)]) }),
  content: inlineContent,
});
const imageNode = z.object({
  type: z.literal("image"),
  attrs: z.object({
    mediaId: z.string().uuid(),
    alt: z.string().max(300).nullish(),
  }),
});

export type BlogMark = z.infer<typeof markSchema>;
export type BlogInlineNode = z.infer<typeof inlineNode>;
export type BlogBlockNode =
  | z.infer<typeof paragraphNode>
  | z.infer<typeof headingNode>
  | z.infer<typeof imageNode>
  | { type: "blockquote"; content: BlogBlockNode[] }
  | { type: "bulletList"; content: BlogListItemNode[] }
  | { type: "orderedList"; attrs?: { start?: number }; content: BlogListItemNode[] }
  | BlogListItemNode;
export type BlogListItemNode = { type: "listItem"; content: BlogBlockNode[] };
export type BlogBody = { type: "doc"; content: BlogBlockNode[] };

const listItemNode: z.ZodType<BlogListItemNode> = z.lazy(() =>
  z.object({ type: z.literal("listItem"), content: z.array(blockNode).min(1) }),
);
const blockNode: z.ZodType<BlogBlockNode> = z.lazy(() =>
  z.discriminatedUnion("type", [
    paragraphNode,
    headingNode,
    imageNode,
    z.object({ type: z.literal("blockquote"), content: z.array(blockNode).min(1) }),
    z.object({ type: z.literal("bulletList"), content: z.array(listItemNode).min(1) }),
    z.object({
      type: z.literal("orderedList"),
      attrs: z.object({ start: z.number().int().min(1).max(10_000).optional() }).optional(),
      content: z.array(listItemNode).min(1),
    }),
  ]),
);

export const blogBodySchema: z.ZodType<BlogBody> = z.object({
  type: z.literal("doc"),
  content: z.array(blockNode).max(BLOG_BODY_MAX_BLOCKS),
});

export type BlogBodyParseResult = { ok: true; body: BlogBody } | { ok: false; error: string };

function depthOf(node: unknown, depth = 0): number {
  if (depth > BLOG_BODY_MAX_DEPTH) return depth;
  if (!node || typeof node !== "object") return depth;
  const content = (node as { content?: unknown }).content;
  if (!Array.isArray(content)) return depth;
  let max = depth;
  for (const child of content) {
    max = Math.max(max, depthOf(child, depth + 1));
    if (max > BLOG_BODY_MAX_DEPTH) break;
  }
  return max;
}

/**
 * Validates and sanitises a post body. Size and depth are checked before the
 * schema runs, so a hostile document can't make the recursive parse expensive.
 */
export function parseBlogBody(input: unknown): BlogBodyParseResult {
  let serialized: string;
  try {
    serialized = JSON.stringify(input) ?? "";
  } catch {
    return { ok: false, error: "The post body isn't valid JSON" };
  }
  if (serialized.length > BLOG_BODY_MAX_CHARS) return { ok: false, error: "The post is too long" };
  if (depthOf(input) > BLOG_BODY_MAX_DEPTH) return { ok: false, error: "The post is nested too deeply" };

  const result = blogBodySchema.safeParse(input);
  if (result.success) return { ok: true, body: result.data };
  const issue = result.error.issues[0];
  if (!issue) return { ok: false, error: "Unsupported content in the post" };
  const where = issue.path.length > 0 ? ` (at ${issue.path.join(".")})` : "";
  return { ok: false, error: `Unsupported content in the post${where}: ${issue.message}` };
}

/** Every BlogMedia id an image node refers to, in document order. */
export function blogBodyImageIds(body: BlogBody): string[] {
  const ids: string[] = [];
  const walk = (nodes: BlogBlockNode[]) => {
    for (const node of nodes) {
      if (node.type === "image") ids.push(node.attrs.mediaId);
      else if ("content" in node && Array.isArray(node.content) && node.type !== "paragraph" && node.type !== "heading") {
        walk(node.content as BlogBlockNode[]);
      }
    }
  };
  walk(body.content);
  return ids;
}

/** Plain text, blocks separated by blank lines — for RSS descriptions, excerpts and search. */
export function blogBodyPlainText(body: BlogBody): string {
  const blocks: string[] = [];
  const inline = (nodes: BlogInlineNode[] | undefined) =>
    (nodes ?? []).map((n) => (n.type === "text" ? n.text : "\n")).join("");
  const walk = (nodes: BlogBlockNode[]) => {
    for (const node of nodes) {
      if (node.type === "paragraph" || node.type === "heading") {
        const text = inline(node.content).trim();
        if (text) blocks.push(text);
      } else if (node.type !== "image") {
        walk(node.content as BlogBlockNode[]);
      }
    }
  };
  walk(body.content);
  return blocks.join("\n\n");
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] ?? ch);
}

export interface RenderBlogBodyOptions {
  /** The URL to load an image from, or null to leave that image out. */
  imageSrc: (mediaId: string) => string | null;
}

function renderMarks(text: string, marks: BlogMark[] | undefined): string {
  let html = escapeHtml(text);
  const sorted = [...(marks ?? [])].sort((a, b) => order(a) - order(b));
  for (const mark of sorted) {
    if (mark.type === "bold") html = `<strong>${html}</strong>`;
    else if (mark.type === "italic") html = `<em>${html}</em>`;
    else if (mark.type === "link" && isSafeBlogHref(mark.attrs.href)) {
      const href = mark.attrs.href.trim();
      const external = !href.startsWith("/");
      // FR10.13: outbound links never pass ranking or the opener to other sites.
      const attrs = external ? ' rel="nofollow noopener noreferrer" target="_blank"' : "";
      html = `<a href="${escapeHtml(href)}"${attrs}>${html}</a>`;
    }
  }
  return html;
  function order(m: BlogMark) {
    return m.type === "italic" ? 0 : m.type === "bold" ? 1 : 2;
  }
}

function renderInline(nodes: BlogInlineNode[] | undefined): string {
  return (nodes ?? []).map((n) => (n.type === "text" ? renderMarks(n.text, n.marks) : "<br>")).join("");
}

function renderBlocks(nodes: BlogBlockNode[], opts: RenderBlogBodyOptions): string {
  return nodes.map((node) => renderBlock(node, opts)).join("");
}

function renderBlock(node: BlogBlockNode, opts: RenderBlogBodyOptions): string {
  switch (node.type) {
    case "paragraph":
      return `<p>${renderInline(node.content)}</p>`;
    case "heading":
      return `<h${node.attrs.level}>${renderInline(node.content)}</h${node.attrs.level}>`;
    case "blockquote":
      return `<blockquote>${renderBlocks(node.content, opts)}</blockquote>`;
    case "bulletList":
      return `<ul>${renderBlocks(node.content, opts)}</ul>`;
    case "orderedList": {
      const start = node.attrs?.start && node.attrs.start !== 1 ? ` start="${node.attrs.start}"` : "";
      return `<ol${start}>${renderBlocks(node.content, opts)}</ol>`;
    }
    case "listItem":
      return `<li>${renderBlocks(node.content, opts)}</li>`;
    case "image": {
      const src = opts.imageSrc(node.attrs.mediaId);
      if (!src) return "";
      const alt = escapeHtml(node.attrs.alt ?? "");
      return `<figure><img src="${escapeHtml(src)}" alt="${alt}" loading="lazy"></figure>`;
    }
  }
}

/**
 * HTML for a post body. Takes an already-parsed body; anything read back from
 * the database should go through `parseBlogBody` first (the API stores only
 * parsed bodies, but re-parsing on render keeps this safe on its own).
 */
export function renderBlogBodyHtml(body: BlogBody, opts: RenderBlogBodyOptions): string {
  return renderBlocks(body.content, opts);
}
