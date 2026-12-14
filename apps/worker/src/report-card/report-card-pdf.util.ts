import PDFDocument from "pdfkit";
import type { FullTermContent, MidTermSnapshot } from "./report-card-content.util";

export interface ReportCardMeta {
  studentName: string;
  admissionNumber: string;
  termName: string;
  schoolName: string;
  schoolAddress: string | null;
  generatedAt: Date;
  // Already-fetched image bytes (report-card.processor.ts resolves
  // SchoolProfile.logoUrl over the network before rendering) — null when
  // there's no logo configured or it couldn't be fetched, in which case the
  // header falls back to a drawn placeholder rather than failing generation.
  logoBuffer: Buffer | null;
  gender: string | null;
  className: string;
  sessionName: string;
  // Primary guardian's name (falls back to the earliest-linked guardian if
  // none is flagged primary) — null only when the student has no guardian
  // on file at all.
  parentName: string | null;
  // Same "fetch over network, degrade to null on failure" contract as
  // logoBuffer, sourced from User.avatarUrl.
  photoBuffer: Buffer | null;
  // PNG bytes of a QR code encoding this report's verification URL — null
  // only if QR generation itself failed, in which case it's omitted rather
  // than failing the whole report.
  qrCodeBuffer: Buffer | null;
}

/*
 * ONE PAGE, ALWAYS. Every report card is a single A4 page, whatever the
 * class level (Primary carries ~21 subject rows, Reception ~30 skill items).
 * How that's guaranteed:
 *
 *  - Nothing here ever calls doc.addPage(), and every text() call passes an
 *    explicit `height`, which stops pdfkit's own line wrapper from starting a
 *    new page when text runs past the bottom margin.
 *  - Every size in the layout (font sizes, paddings, row gaps, badge/QR size)
 *    is multiplied by one density factor `k` (see `Ctx.k`).
 *  - renderOnePage first draws the report into a throwaway, very tall
 *    "measuring" document and reads how tall it came out, binary-searching
 *    the largest k in [MIN_DENSITY, MAX_DENSITY] that fits the A4 content
 *    area, then draws the real A4 page at that k.
 *    Widths and fonts are identical between the two runs, so text wraps
 *    identically and the real page fits by construction.
 *
 * So: add new content through these k-scaled helpers, never with addPage.
 */

// Brand colors (see CLAUDE.md's web theming notes) reused here for visual
// consistency between the web app and the printed report.
const NAVY = "#001B3A";
const MUTED = "#6b7280";
const BORDER = "#d8dce3";
const BAND = "#f4f5f7";

const A4 = { width: 595.28, height: 841.89 };
const MARGIN = 28;
const CONTENT_WIDTH = A4.width - MARGIN * 2;
const CONTENT_HEIGHT = A4.height - MARGIN * 2;
const MIN_DENSITY = 0.6;
// A report with room to spare is drawn a little larger (up to 15%) so the
// page is used and stays easy to read.
const MAX_DENSITY = 1.15;

type Doc = PDFKit.PDFDocument;

interface Ctx {
  doc: Doc;
  /** Density: every size below is `n * k`. 1 = the designed size. */
  k: number;
  left: number;
  width: number;
  /** Set when something can't fit the page width at this density (see fullTermColumns); measure() then treats k as too big. */
  overflow?: boolean;
}

type Body = (ctx: Ctx) => void;
type Align = "left" | "center" | "right";

const sz = (ctx: Ctx, n: number) => n * ctx.k;

/**
 * Faint, diagonal, full-page school-name watermark, drawn first so every
 * later element paints over it. Same treatment on every PDF this system
 * produces — see apps/api/timetable-pdf.util.ts and this app's own
 * receipt-pdf.util.ts (duplicated, not shared — no cross-app PDF-rendering
 * module exists).
 */
function drawWatermark(doc: Doc, schoolName: string): void {
  doc.save();
  doc.rotate(-45, { origin: [doc.page.width / 2, doc.page.height / 2] });
  doc
    .font("Helvetica-Bold")
    .fontSize(54)
    .fillColor(NAVY)
    .opacity(0.06)
    .text(schoolName.toUpperCase(), 0, doc.page.height / 2 - 30, { width: doc.page.width, align: "center", height: 70 });
  doc.opacity(1);
  doc.restore();
  // save()/restore() only cover the graphics state — pdfkit's text cursor
  // (doc.x/doc.y) lives outside it, so reset it explicitly.
  doc.x = MARGIN;
  doc.y = MARGIN;
}

