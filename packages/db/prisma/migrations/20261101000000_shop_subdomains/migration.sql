/* SHOP SUBDOMAINS: every shop's own address, <handle>.getchairback.com.

   "subdomainHost" is the host attached to the web project for the shop
   (services/shopSubdomains.ts writes it, after Vercel accepted the attach).
   Unique: one host is one shop's. NULL for every shop until the job runs,
   and the job runs only while SHOP_SUBDOMAINS_ENABLED is on.

   Additive: one nullable column, one index, one lease row. */

ALTER TABLE "Shop" ADD COLUMN "subdomainHost" TEXT;
CREATE UNIQUE INDEX "Shop_subdomainHost_key" ON "Shop"("subdomainHost");

-- The attach job. A scheduled job whose name has no job_lease row NEVER runs -
-- withLease acquires by UPDATE only.
INSERT INTO "job_lease" ("name", "holder", "expiresAt", "updatedAt")
VALUES ('shop-subdomains', '', now(), now())
ON CONFLICT ("name") DO NOTHING;
