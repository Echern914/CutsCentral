-- The shop's own subject and opening message on the confirmation and reminder
-- emails, and whether those emails show the price (a barber: "a way to
-- customize the email, similar to Acuity" and "that email needs the price of
-- their service"). Rules and limits: packages/config/src/clientEmails.ts.
--
-- The prefix is a SEQUENCE NUMBER, not a date (see CLAUDE.md).
--
-- EXPAND ONLY. Four nullable columns (NULL = ChairBack's wording, today's
-- emails) and one boolean with a constant default, so no table rewrite. The
-- price is ON for every shop: it is what the client agreed to pay, and an
-- unpriced booking shows none. A running old API neither reads nor writes any
-- of them.
ALTER TABLE "Shop"
  ADD COLUMN IF NOT EXISTS "confirmEmailSubject" TEXT,
  ADD COLUMN IF NOT EXISTS "confirmEmailMessage" TEXT,
  ADD COLUMN IF NOT EXISTS "reminderEmailSubject" TEXT,
  ADD COLUMN IF NOT EXISTS "reminderEmailMessage" TEXT,
  ADD COLUMN IF NOT EXISTS "emailShowPrice" BOOLEAN NOT NULL DEFAULT true;