// Printed report cards show whole-number scores (Nigerian report-card
// convention); the broadsheet keeps 2-decimal precision. Grades are
// computed upstream from the unrounded value, so rounding here can't shift a
// score across a grade boundary.
function formatScore(score: number | null): string {
  return score === null ? "-" : String(Math.round(score));
}

// SkillRatingValue is an UPPER_SNAKE_CASE Prisma enum (e.g. "VERY_GOOD") —
// this is the one place that turns it into report-facing text ("VERY GOOD").
function humanizeRating(rating: string): string {
  return rating.replace(/_/g, " ");
}

function setFont(doc: Doc, size: number, bold = false, italic = false): void {
  doc.font(bold ? "Helvetica-Bold" : italic ? "Helvetica-Oblique" : "Helvetica").fontSize(size);
}

/** One line of text, cut with an ellipsis if it doesn't fit `width`. Never wraps, never adds a page. */
function line(
  ctx: Ctx,
  text: string,
  x: number,
  y: number,
  width: number,
  size: number,
  opts: { bold?: boolean; italic?: boolean; color?: string; align?: Align; font?: string } = {},
): void {
  const { doc } = ctx;
  if (opts.font) doc.font(opts.font).fontSize(size);
  else setFont(doc, size, opts.bold, opts.italic);
  doc.fillColor(opts.color ?? "black").text(text, x, y, {
    width,
    height: size * 1.25,
    ellipsis: true,
    align: opts.align ?? "left",
    lineGap: 0,
  });
}

/** Wrapped text block; returns its height. The explicit height stops pdfkit from paginating. */
function block(
  ctx: Ctx,
  text: string,
  x: number,
  y: number,
  width: number,
  size: number,
  opts: { bold?: boolean; italic?: boolean; color?: string; align?: Align; font?: string; maxLines?: number } = {},
): number {
  const { doc } = ctx;
  if (opts.font) doc.font(opts.font).fontSize(size);
  else setFont(doc, size, opts.bold, opts.italic);
  const full = doc.heightOfString(text, { width, lineGap: 0 });
  const height = opts.maxLines ? Math.min(full, doc.currentLineHeight(true) * opts.maxLines) : full;
  doc.fillColor(opts.color ?? "black").text(text, x, y, {
    width,
    height: height + 1,
    ellipsis: true,
    align: opts.align ?? "left",
    lineGap: 0,
  });
  return height;
}

function textWidth(ctx: Ctx, text: string, size: number, bold = false): number {
  setFont(ctx.doc, size, bold);
  return ctx.doc.widthOfString(text);
}

/**
 * Greedy word wrap, whole words only. Used for table headers because
 * pdfkit's own wrapper splits words like "PROJECT" mid-word ("1ST PROJ" /
 * "ECT") even when the word would fit on a line of its own.
 */
