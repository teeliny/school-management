import "reflect-metadata";
import { Logger, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { BullModule } from "@nestjs/bullmq";
import { AssessmentComponentStatus, TermReportCardStatus, TermReportCardType } from "@prisma/client";
import { PrismaModule } from "./prisma/prisma.module";
import { PrismaService } from "./prisma/prisma.service";
import { SubjectTermResultModule } from "./subject-term-result/subject-term-result.module";
import { SubjectTermResultService } from "./subject-term-result/subject-term-result.service";

/**
 * One-off repair: re-runs SubjectTermResultService.aggregateForClassCategoryTerm
 * (the aggregation the assessment sweep runs when a class group's last
 * component closes) for the current term, or `--term-id=<id>`, for every
 * class group whose components are all CLOSED/PUBLISHED. Scores entered or
 * corrected after that aggregation never reached SubjectTermResult before
 * ScoreEntryService started queueing a recompute for them.
 *
 * Then flags the READY/PUBLISHED FULL_TERM cards of everyone in a
 * (subject, class arm) group where any total, grade or position changed,
 * since the card prints the class's lowest/highest score and positions too.
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: ["../../.env", ".env"] }),
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        connection: { url: config.getOrThrow<string>("REDIS_URL") },
      }),
    }),
    PrismaModule,
    SubjectTermResultModule,
  ],
})
class ReaggregateTermModule {}

type Snapshot = Map<string, string>;

async function snapshot(prisma: PrismaService, termId: string): Promise<Snapshot> {
  const rows = await prisma.subjectTermResult.findMany({
    where: { termId },
    select: { studentId: true, subjectId: true, classArmId: true, totalScore: true, grade: true, position: true },
  });
  return new Map(
    rows.map((r) => [`${r.studentId}:${r.subjectId}:${r.classArmId}`, `${Number(r.totalScore)}|${r.grade}|${r.position}`]),
  );
}

async function main() {
  const logger = new Logger("reaggregate:term");
  const termIdArg = process.argv.find((a) => a.startsWith("--term-id="))?.split("=")[1];
  const app = await NestFactory.createApplicationContext(ReaggregateTermModule, { logger: ["error", "warn", "log"] });
  const prisma = app.get(PrismaService);
  const subjectTermResults = app.get(SubjectTermResultService);

  try {
    const term = termIdArg
      ? await prisma.term.findUniqueOrThrow({ where: { id: termIdArg } })
      : await prisma.term.findFirstOrThrow({ where: { isCurrent: true } });

    const components = await prisma.assessmentComponent.findMany({
      where: { termId: term.id },
      select: { classLevelCategory: true, status: true },
    });
    const categories = [...new Set(components.map((c) => c.classLevelCategory))];
    const closed = categories.filter((category) =>
      components
        .filter((c) => c.classLevelCategory === category)
        .every((c) => c.status === AssessmentComponentStatus.CLOSED || c.status === AssessmentComponentStatus.PUBLISHED),
    );
    const skipped = categories.filter((c) => !closed.includes(c));
    if (skipped.length > 0) logger.warn(`Skipping ${skipped.join(", ")}: a component is still open.`);

    const before = await snapshot(prisma, term.id);
    for (const category of closed) {
      await subjectTermResults.aggregateForClassCategoryTerm(term.id, category);
      logger.log(`Aggregated ${term.name} / ${category}.`);
    }
    const after = await snapshot(prisma, term.id);

    const changedGroups = new Map<string, { subjectId: string; classArmId: string }>();
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      if (before.get(key) === after.get(key)) continue;
      const [, subjectId, classArmId] = key.split(":") as [string, string, string];
      changedGroups.set(`${subjectId}:${classArmId}`, { subjectId, classArmId });
    }
    logger.log(`${changedGroups.size} (subject, class arm) groups changed.`);

    if (changedGroups.size > 0) {
      const { count } = await prisma.termReportCard.updateMany({
        where: {
          termId: term.id,
          reportType: TermReportCardType.FULL_TERM,
          status: { in: [TermReportCardStatus.READY, TermReportCardStatus.PUBLISHED] },
          student: { subjectTermResults: { some: { termId: term.id, OR: [...changedGroups.values()] } } },
        },
        data: { needsRegeneration: true, staleReason: "Results recomputed after late score entries", staleSince: new Date() },
      });
      logger.log(`Flagged ${count} full-term report cards for regeneration.`);
    }
  } finally {
    await app.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
