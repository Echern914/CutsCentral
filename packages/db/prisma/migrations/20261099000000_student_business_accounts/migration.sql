/* STUDENT BUSINESS ACCOUNTS: a school on ChairBack can give each student a
   business of their own that is free and private until they are licensed.

   "schoolPartner" marks the school. Only an operator sets it (the admin
   portal), because it lets that shop's owner hand out free access.

   "studentStatus" is the student's side, written only by
   services/studentBusiness.ts:
     'enrolled' - free while at the school ("compAccess" is held true by the
                  enrollment) and the public page is locked hidden, so a
                  student cannot take paying clients before a licence;
     'licensed' - the school confirmed the licence: the lock is gone and the
                  free Premium months run on "trialEndsAt";
     NULL       - not a student business, which is every existing shop.

   "studentSchoolShopId" names the school. If the school's shop is ever
   deleted the reference clears itself; the status stays, so nothing about a
   student's access changes behind their back.

   Additive: four nullable columns and one boolean with a default. No existing
   row changes meaning, and code that has not been deployed yet never reads
   these columns by name. */

ALTER TABLE "Shop"
  ADD COLUMN "schoolPartner" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "studentStatus" TEXT,
  ADD COLUMN "studentSchoolShopId" TEXT,
  ADD COLUMN "studentEnrolledAt" TIMESTAMP(3),
  ADD COLUMN "studentLicensedAt" TIMESTAMP(3);

ALTER TABLE "Shop" ADD CONSTRAINT "Shop_studentStatus_check"
  CHECK ("studentStatus" IS NULL OR "studentStatus" IN ('enrolled', 'licensed'));

-- An enrolled student always names its school at the moment it is enrolled;
-- the reference may clear later only by the school's shop being deleted.
ALTER TABLE "Shop" ADD CONSTRAINT "Shop_studentSchoolShopId_fkey"
  FOREIGN KEY ("studentSchoolShopId") REFERENCES "Shop"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- The school's Team page reads "my students"; few shops are ever students.
CREATE INDEX "Shop_studentSchoolShopId_idx" ON "Shop"("studentSchoolShopId")
  WHERE "studentSchoolShopId" IS NOT NULL;
