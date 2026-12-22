import { escapeHtml } from "@school/types";
import { bylineText, fetchPublicBlogPage } from "../../../../lib/public-blog";
import { siteContent } from "../../../../lib/site-content";
import { SITE_URL } from "../../../../lib/site-url";

/**
 * RSS 2.0 feed of the latest live posts (PRD FR10.9): one page of the public
 * list, with each post's summary as its description. The underlying fetch is
 * tagged, so publishing or archiving a post refreshes the feed too.
 */
export async function GET() {
  const data = await fetchPublicBlogPage(1);
  if (data === null) {
    return new Response("The blog feed is unavailable right now.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "300" },
    });
  }

  // escapeHtml covers the five XML-significant characters, so it doubles as
  // the XML escaper for every value written into the feed.
  const x = escapeHtml;
  const items = data.posts
    .map((p) => {
      const url = `${SITE_URL}/blog/${p.slug}`;
      const byline = bylineText(p);
      return [
        "    <item>",
        `      <title>${x(p.title)}</title>`,
        `      <link>${x(url)}</link>`,
        `      <guid isPermaLink="true">${x(url)}</guid>`,
        `      <pubDate>${new Date(p.publishedAt).toUTCString()}</pubDate>`,
        p.excerpt ? `      <description>${x(p.excerpt)}</description>` : "",
        byline ? `      <dc:creator>${x(byline)}</dc:creator>` : "",
        "    </item>",
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n");

  const latest = data.posts[0]?.publishedAt;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>${x(`${siteContent.schoolName} Blog`)}</title>
    <link>${x(`${SITE_URL}/blog`)}</link>
    <atom:link href="${x(`${SITE_URL}/blog/rss.xml`)}" rel="self" type="application/rss+xml" />
    <description>${x(`News and stories from ${siteContent.schoolName}.`)}</description>
    <language>en-NG</language>
${latest ? `    <lastBuildDate>${new Date(latest).toUTCString()}</lastBuildDate>\n` : ""}${items}
  </channel>
</rss>
`;
  return new Response(xml, {
    headers: { "Content-Type": "application/rss+xml; charset=utf-8", "Cache-Control": "public, max-age=300, s-maxage=300" },
  });
}
