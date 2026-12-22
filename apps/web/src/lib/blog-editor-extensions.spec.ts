import { getSchema } from "@tiptap/core";
import { parseBlogBody } from "@school/types";
import { BLOG_EDITOR_MARKS, BLOG_EDITOR_NODES, blogEditorExtensions } from "./blog-editor-extensions";

// BUILD_PLAN Phase 9 step 8: the editor must emit exactly the FR10.13
// allowlist, or every save comes back 400. The editor's schema is the
// ProseMirror schema built from these extensions, so loading a document
// through it and serialising it again gives the JSON the editor would send.
const schema = getSchema(blogEditorExtensions());
const throughEditor = (json: unknown) => schema.nodeFromJSON(json).toJSON();

const MEDIA = "0b5f2a7e-5c1d-4f8e-9a3b-2d6c7e8f9a01";
const text = (t: string, marks?: unknown[]) => ({ type: "text", text: t, ...(marks ? { marks } : {}) });
const para = (...content: unknown[]) => ({ type: "paragraph", content });

// One document per toolbar action.
const TOOLBAR_DOCS: Record<string, unknown> = {
  paragraph: { type: "doc", content: [para(text("Blue house won."))] },
  emptyParagraph: { type: "doc", content: [{ type: "paragraph" }] },
  bold: { type: "doc", content: [para(text("Final score", [{ type: "bold" }]))] },
  italic: { type: "doc", content: [para(text("4-1", [{ type: "italic" }]))] },
  boldItalicLink: {
    type: "doc",
    content: [para(text("Read more", [{ type: "bold" }, { type: "italic" }, { type: "link", attrs: { href: "https://example.com" } }]))],
  },
  sitePathLink: { type: "doc", content: [para(text("Admissions", [{ type: "link", attrs: { href: "/admissions" } }]))] },
  mailtoLink: { type: "doc", content: [para(text("Write to us", [{ type: "link", attrs: { href: "mailto:office@example.com" } }]))] },
  heading2: { type: "doc", content: [{ type: "heading", attrs: { level: 2 }, content: [text("Highlights")] }] },
  heading3: { type: "doc", content: [{ type: "heading", attrs: { level: 3 }, content: [text("Relay")] }] },
  bulletList: { type: "doc", content: [{ type: "bulletList", content: [{ type: "listItem", content: [para(text("Relay"))] }] }] },
  orderedList: {
    type: "doc",
    content: [{ type: "orderedList", attrs: { start: 1 }, content: [{ type: "listItem", content: [para(text("First"))] }] }],
  },
  nestedList: {
    type: "doc",
    content: [
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [para(text("Houses")), { type: "bulletList", content: [{ type: "listItem", content: [para(text("Blue"))] }] }],
          },
        ],
      },
    ],
  },
  blockquote: { type: "doc", content: [{ type: "blockquote", content: [para(text("We trained all term."))] }] },
  hardBreak: { type: "doc", content: [para(text("Line one"), { type: "hardBreak" }, text("Line two"))] },
  image: { type: "doc", content: [{ type: "image", attrs: { mediaId: MEDIA, alt: "The relay" } }] },
  imageNoAlt: { type: "doc", content: [{ type: "image", attrs: { mediaId: MEDIA, alt: null } }] },
};

describe("blog editor ↔ content allowlist (FR10.13)", () => {
  it("the editor can produce exactly the allowlisted nodes and marks, nothing more", () => {
    expect(Object.keys(schema.nodes).sort()).toEqual([...BLOG_EDITOR_NODES].sort());
    expect(Object.keys(schema.marks).sort()).toEqual([...BLOG_EDITOR_MARKS].sort());
  });

  it.each(Object.entries(TOOLBAR_DOCS))("%s: the editor's JSON passes the API's check", (_name, doc) => {
    const emitted = throughEditor(doc);
    const parsed = parseBlogBody(emitted);
    expect(parsed).toEqual({ ok: true, body: expect.anything() });
  });

  it.each(Object.entries(TOOLBAR_DOCS))("%s: what the API stores loads back into the editor unchanged", (_name, doc) => {
    const parsed = parseBlogBody(throughEditor(doc));
    if (!parsed.ok) throw new Error(parsed.error);
    // Saved, reloaded and saved again: nothing drifts between round trips.
    const again = parseBlogBody(throughEditor(parsed.body));
    expect(again).toEqual({ ok: true, body: parsed.body });
  });

  it("links keep only their href (no target/rel/class in the stored JSON)", () => {
    const emitted = throughEditor(TOOLBAR_DOCS.boldItalicLink) as { content: { content: { marks: { attrs?: object }[] }[] }[] };
    const link = emitted.content[0]!.content[0]!.marks.find((m) => "attrs" in m);
    expect(link?.attrs).toEqual({ href: "https://example.com" });
  });

  it("an H1 or H4 can't be stored as such: the editor only has levels 2 and 3", () => {
    const heading = schema.nodes.heading!;
    expect(heading.spec.attrs?.level).toBeDefined();
    expect((heading.spec.parseDOM ?? []).map((r) => r.tag).sort()).toEqual(["h2", "h3"]);
  });
});
