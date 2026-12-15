/* MENTOR SEATS: a barber who mentors can be let into a student's shop.

   The mentor accepts the mentor terms ("User"."mentorTermsAcceptedAt") and
   sends a one-time link ("MentorInvite"). The student, signed in to their own
   shop, accepts the student terms, which writes an ordinary MANAGER seat with
   "mentorSince" set. The API (auth/mentorGate.ts) refuses that seat money,
   billing and people routes; everything else works as a manager's.

   Additive: four nullable columns and one new table. No existing row changes
   meaning: every seat today has "mentorSince" NULL, which is "not a mentor". */

ALTER TABLE "ShopMember"
  ADD COLUMN "mentorSince" TIMESTAMP(3),
  ADD COLUMN "mentorTermsVersion" TEXT;

ALTER TABLE "User"
  ADD COLUMN "mentorTermsAcceptedAt" TIMESTAMP(3),
  ADD COLUMN "mentorTermsVersion" TEXT;

CREATE TABLE "MentorInvite" (
    "id" TEXT NOT NULL,
    "mentorUserId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "acceptedShopId" TEXT,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MentorInvite_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MentorInvite_tokenHash_key" ON "MentorInvite"("tokenHash");
CREATE INDEX "MentorInvite_mentorUserId_idx" ON "MentorInvite"("mentorUserId");

ALTER TABLE "MentorInvite" ADD CONSTRAINT "MentorInvite_mentorUserId_fkey"
  FOREIGN KEY ("mentorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 🔴 DEFAULT-DENY, the TeamLink shape. An invite belongs to a PERSON, not a
-- shop, so the one-shop tenant policy cannot describe it: the tenant role gets
-- nothing (revoked explicitly - default privileges may have granted it), and
-- RLS is enabled + FORCED with no policy. Only the API's owner path touches it.
REVOKE ALL ON "MentorInvite" FROM chairback_app;
ALTER TABLE "MentorInvite" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MentorInvite" FORCE ROW LEVEL SECURITY;
