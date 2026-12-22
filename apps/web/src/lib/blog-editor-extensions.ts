import { Node, type Extensions } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import { isSafeBlogHref } from "@school/types";

/**
 * The Tiptap setup for blog posts. It must emit exactly the FR10.13
 * allowlist in packages/types/src/blog-content.ts, or the API rejects the
 * save; blog-editor-extensions.spec.ts holds the two in step. So: H2/H3
 * only (the title is the H1), bold/italic/link as the only marks, and
 * StarterKit's strike, code, code block, horizontal rule and underline off.
 */

/** Links: http(s), mailto or a same-site path, and only the href is kept. */
export const BlogLink = Link.extend({
  addAttributes() {
    return {
      href: { default: null, parseHTML: (el: HTMLElement) => el.getAttribute("href") },
    };
  },
}).configure({
  autolink: true,
  linkOnPaste: true,
  openOnClick: false,
  defaultProtocol: "https",
  isAllowedUri: (url) => isSafeBlogHref(url),
  HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" },
});

export interface BlogImageOptions {
  /** The signed URL for a BlogMedia id, as the API last returned it. */
  resolveSrc: (mediaId: string) => string | null;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    blogImage: {
      insertBlogImage: (attrs: { mediaId: string; alt?: string | null }) => ReturnType;
    };
  }
}

/**
 * An image that names a BlogMedia row of the same post, never a URL: the
 * stored JSON stays valid however long ago the image was uploaded, and the
 * public site mints its own image URLs. Pasted `<img src>` tags don't match
 * `parseHTML`, so they're dropped rather than smuggled in.
 */
export const BlogImage = Node.create<BlogImageOptions>({
  name: "image",
  group: "block",
  atom: true,
  draggable: true,

  addOptions() {
    return { resolveSrc: () => null };
  },

  addAttributes() {
    return {
      mediaId: {
        default: null,
        parseHTML: (el: HTMLElement) => el.getAttribute("data-media-id"),
        renderHTML: (attrs: { mediaId?: string | null }) => ({ "data-media-id": attrs.mediaId }),
      },
      alt: { default: null },
    };
  },

  parseHTML() {
    return [{ tag: "img[data-media-id]" }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const src = node.attrs.mediaId ? this.options.resolveSrc(node.attrs.mediaId) : null;
    return ["img", { ...HTMLAttributes, src: src ?? "", alt: node.attrs.alt ?? "", class: "blog-editor-image" }];
  },

  addCommands() {
    return {
      insertBlogImage:
        (attrs) =>
        ({ commands }) =>
          commands.insertContent({ type: this.name, attrs: { mediaId: attrs.mediaId, alt: attrs.alt ?? null } }),
    };
  },
});

export function blogEditorExtensions(options: Partial<BlogImageOptions> = {}): Extensions {
  return [
    StarterKit.configure({
      heading: { levels: [2, 3] },
      strike: false,
      code: false,
      codeBlock: false,
      horizontalRule: false,
      underline: false,
      link: false,
    }),
    BlogLink,
    BlogImage.configure(options),
  ];
}

/** Every node and mark the editor can produce; must match the allowlist. */
export const BLOG_EDITOR_NODES = [
  "doc",
  "text",
  "paragraph",
  "heading",
  "image",
  "blockquote",
  "bulletList",
  "orderedList",
  "listItem",
  "hardBreak",
] as const;
export const BLOG_EDITOR_MARKS = ["bold", "italic", "link"] as const;
