import {
  BLOG_BODY_MAX_CHARS,
  type BlogBody,
  blogBodyImageIds,
  blogBodyPlainText,
  isSafeBlogHref,
  parseBlogBody,
  renderBlogBodyHtml,
} from "@school/types";

// Lives in apps/api because packages/types has no test runner; it exercises
// the shared allowlist the API enforces on every write (PRD FR10.13).

const MEDIA = "6f1c2a1e-7d6b-4a8e-9a43-0b9f2a7c1d11";
const text = (t: string, marks?: unknown[]) => ({ type: "text", text: t, ...(marks ? { marks } : {}) });
const p = (...content: unknown[]) => ({ type: "paragraph", content });
const doc = (...content: unknown[]) => ({ type: "doc", content });

function parsed(input: unknown): BlogBody {
  const result = parseBlogBody(input);
  if (!result.ok) throw new Error(result.error);
  return result.body;
}
const html = (input: unknown, imageSrc: (id: string) => string | null = (id) => `/blog-media/${id}`) =>
  renderBlogBodyHtml(parsed(input), { imageSrc });

describe("blog body allowlist (FR10.13)", () => {
  it("accepts everything the editor is meant to produce", () => {
    const body = doc(
      { type: "heading", attrs: { level: 2 }, content: [text("Sports Day")] },
      p(text("Blue house "), text("won", [{ type: "bold" }]), { type: "hardBreak" }, text("again", [{ type: "italic" }])),
      { type: "heading", attrs: { level: 3 }, content: [text("Results")] },
      {
        type: "bulletList",
        content: [
          { type: "listItem", content: [p(text("Relay"))] },
          { type: "listItem", content: [p(text("High jump")), { type: "orderedList", attrs: { start: 3 }, content: [{ type: "listItem", content: [p(text("Nested"))] }] }] },
        ],
      },
      { type: "blockquote", content: [p(text("A great day"))] },
      { type: "image", attrs: { mediaId: MEDIA, alt: "The relay" } },
      p(text("Apply now", [{ type: "link", attrs: { href: "/admissions" } }])),
      { type: "paragraph" },
    );
    expect(parseBlogBody(body).ok).toBe(true);
  });

  it("accepts an empty editor document", () => {
    expect(parseBlogBody(doc({ type: "paragraph" })).ok).toBe(true);
    expect(parseBlogBody(doc()).ok).toBe(true);
  });

  it("strips attributes it doesn't know, so they never reach the database", () => {
    const body = parsed({
      type: "doc",
      extra: "x",
      content: [
        { type: "heading", attrs: { level: 2, textAlign: "center", style: "color:red" }, content: [text("Hi")] },
        p(text("link", [{ type: "link", attrs: { href: "https://example.com", target: "_self", rel: null, class: "x", onclick: "alert(1)" } }])),
        { type: "image", attrs: { mediaId: MEDIA, alt: null, src: "https://evil.example/x.png", title: "t" } },
      ],
    });
    expect(body).toEqual({
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [text("Hi")] },
        p(text("link", [{ type: "link", attrs: { href: "https://example.com" } }])),
        { type: "image", attrs: { mediaId: MEDIA, alt: null } },
      ],
    });
  });

  it.each([
    ["a script node", doc({ type: "script", content: [text("alert(1)")] })],
    ["an iframe/embed", doc({ type: "iframe", attrs: { src: "https://evil.example" } })],
    ["raw HTML", doc({ type: "html", content: "<img src=x onerror=alert(1)>" })],
    ["a code block", doc({ type: "codeBlock", content: [text("x")] })],
    ["a horizontal rule", doc({ type: "horizontalRule" })],
    ["an H1 (the title is the H1)", doc({ type: "heading", attrs: { level: 1 }, content: [text("x")] })],
    ["an unknown mark", doc(p(text("x", [{ type: "underline" }])))],
    ["a textStyle mark", doc(p(text("x", [{ type: "textStyle", attrs: { color: "red" } }])))],
    ["a javascript: link", doc(p(text("x", [{ type: "link", attrs: { href: "javascript:alert(1)" } }])))],
    ["a JaVaScRiPt: link with whitespace", doc(p(text("x", [{ type: "link", attrs: { href: "  JaVaScRiPt:alert(1)" } }])))],
    ["a data: link", doc(p(text("x", [{ type: "link", attrs: { href: "data:text/html,<script>alert(1)</script>" } }])))],
    ["a protocol-relative link", doc(p(text("x", [{ type: "link", attrs: { href: "//evil.example" } }])))],
    ["an image by URL instead of mediaId", doc({ type: "image", attrs: { src: "https://evil.example/x.png" } })],
    ["an image with a non-uuid mediaId", doc({ type: "image", attrs: { mediaId: "../../etc/passwd" } })],
    ["a non-doc root", p(text("x"))],
    ["an empty list", doc({ type: "bulletList", content: [] })],
    ["a list item outside a list", doc({ type: "listItem", content: [p(text("x"))] })],
    ["inline text at block level", doc(text("x"))],
    ["empty text", doc(p({ type: "text", text: "" }))],
  ])("rejects %s", (_label, body) => {
    expect(parseBlogBody(body).ok).toBe(false);
  });

  it("names where the problem is", () => {
    const result = parseBlogBody(doc(p(text("ok")), { type: "script" }));
    expect(result).toEqual({ ok: false, error: expect.stringContaining("content.1") });
  });

  it("rejects documents that are too long or too deep before parsing them", () => {
    expect(parseBlogBody(doc(p(text("x".repeat(15_000))), ...Array.from({ length: 14 }, () => p(text("y".repeat(15_000))))))).toEqual({
      ok: false,
      error: "The post is too long",
    });
    expect(BLOG_BODY_MAX_CHARS).toBe(200_000);
    let deep: unknown = p(text("x"));
    for (let i = 0; i < 20; i++) deep = { type: "blockquote", content: [deep] };
    expect(parseBlogBody(doc(deep))).toEqual({ ok: false, error: "The post is nested too deeply" });
  });

  it("isSafeBlogHref allows http(s), mailto and site paths only", () => {
    expect(isSafeBlogHref("https://example.com/a?b=c")).toBe(true);
    expect(isSafeBlogHref("http://example.com")).toBe(true);
    expect(isSafeBlogHref("mailto:office@example.com")).toBe(true);
    expect(isSafeBlogHref("/admissions")).toBe(true);
    expect(isSafeBlogHref("vbscript:x")).toBe(false);
    expect(isSafeBlogHref("ftp://example.com")).toBe(false);
    expect(isSafeBlogHref("not a url")).toBe(false);
  });

  it.each([
    ["a backslash after the slash", "/\\evil.example"],
    ["a backslash pair", "\\\\evil.example"],
    ["a tab between the slashes", "/\t/evil.example"],
    ["a newline between the slashes", "/\n/evil.example"],
    ["a backslash in an https link", "https:\\\\evil.example"],
    ["a control character in javascript:", "java\u0001script:alert(1)"],
  ])("isSafeBlogHref refuses %s, which browsers open as another site", (_label, href) => {
    expect(isSafeBlogHref(href)).toBe(false);
  });

  it("a stored body with such a link fails parsing, and the renderer drops the link but keeps its words", () => {
    const body = doc(p(text("our site", [{ type: "link", attrs: { href: "/\\evil.example" } }])));
    expect(parseBlogBody(body).ok).toBe(false);
    const html = renderBlogBodyHtml(body as never, { imageSrc: () => "" });
    expect(html).toContain("our site");
    expect(html).not.toContain("evil.example");
  });
});

