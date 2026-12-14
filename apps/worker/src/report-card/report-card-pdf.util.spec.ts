import QRCode from "qrcode";
import type { FullTermContent, MidTermSnapshot } from "./report-card-content.util";
import { fullTermDensity, renderFullTermPdf, renderMidTermPdf, type ReportCardMeta } from "./report-card-pdf.util";

// pdfkit writes one "/Type /Page" object per page (plus a single "/Type /Pages" tree node).
function pageCount(pdf: Buffer): number {
  return (pdf.toString("latin1").match(/\/Type \/Page\b(?!s)/g) ?? []).length;
}

const SUBJECT_NAMES = [
  "MATHEMATICS",
  "ENGLISH LANGUAGE",
  "BASIC SCIENCE AND TECHNOLOGY",
  "CULTURAL AND CREATIVE ART",
  "CIVIC EDUCATION",
  "HOME ECONOMICS",
  "INFORMATION TECHNOLOGY",
  "AGRICULTURAL SCIENCE",
  "VOCATIONAL APTITUDE",
  "SOCIAL STUDIES",
  "PHYSICAL AND HEALTH EDUCATION",
  "CHRISTIAN RELIGIOUS STUDIES",
  "YORUBA",
  "HISTORY",
  "MUSIC",
  "PHONICS",
  "FRENCH",
  "QUANTITATIVE REASONING",
  "VERBAL REASONING",
  "SPELLING / DICTATION",
  "CREATIVE WRITING",
];
const COMPONENTS = [
  { name: "1ST PROJECT", maxScore: 10 },
  { name: "MID TERM TEST", maxScore: 20 },
  { name: "2ND PROJECT", maxScore: 10 },
  { name: "EXAMINATION", maxScore: 60 },
];
const LONG_COMMENT =
  "Ada has worked steadily throughout the term and her results show it. She participates well in class discussions, " +
  "completes her assignments on time and is kind to her classmates. With continued effort at home and in school she " +
  "can reach the very top of her class next term.";

function subjects(count: number, priorTermNames: string[] = [], isAnnual = false): FullTermContent["subjects"] {
  return Array.from({ length: count }, (_, i) => ({
    subjectName: SUBJECT_NAMES[i % SUBJECT_NAMES.length]! + (i >= SUBJECT_NAMES.length ? ` ${i}` : ""),
    components: COMPONENTS.map((c) => ({ name: c.name, score: c.maxScore - 2, maxScore: c.maxScore })),
    totalScore: 84,
    classLowScore: 41,
    classHighScore: 97,
    priorTerms: priorTermNames.map((termName) => ({ termName, total: 78 })),
    grade: "A",
    remark: "Excellent",
    position: (i % 30) + 1,
    annualAverage: isAnnual ? 80 : null,
  }));
}

function skillGroup(name: string, count: number, rating = "VERY_GOOD") {
  return { name, items: Array.from({ length: count }, (_, i) => ({ name: `${name} item ${i + 1}`, rating })) };
}

function content(overrides: Partial<FullTermContent> = {}): FullTermContent {
  return {
    subjects: subjects(21),
    components: COMPONENTS,
    totalObtainable: 100,
    isAnnual: false,
    overallAverage: 84,
    overallGrade: "A",
    overallRemark: "Excellent",
    skillGroups: [skillGroup("Affective/Cognitive Skills", 6), skillGroup("Psychomotor Skills", 4)],
    classTeacherComment: LONG_COMMENT,
    principalComment: LONG_COMMENT,
    attendance: { schoolDaysOpened: 62, daysPresent: 60, percentage: 97 },
    ...overrides,
  };
}

let meta: ReportCardMeta;

beforeAll(async () => {
  meta = {
    studentName: "ADEBOWALE DANIEL",
    admissionNumber: "2025/03/0056",
    termName: "1ST TERM",
    schoolName: "Mercylad School",
    schoolAddress: "12 Example Road, Ibadan, Oyo State",
    generatedAt: new Date("2026-12-17T10:00:00Z"),
    logoBuffer: null,
    gender: "MALE",
    className: "BASIC 3 DIAMOND",
    sessionName: "2026/2027",
    parentName: "MR. ADEBOWALE",
    photoBuffer: null,
    qrCodeBuffer: await QRCode.toBuffer("https://example.test/verify-report/abc", { width: 160, margin: 1 }),
  };
});

describe("report card PDFs are always one A4 page", () => {
  it.each([
    ["Primary: 21 subjects, 4 components, 10 skills, long comments", content()],
    [
      "Reception: skills only, no subjects or average",
      content({
        subjects: [],
        components: [],
        overallAverage: null,
        overallGrade: null,
        overallRemark: null,
        skillGroups: [
          skillGroup("Affective/Cognitive Skills", 6),
          skillGroup("Psychomotor Skills", 4),
          skillGroup("Social & Character Skills", 13),
          skillGroup("Letters", 3, "A - M"),
          skillGroup("Numbers", 4, "1 - 20"),
        ],
      }),
    ],
    [
      "Reception: 10 subjects, 30 skills in 4 groups",
      content({
        subjects: subjects(10),
        skillGroups: [
          skillGroup("Affective/Cognitive Skills", 6),
          skillGroup("Psychomotor Skills", 4),
          skillGroup("Social & Character Skills", 13),
          skillGroup("Letters", 3, "A - M"),
          skillGroup("Numbers", 4, "1 - 20"),
        ],
      }),
    ],
    ["3rd term (annual): two prior-term columns plus the average", content({ subjects: subjects(21, ["1ST TERM", "2ND TERM"], true), isAnnual: true })],
    ["no subject results, no skills, no comments, no attendance", content({ subjects: [], skillGroups: [], classTeacherComment: null, principalComment: null, attendance: null })],
  ])("full-term — %s", async (_label, c) => {
    const pdf = await renderFullTermPdf(c, meta);
    expect(pageCount(pdf)).toBe(1);
  });

  it("never shrinks the usual Primary report below its designed size", () => {
    expect(fullTermDensity(content(), meta)).toBeGreaterThanOrEqual(1);
  });

  it("shrinks an extreme report to fit rather than adding a page", async () => {
    const extreme = content({
      subjects: subjects(32),
      skillGroups: [skillGroup("Group A", 15), skillGroup("Group B", 15), skillGroup("Group C", 15)],
      classTeacherComment: `${LONG_COMMENT} ${LONG_COMMENT}`,
      principalComment: `${LONG_COMMENT} ${LONG_COMMENT}`,
    });
    expect(fullTermDensity(extreme, meta)).toBeLessThan(1);
    expect(pageCount(await renderFullTermPdf(extreme, meta))).toBe(1);
  });

  it("mid-term — 21 subjects", async () => {
    const snapshot: MidTermSnapshot = {
      subjects: SUBJECT_NAMES.map((subjectName, i) => ({
        subjectId: `s${i}`,
        subjectName,
        score: 15,
        maxScore: 20,
        percentage: 75,
        grade: "B",
        remark: "Very Good",
      })),
      overallPercentage: 75,
      overallGrade: "B",
    };
    expect(pageCount(await renderMidTermPdf(snapshot, meta))).toBe(1);
  });
});
