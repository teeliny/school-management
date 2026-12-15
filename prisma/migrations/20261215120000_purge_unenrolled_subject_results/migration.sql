-- SubjectTermResult rows that no ACTIVE enrollment backs: not for the
-- subject itself, nor (for a group's child) its parent. Deleting a
-- ClassSubject used to leave its students' result rows behind (e.g.
-- Quantitative/Verbal Reasoning removed from NURSERY), and the full-term
-- report lists every row for a student+term, so the subject kept printing
-- at 0. ClassSubjectService.remove now cleans up, and the worker's
-- aggregation purges such rows; this clears the existing ones.
--
-- Flags the READY/PUBLISHED FULL_TERM report cards of everyone in the
-- affected (subject, class arm, term) groups for regeneration, then deletes
-- the rows. MID_TERM cards are built from ACTIVE enrollments and ScoreEntry,
-- never from SubjectTermResult.
WITH orphan AS (
  SELECT r."id", r."subjectId", r."classArmId", r."termId"
  FROM "subject_term_results" r
  JOIN "subjects" s ON s."id" = r."subjectId"
  WHERE NOT EXISTS (
    SELECT 1 FROM "student_subject_enrollments" e
    WHERE e."studentId" = r."studentId" AND e."termId" = r."termId" AND e."status" = 'ACTIVE'
      AND e."subjectId" IN (r."subjectId", COALESCE(s."parentSubjectId", r."subjectId"))
  )
),
flagged AS (
  UPDATE "term_report_cards" c
  SET "needsRegeneration" = true,
      "staleReason" = 'Subject removed from class',
      "staleSince" = now()
  WHERE c."reportType" = 'FULL_TERM'
    AND c."status" IN ('READY', 'PUBLISHED')
    AND EXISTS (
      SELECT 1
      FROM "subject_term_results" r
      JOIN orphan o
        ON o."subjectId" = r."subjectId" AND o."classArmId" = r."classArmId" AND o."termId" = r."termId"
      WHERE r."studentId" = c."studentId" AND r."termId" = c."termId"
    )
  RETURNING c."id"
)
DELETE FROM "subject_term_results" WHERE "id" IN (SELECT "id" FROM orphan);
