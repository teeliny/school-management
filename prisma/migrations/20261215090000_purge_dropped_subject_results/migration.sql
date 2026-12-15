-- SubjectTermResult rows left behind for DROPPED enrolments (drops made
-- before drop() deleted them, or a queued recompute that recreated one after
-- the drop). The full-term report lists every row for a student+term, so the
-- dropped subject still printed with 0, and every classmate's lowest score
-- for that subject read the 0 too.
--
-- Flags the READY/PUBLISHED FULL_TERM report cards of everyone in the affected
-- (subject, class arm, term) groups for regeneration, then deletes the rows.
-- A group subject's children are covered through Subject.parentSubjectId.
-- MID_TERM cards are left alone: they're built from ACTIVE enrolments and
-- ScoreEntry, never from SubjectTermResult.
WITH dropped AS (
  SELECT e."studentId", e."termId", e."subjectId"
  FROM "student_subject_enrollments" e
  WHERE e."status" = 'DROPPED'
  UNION
  SELECT e."studentId", e."termId", child."id"
  FROM "student_subject_enrollments" e
  JOIN "subjects" child ON child."parentSubjectId" = e."subjectId"
  WHERE e."status" = 'DROPPED'
),
stale AS (
  SELECT r."id", r."subjectId", r."classArmId", r."termId"
  FROM "subject_term_results" r
  JOIN dropped d
    ON d."studentId" = r."studentId" AND d."termId" = r."termId" AND d."subjectId" = r."subjectId"
  WHERE NOT EXISTS (
    SELECT 1 FROM "student_subject_enrollments" a
    WHERE a."studentId" = r."studentId" AND a."termId" = r."termId"
      AND a."subjectId" = r."subjectId" AND a."status" = 'ACTIVE'
  )
),
flagged AS (
  UPDATE "term_report_cards" c
  SET "needsRegeneration" = true,
      "staleReason" = 'Dropped subject removed from results',
      "staleSince" = now()
  WHERE c."reportType" = 'FULL_TERM'
    AND c."status" IN ('READY', 'PUBLISHED')
    AND EXISTS (
      SELECT 1
      FROM "subject_term_results" r
      JOIN stale s
        ON s."subjectId" = r."subjectId" AND s."classArmId" = r."classArmId" AND s."termId" = r."termId"
      WHERE r."studentId" = c."studentId" AND r."termId" = c."termId"
    )
  RETURNING c."id"
)
DELETE FROM "subject_term_results" WHERE "id" IN (SELECT "id" FROM stale);
