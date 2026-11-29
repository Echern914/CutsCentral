/* HIDDEN MESSAGE SERVICES: the names a shop took off the "By service" list on
   its Messages page.

   A shop that moved over from another booking system can carry seventy
   service names in that list, most of them old ones it will never message
   about. One row is one name hidden from THAT LIST ONLY. Nothing else reads
   this table: the menu, the booking page, the Clients filter, Insights and
   every client's history are untouched, and a message already aimed at a
   hidden service still sends.

   "key" is the list's own key: 'id:<serviceId>' for a menu item, or
   'name:<lower-cased name>' for a name only the old system used. No foreign
   key to "Service": a synced name has no row to point at, and a leftover key
   for a deleted service simply matches nothing.

   Additive. Nothing existing changes shape, and no existing table gains a
   column, so code that has not been deployed yet cannot trip on it. */

CREATE TABLE "HiddenMessageService" (
    "shopId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HiddenMessageService_pkey" PRIMARY KEY ("shopId", "key"),
    -- The two shapes the list uses, each with something after the prefix, and
    -- the same 200-character ceiling the message routes hold a key to.
    CONSTRAINT "HiddenMessageService_key_check"
      CHECK (
        char_length("key") <= 200
        AND (
          ("key" LIKE 'id:%' AND char_length("key") > 3)
          OR ("key" LIKE 'name:%' AND char_length("key") > 5)
        )
      )
);

ALTER TABLE "HiddenMessageService" ADD CONSTRAINT "HiddenMessageService_shopId_fkey"
  FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

/* The shop's own: tenant isolation, like ShopExpense. */
GRANT SELECT, INSERT, UPDATE, DELETE ON "HiddenMessageService" TO chairback_app;
ALTER TABLE "HiddenMessageService" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "HiddenMessageService" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "HiddenMessageService";
CREATE POLICY tenant_isolation ON "HiddenMessageService"
  USING ("shopId" = current_shop_id())
  WITH CHECK ("shopId" = current_shop_id());