function wrapWords(ctx: Ctx, text: string, width: number, size: number, bold = false): string[] {
  const lines: string[] = [];
  let current = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const candidate = current ? `${current} ${word}` : word;
    if (current && textWidth(ctx, candidate, size, bold) > width) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function rule(ctx: Ctx, x: number, y: number, width: number, weight: number, color = NAVY): void {
  ctx.doc.moveTo(x, y).lineTo(x + width, y).lineWidth(weight).strokeColor(color).stroke();
}

function fillRect(ctx: Ctx, x: number, y: number, w: number, h: number, color: string): void {
  ctx.doc.save().fillColor(color).rect(x, y, w, h).fill().restore();
}

/**
 * Generic schoolhouse glyph drawn with plain vector primitives — stands in
 * for the school crest until a real SchoolProfile.logoUrl is uploaded.
 */
function renderLogoPlaceholder(doc: Doc, x: number, y: number, size: number): void {
  doc.save();
  doc.fillColor(BAND).rect(x, y, size, size).fill();
  doc.lineWidth(1).strokeColor(BORDER).rect(x, y, size, size).stroke();
  const pad = size * 0.2;
  const roofTop = y + pad;
  const bodyTop = y + size * 0.45;
  const bodyBottom = y + size - pad;
  const cx = x + size / 2;
  doc.fillColor(NAVY);
  doc.moveTo(cx, roofTop).lineTo(x + size - pad, bodyTop).lineTo(x + pad, bodyTop).closePath().fill();
  doc.rect(x + pad, bodyTop, size - pad * 2, bodyBottom - bodyTop).fill();
  const doorWidth = size * 0.18;
  doc.fillColor(BAND).rect(cx - doorWidth / 2, bodyBottom - size * 0.3, doorWidth, size * 0.3).fill();
  doc.restore();
}

/** Generic person-silhouette glyph — stands in for a missing student photo. */
function renderPhotoPlaceholder(doc: Doc, x: number, y: number, size: number): void {
  doc.save();
  doc.fillColor(BAND).rect(x, y, size, size).fill();
  doc.lineWidth(1).strokeColor(BORDER).rect(x, y, size, size).stroke();
  const cx = x + size / 2;
  doc.fillColor(BORDER);
  doc.circle(cx, y + size * 0.36, size * 0.16).fill();
  const shoulderTop = y + size * 0.58;
  const shoulderWidth = size * 0.62;
  const shoulderBottom = y + size - size * 0.12;
  doc
    .moveTo(cx - shoulderWidth / 2, shoulderBottom)
    .quadraticCurveTo(cx - shoulderWidth / 2, shoulderTop, cx, shoulderTop)
    .quadraticCurveTo(cx + shoulderWidth / 2, shoulderTop, cx + shoulderWidth / 2, shoulderBottom)
    .closePath()
    .fill();
  doc.restore();
}

function drawBadge(doc: Doc, image: Buffer | null, x: number, y: number, size: number, placeholder: typeof renderLogoPlaceholder): void {
  if (image) {
    try {
      doc.image(image, x, y, { fit: [size, size] });
      return;
    } catch {
      // Malformed/unsupported image bytes — fall through to the placeholder.
    }
  }
  placeholder(doc, x, y, size);
}

/**
 * Shared header for both report types (PRD §3.6): school logo top-left,
 * student photo top-right, school name/address centered between them, a
 * double rule, the report title, then the student's details as a compact
 * 3-column grid.
 */
function renderHeader(ctx: Ctx, meta: ReportCardMeta, title: string): void {
  const { doc, left, width } = ctx;
  const top = doc.y;
  const badge = sz(ctx, 50);

  drawBadge(doc, meta.logoBuffer, left, top, badge, renderLogoPlaceholder);
  drawBadge(doc, meta.photoBuffer, left + width - badge, top, badge, renderPhotoPlaceholder);

  const gutter = badge + 10;
  const textX = left + gutter;
  const textW = width - gutter * 2;
  let y = top + sz(ctx, 2);
  y += block(ctx, meta.schoolName, textX, y, textW, sz(ctx, 15), { bold: true, color: NAVY, align: "center", maxLines: 2 });
  if (meta.schoolAddress) {
    y += sz(ctx, 1.5);
    y += block(ctx, meta.schoolAddress, textX, y, textW, sz(ctx, 8), { color: MUTED, align: "center", maxLines: 2 });
  }
  y += sz(ctx, 3);
  line(ctx, title.toUpperCase(), textX, y, textW, sz(ctx, 12), { font: "Times-Bold", color: NAVY, align: "center" });
  y += sz(ctx, 12) * 1.2;
  line(ctx, `Generated: ${meta.generatedAt.toDateString()}`, textX, y, textW, sz(ctx, 6.5), { color: MUTED, align: "center" });
  y += sz(ctx, 6.5) * 1.3;

  y = Math.max(y, top + badge) + sz(ctx, 5);
  rule(ctx, left, y, width, 1.25);
  rule(ctx, left, y + 2.5, width, 0.5);
  y += 2.5 + sz(ctx, 6);

  const fields: [string, string][] = [
    ["Student", `${meta.studentName} (${meta.admissionNumber})`],
    ["Class", meta.className],
    ["Session / Term", `${meta.sessionName} · ${meta.termName}`],
    ["Gender", meta.gender ?? "-"],
    ["Parent/Guardian", meta.parentName ?? "-"],
  ];
  const columns = [0.42, 0.26, 0.32];
  let rowY = y;
  let rowH = 0;
  let x = left;
  fields.forEach(([label, value], i) => {
    const col = i % 3;
    if (col === 0 && i !== 0) {
      rowY += rowH + sz(ctx, 3);
      rowH = 0;
      x = left;
    }
    const colW = width * columns[col]! - 8;
    line(ctx, label.toUpperCase(), x, rowY, colW, sz(ctx, 6), { bold: true, color: NAVY });
    const valueH = block(ctx, value, x, rowY + sz(ctx, 6) * 1.25, colW, sz(ctx, 8.5), { maxLines: 2 });
    rowH = Math.max(rowH, sz(ctx, 6) * 1.25 + valueH);
    x += width * columns[col]!;
  });
  doc.x = left;
  doc.y = rowY + rowH + sz(ctx, 6);
}

/** Section title with a navy rule beneath it. */
function sectionHeader(ctx: Ctx, label: string): void {
  const { doc, left, width } = ctx;
  const y = doc.y;
  line(ctx, label, left, y, width, sz(ctx, 9), { bold: true, color: NAVY });
  const ruleY = y + sz(ctx, 9) * 1.2 + 1;
  rule(ctx, left, ruleY, width, 0.75);
  doc.y = ruleY + sz(ctx, 3.5);
}

/** Title + rule scoped to one column; returns the y right below the rule. */
function columnHeader(ctx: Ctx, label: string, x: number, width: number, y: number): number {
  line(ctx, label, x, y, width, sz(ctx, 8.5), { bold: true, color: NAVY });
  const ruleY = y + sz(ctx, 8.5) * 1.2 + 1;
  rule(ctx, x, ruleY, width, 0.75);
  return ruleY + sz(ctx, 3);
}

interface Column {
  header: string;
  width: number;
  align: Align;
}
interface Cell {
  text: string;
  bold?: boolean;
  muted?: boolean;
}

/**
 * Hand-drawn table: navy header (labels may wrap to 3 lines), fixed-height
 * single-line body rows (cut with an ellipsis rather than wrapping, so row
 * height is predictable), banded every other row. Drawn by hand instead of
 * pdfkit's doc.table() so it can never trigger a page break.
 */
function renderTable(ctx: Ctx, columns: Column[], rows: Cell[][], x: number, width: number): void {
  const { doc } = ctx;
  const font = sz(ctx, 7.5);
  const headerFont = sz(ctx, 6.3);
  const pad = sz(ctx, 2.6);
  const scale = width / columns.reduce((sum, c) => sum + c.width, 0);
  const widths = columns.map((c) => c.width * scale);

  let y = doc.y;
  const headerLines = columns.map((c, i) => wrapWords(ctx, c.header.toUpperCase(), widths[i]! - pad * 2, headerFont, true).slice(0, 3));
  const lineStep = headerFont * 1.18;
  const headerH = Math.max(...headerLines.map((l) => l.length)) * lineStep + pad * 2;
  fillRect(ctx, x, y, width, headerH, NAVY);
  let cx = x;
  columns.forEach((c, i) => {
    headerLines[i]!.forEach((text, l) => {
      line(ctx, text, cx + pad, y + pad + l * lineStep, widths[i]! - pad * 2, headerFont, { bold: true, color: "white", align: c.align });
    });
    cx += widths[i]!;
  });
  y += headerH;

  const rowH = font * 1.25 + pad * 2;
  rows.forEach((row, r) => {
    if (r % 2 === 1) fillRect(ctx, x, y, width, rowH, BAND);
    cx = x;
    row.forEach((cell, i) => {
      line(ctx, cell.text, cx + pad, y + pad, widths[i]! - pad * 2, font, {
        bold: cell.bold,
        color: cell.muted ? MUTED : "black",
        align: columns[i]!.align,
      });
      cx += widths[i]!;
    });
    y += rowH;
    rule(ctx, x, y, width, 0.4, BORDER);
  });
  doc.x = ctx.left;
  doc.y = y + sz(ctx, 5);
}

/** Muted italic placeholder for a section with no data yet. */
function emptyPlaceholder(ctx: Ctx, message: string): void {
  const h = block(ctx, message, ctx.left, ctx.doc.y, ctx.width, sz(ctx, 8.5), { italic: true, color: MUTED });
  ctx.doc.y += h + sz(ctx, 5);
}

/** Labeled stat boxes side by side (Term/Annual Summary + Attendance). */
function renderStatBoxRow(ctx: Ctx, boxes: { label: string; text: string }[]): void {
  const { doc, left, width } = ctx;
  const gap = 14;
  const colWidth = (width - gap * (boxes.length - 1)) / boxes.length;
  const startY = doc.y;
  const boxH = sz(ctx, 8.5) * 1.25 + sz(ctx, 9);
  let bottom = startY;
  boxes.forEach((box, i) => {
    const x = left + i * (colWidth + gap);
    const boxY = columnHeader(ctx, box.label, x, colWidth, startY);
    fillRect(ctx, x, boxY, colWidth, boxH, BAND);
    line(ctx, box.text, x + 6, boxY + sz(ctx, 4.5), colWidth - 12, sz(ctx, 8.5), { bold: true, color: NAVY });
    bottom = Math.max(bottom, boxY + boxH);
  });
  doc.x = left;
  doc.y = bottom + sz(ctx, 6);
}

/**
 * Skill groups flowed newspaper-style into 3 balanced columns (a group runs
 * on into the next column with a "(cont.)" heading if it has to). Only
 * groups this student actually has a rating in are passed in (see
 * buildFullTermContent).
 */
function renderSkillColumns(ctx: Ctx, groups: { name: string; items: { name: string; rating: string }[] }[]): void {
  const nonEmpty = groups.filter((g) => g.items.length > 0);
  if (nonEmpty.length === 0) return;
  const { doc, left, width } = ctx;
  sectionHeader(ctx, "Skills Assessment");

  const columnCount = 3;
  const gap = 12;
  const colW = (width - gap * (columnCount - 1)) / columnCount;
  const itemFont = sz(ctx, 7.3);
  const itemPad = sz(ctx, 1.9);
  const itemH = itemFont * 1.25 + itemPad * 2;
  const groupFont = sz(ctx, 7.5);
  const groupH = groupFont * 1.25 + sz(ctx, 3.5);

  // A group heading always travels with its first item, so no column ends
  // on a dangling heading.
  type Unit = { group: string; header: boolean; item: { name: string; rating: string } };
  const units: Unit[] = nonEmpty.flatMap((g) => g.items.map((item, i) => ({ group: g.name, header: i === 0, item })));
  const unitH = (u: Unit) => itemH + (u.header ? groupH : 0);
  const target = units.reduce((sum, u) => sum + unitH(u), 0) / columnCount;

  const columns: Unit[][] = [[]];
  let colHeight = 0;
  for (const unit of units) {
    const h = unitH(unit);
    if (colHeight > 0 && colHeight + h / 2 > target && columns.length < columnCount) {
      columns.push([]);
      colHeight = unit.header ? 0 : groupH;
    }
    columns[columns.length - 1]!.push(unit);
    colHeight += h;
  }

  // Widest rating text sets the rating sub-column, capped so names keep room.
  const ratingW = Math.min(
    colW * 0.42,
    Math.max(...units.map((u) => textWidth(ctx, humanizeRating(u.item.rating), itemFont, true))) + itemPad * 2 + 2,
  );

  const startY = doc.y;
  let bottom = startY;
  columns.forEach((units, c) => {
    const x = left + c * (colW + gap);
    let y = startY;
    let band = 0;
    units.forEach((unit, i) => {
      if (unit.header || i === 0) {
        line(ctx, unit.header ? unit.group : `${unit.group} (cont.)`, x, y, colW, groupFont, { bold: true, color: NAVY });
        rule(ctx, x, y + groupFont * 1.2 + 0.5, colW, 0.6);
        y += groupH;
        band = 0;
      }
      if (band % 2 === 1) fillRect(ctx, x, y, colW, itemH, BAND);
      line(ctx, unit.item.name, x + itemPad, y + itemPad, colW - ratingW - itemPad, itemFont);
      line(ctx, humanizeRating(unit.item.rating), x + colW - ratingW, y + itemPad, ratingW - itemPad, itemFont, {
        bold: true,
        align: "right",
      });
      y += itemH;
      rule(ctx, x, y, colW, 0.4, BORDER);
      band += 1;
    });
    bottom = Math.max(bottom, y);
  });
  doc.x = left;
  doc.y = bottom + sz(ctx, 6);
}

/** "Scan to verify" QR code at (x, y). */
function renderQr(ctx: Ctx, qrCodeBuffer: Buffer, x: number, y: number, size: number): void {
  try {
    ctx.doc.image(qrCodeBuffer, x, y, { fit: [size, size] });
    line(ctx, "Scan to verify", x - 6, y + size + 1.5, size + 12, sz(ctx, 6), { color: MUTED, align: "center" });
  } catch {
    // Malformed QR bytes — skip rather than fail the report.
  }
}

const qrSize = (ctx: Ctx) => sz(ctx, 46);
const qrBlockHeight = (ctx: Ctx) => qrSize(ctx) + sz(ctx, 6) * 1.25 + 2;

/** The two comments side by side, with the verification QR code at the end of the row. */
function renderCommentsRow(ctx: Ctx, comments: { label: string; text: string | null }[], qrCodeBuffer: Buffer | null): void {
  const { doc, left, width } = ctx;
  const gap = 12;
  const qrW = qrCodeBuffer ? qrSize(ctx) + 6 : 0;
  const available = width - (qrCodeBuffer ? qrW + gap : 0);
  const colW = (available - gap * (comments.length - 1)) / comments.length;
  const font = sz(ctx, 8);
  const inset = sz(ctx, 5);
  const startY = doc.y;

  setFont(doc, font);
  const boxH = Math.max(
    sz(ctx, 30),
    ...comments.map((c) => {
      setFont(doc, font, false, !c.text);
      return doc.heightOfString(c.text ?? "No comment recorded yet.", { width: colW - inset * 2, lineGap: 0 }) + inset * 2;
    }),
  );
  let bottom = startY;
  comments.forEach((comment, i) => {
    const x = left + i * (colW + gap);
    const boxY = columnHeader(ctx, comment.label, x, colW, startY);
    fillRect(ctx, x, boxY, colW, boxH, BAND);
    block(ctx, comment.text ?? "No comment recorded yet.", x + inset, boxY + inset, colW - inset * 2, font, {
      italic: !comment.text,
      color: comment.text ? "black" : MUTED,
    });
    bottom = Math.max(bottom, boxY + boxH);
  });
  if (qrCodeBuffer) {
    const size = qrSize(ctx);
    const blockH = qrBlockHeight(ctx);
    const y = Math.max(startY, bottom - blockH);
    renderQr(ctx, qrCodeBuffer, left + width - size - 3, y, size);
    bottom = Math.max(bottom, y + blockH);
  }
  doc.x = left;
  doc.y = bottom;
}

function newDoc(height: number): Doc {
  return new PDFDocument({ size: [A4.width, height], margin: MARGIN });
}

/** Height the body takes at density k, drawn into a throwaway, very tall document. */
function measure(body: Body, k: number): number {
  const doc = newDoc(20000);
  doc.y = MARGIN;
  const ctx: Ctx = { doc, k, left: MARGIN, width: CONTENT_WIDTH };
  body(ctx);
  const height = doc.y - MARGIN;
  doc.end();
  return ctx.overflow ? Number.POSITIVE_INFINITY : height;
}

/** Largest density in [MIN_DENSITY, MAX_DENSITY] at which the body fits one A4 page. Exported for tests. */
export function fitDensity(body: Body): number {
  if (measure(body, MAX_DENSITY) <= CONTENT_HEIGHT) return MAX_DENSITY;
  if (measure(body, MIN_DENSITY) > CONTENT_HEIGHT) return MIN_DENSITY;
  let lo = MIN_DENSITY;
  let hi = MAX_DENSITY;
  for (let i = 0; i < 7; i++) {
    const mid = (lo + hi) / 2;
    if (measure(body, mid) <= CONTENT_HEIGHT) lo = mid;
    else hi = mid;
  }
  return lo;
}

function renderOnePage(body: Body, schoolName: string): Promise<Buffer> {
  const k = fitDensity(body);
  return new Promise((resolve, reject) => {
    const doc = newDoc(A4.height);
    const chunks: Buffer[] = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    drawWatermark(doc, schoolName);
    body({ doc, k, left: MARGIN, width: CONTENT_WIDTH });
    doc.end();
  });
}

function midTermBody(snapshot: MidTermSnapshot, meta: ReportCardMeta): Body {
  return (ctx) => {
    renderHeader(ctx, meta, "Mid-Term Report");
    sectionHeader(ctx, "Subject Scores");
    if (snapshot.subjects.length === 0) {
      emptyPlaceholder(ctx, "No subject scores recorded yet.");
    } else {
      // Every subject row shares the same maxScore (one MID_TERM component
      // per term/class group, see buildMidTermSnapshot) — shown once in the
      // header rather than on every row.
      renderTable(
        ctx,
        [
          { header: "Subject", width: 3, align: "left" },
          { header: `Score / ${snapshot.subjects[0]!.maxScore}`, width: 1.1, align: "center" },
          { header: "Grade", width: 0.8, align: "center" },
          { header: "Remark", width: 1.6, align: "left" },
        ],
        snapshot.subjects.map((subject) => [
          { text: subject.subjectName, bold: true },
          { text: formatScore(subject.score) },
          { text: subject.grade ?? "-" },
          { text: subject.remark ?? "-" },
        ]),
        ctx.left,
        ctx.width,
      );
    }
    const overallPercentage = snapshot.overallPercentage === null ? "-" : `${Math.round(snapshot.overallPercentage)}%`;
    renderStatBoxRow(ctx, [{ label: "Overall", text: `Overall percentage: ${overallPercentage}     Overall grade: ${snapshot.overallGrade ?? "-"}` }]);
    if (meta.qrCodeBuffer) {
      const size = qrSize(ctx);
      renderQr(ctx, meta.qrCodeBuffer, ctx.left + ctx.width - size - 3, ctx.doc.y, size);
      ctx.doc.y += qrBlockHeight(ctx);
    }
  };
}

/**
 * Mid-term report — the term's MID_TERM component score per subject, graded,
 * plus the overall percentage. One A4 page (see the note at the top).
 */
export function renderMidTermPdf(snapshot: MidTermSnapshot, meta: ReportCardMeta): Promise<Buffer> {
  return renderOnePage(midTermBody(snapshot, meta), meta.schoolName);
}

/**
 * Column widths for the subject table. Each score column is as wide as the
 * longest word in its header (so "EXAMINATION / 60" wraps between words,
 * never inside one); the subject and remark columns are sized to their
 * longest text within limits, and the subject column takes any slack.
 * renderTable scales the whole set if it still overflows the width.
 */
function fullTermColumns(ctx: Ctx, content: FullTermContent, priorTermNames: string[]): Column[] {
  const font = sz(ctx, 7.5);
  const headerFont = sz(ctx, 6.3);
  const pad = sz(ctx, 2.6) * 2 + 2;
  const numeric = [
    ...content.components.map((c) => `${c.name} / ${c.maxScore}`),
    `Total / ${content.totalObtainable}`,
    ...priorTermNames,
    ...(content.isAnnual ? ["Avg"] : []),
    "Min",
    "Max",
    "Pos.",
    "Grade",
  ];
  // Widest word, then widened until the header takes at most 3 lines (renderTable's cap).
  const numericWidths = numeric.map((header) => {
    const label = header.toUpperCase();
    let w = Math.max(sz(ctx, 22), ...label.split(/\s+/).map((word) => textWidth(ctx, word, headerFont, true) + pad));
    while (wrapWords(ctx, label, w - pad + 2, headerFont, true).length > 3) w += 2;
    return w;
  });
  const remarkW = Math.min(85, Math.max(42, ...content.subjects.map((s) => textWidth(ctx, s.remark ?? "-", font) + pad)));
  const neededSubjectW = Math.max(70, ...content.subjects.map((s) => textWidth(ctx, s.subjectName, font, true) + pad));
  const numericTotal = numericWidths.reduce((a, b) => a + b, 0);
  // Too wide at this density: measure() then rejects this k, so the fit
  // settles on a size where every column fits without squeezing.
  if (neededSubjectW + remarkW + numericTotal > ctx.width) ctx.overflow = true;
  const subjectW = Math.max(neededSubjectW, ctx.width - remarkW - numericTotal);
  return [
    { header: "Subject", width: subjectW, align: "left" },
    ...numeric.map((header, i) => ({ header, width: numericWidths[i]!, align: "center" as const })),
    { header: "Remark", width: remarkW, align: "left" },
  ];
}

function fullTermBody(content: FullTermContent, meta: ReportCardMeta): Body {
  return (ctx) => {
    renderHeader(ctx, meta, "Term Report Card");

    // No components = a skills-only class group (Reception, see
    // ReportCardProcessor.generateFullTerm): no subject table or average.
    const skillsOnly = content.components.length === 0;
    if (!skillsOnly) sectionHeader(ctx, "Subject Results");
    if (!skillsOnly && content.subjects.length === 0) {
      emptyPlaceholder(ctx, "No subject results recorded yet — scores haven't been finalized for this term.");
    } else if (!skillsOnly) {
      // Prior-term total columns, one per earlier term in the session, shown
      // most-recent first so they read away from this term's Total; the
      // annual average column only exists on the session's last term.
      const priorTermNames = content.subjects[0] ? [...content.subjects[0].priorTerms].reverse().map((t) => t.termName) : [];
      renderTable(
        ctx,
        fullTermColumns(ctx, content, priorTermNames),
        content.subjects.map((subject) => [
          { text: subject.subjectName, bold: true },
          ...subject.components.map((c) => ({ text: formatScore(c.score), muted: true })),
          { text: formatScore(subject.totalScore), bold: true },
          ...[...subject.priorTerms].reverse().map((t) => ({ text: formatScore(t.total), muted: true })),
          ...(content.isAnnual ? [{ text: formatScore(subject.annualAverage), bold: true }] : []),
          { text: formatScore(subject.classLowScore) },
          { text: formatScore(subject.classHighScore) },
          { text: subject.position ? String(subject.position) : "-" },
          { text: subject.grade ?? "-", bold: true },
          { text: subject.remark ?? "-" },
        ]),
        ctx.left,
        ctx.width,
      );
    }

    // Term/Annual Summary and Attendance (PRD §3.6/§3.7) share one row.
    // Attendance is omitted when there's no attendance data.
    const summaryLine = [
      `Average: ${formatScore(content.overallAverage)}`,
      `Grade: ${content.overallGrade ?? "-"}`,
      content.overallRemark ? `Remark: ${content.overallRemark}` : null,
    ]
      .filter(Boolean)
      .join("     ");
    const boxes = skillsOnly ? [] : [{ label: content.isAnnual ? "Annual Summary" : "Term Summary", text: summaryLine }];
    if (content.attendance) {
      const percentageText = content.attendance.percentage === null ? "-" : `${content.attendance.percentage}%`;
      boxes.push({
        label: "Attendance",
        text: `Days present: ${content.attendance.daysPresent} / ${content.attendance.schoolDaysOpened}     Attendance: ${percentageText}`,
      });
    }
    if (boxes.length > 0) renderStatBoxRow(ctx, boxes);

    renderSkillColumns(ctx, content.skillGroups);

    renderCommentsRow(
      ctx,
      [
        { label: "Class Teacher's Comment", text: content.classTeacherComment },
        { label: "Principal's Comment", text: content.principalComment },
      ],
      meta.qrCodeBuffer,
    );
  };
}

/**
 * Full-term report — final SubjectTermResult totals/grades/positions, the
 * skill groups, the two required comments and (PRD §3.6/§3.7) attendance.
 * One A4 page (see the note at the top). Rendering only; content assembly
 * (buildFullTermContent) is what's unit-tested for correctness, and
 * report-card-pdf.util.spec.ts checks the one-page guarantee.
 */
export function renderFullTermPdf(content: FullTermContent, meta: ReportCardMeta): Promise<Buffer> {
  return renderOnePage(fullTermBody(content, meta), meta.schoolName);
}

/** Density the full-term report renders at (1 = designed size). Exported for tests. */
export function fullTermDensity(content: FullTermContent, meta: ReportCardMeta): number {
  return fitDensity(fullTermBody(content, meta));
}
