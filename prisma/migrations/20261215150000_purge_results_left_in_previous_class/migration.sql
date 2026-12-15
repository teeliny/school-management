-- SubjectTermResult rows left in a student's previous class group. A class
-- change moved the enrollment to the new arm but left the result row on the
-- old one; when the new group has no assessment components (Reception)
-- nothing ever overwrote it. E.g. a student moved from Nursery 1 to
-- Reception 1 with no scores kept a 0 in Literacy/Numeracy/Rhymes, which
-- became every Nursery 1 classmate's lowest score. Class changes now handle
-- this (StudentSubjectEnrollmentService.moveTermResultsToClassArm).
--
-- Flags the READY/PUBLISHED FULL_TERM cards of everyone in the affected
-- (subject, class arm, term) groups, then deletes the rows.
WITH moved AS (
  SELECT r."id", r."subjectId", r."classArmId", r."termId"
  FROM "subject_term_results" r
  JOIN "subjects" s ON s."id" = r."subjectId"
  JOIN "class_arms" rca ON rca."id" = r."classArmId"
  JOIN "class_levels" rcl ON rcl."id" = rca."classLevelId"
  JOIN "student_subject_enrollments" e
    ON e."studentId" = r."studentId" AND e."termId" = r."termId" AND e."status" = 'ACTIVE'
   AND e."subjectId" = COALESCE(s."parentSubjectId", r."subjectId")
  JOIN "class_arms" eca ON eca."id" = e."classArmId"
  JOIN "class_levels" ecl ON ecl."id" = eca."classLevelId"
  WHERE ecl."category" <> rcl."category"
),
flagged AS (
  UPDATE "term_report_cards" c
  SET "needsRegeneration" = true,
      "staleReason" = 'A classmate changed class',
      "staleSince" = now()
  WHERE c."reportType" = 'FULL_TERM'
    AND c."status" IN ('READY', 'PUBLISHED')
    AND EXISTS (
      SELECT 1
      FROM "subject_term_results" r
      JOIN moved m
        ON m."subjectId" = r."subjectId" AND m."classArmId" = r."classArmId" AND m."termId" = r."termId"
      WHERE r."studentId" = c."studentId" AND r."termId" = c."termId"
    )
  RETURNING c."id"
)
DELETE FROM "subject_term_results" WHERE "id" IN (SELECT "id" FROM moved);