describe("renderBlogBodyHtml", () => {
  it("escapes text, so stored text can never become markup", () => {
    expect(html(doc(p(text("<script>alert('x')</script> & \"q\""))))).toBe(
      "<p>&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &amp; &quot;q&quot;</p>",
    );
  });

  it("renders marks with links outermost", () => {
    expect(html(doc(p(text("go", [{ type: "link", attrs: { href: "/about" } }, { type: "bold" }, { type: "italic" }]))))).toBe(
      '<p><a href="/about"><strong><em>go</em></strong></a></p>',
    );
  });

  it("marks outbound links nofollow and opens them in a new tab", () => {
    expect(html(doc(p(text("site", [{ type: "link", attrs: { href: "https://example.com/?a=1&b=\"2\"" } }]))))).toBe(
      '<p><a href="https://example.com/?a=1&amp;b=&quot;2&quot;" rel="nofollow noopener noreferrer" target="_blank">site</a></p>',
    );
  });

  it("renders headings, lists, quotes and breaks", () => {
    expect(
      html(
        doc(
          { type: "heading", attrs: { level: 3 }, content: [text("H")] },
          { type: "orderedList", attrs: { start: 2 }, content: [{ type: "listItem", content: [p(text("a"), { type: "hardBreak" }, text("b"))] }] },
          { type: "bulletList", content: [{ type: "listItem", content: [p(text("c"))] }] },
          { type: "blockquote", content: [p(text("q"))] },
        ),
      ),
    ).toBe("<h3>H</h3><ol start=\"2\"><li><p>a<br>b</p></li></ol><ul><li><p>c</p></li></ul><blockquote><p>q</p></blockquote>");
  });

  it("resolves images through the caller, escaping alt text, and drops ones it can't resolve", () => {
    const body = doc({ type: "image", attrs: { mediaId: MEDIA, alt: 'Relay "final"' } });
    expect(html(body)).toBe(`<figure><img src="/blog-media/${MEDIA}" alt="Relay &quot;final&quot;" loading="lazy"></figure>`);
    expect(html(body, () => null)).toBe("");
  });
});

describe("blog body helpers", () => {
  const body = parsed(
    doc(
      { type: "heading", attrs: { level: 2 }, content: [text("Title")] },
      { type: "image", attrs: { mediaId: MEDIA } },
      { type: "bulletList", content: [{ type: "listItem", content: [p(text("One")), { type: "image", attrs: { mediaId: MEDIA } }] }] },
      p(text("End")),
    ),
  );

  it("lists image media ids, including nested ones", () => {
    expect(blogBodyImageIds(body)).toEqual([MEDIA, MEDIA]);
  });

  it("extracts plain text", () => {
    expect(blogBodyPlainText(body)).toBe("Title\n\nOne\n\nEnd");
  });
});
