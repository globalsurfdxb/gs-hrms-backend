-- Hiring step 6b: the candidate's offer link and e-signature (spec docs/modules/hiring.md, BR-HIR-014).
-- Additive only. Note: `prisma migrate diff` also proposes dropping letter_templates_slot_version_desc_idx — that
-- index is hand-written in 20261203105603_add_letter_templates and must stay.

-- AlterTable
ALTER TABLE "offers" ADD COLUMN     "downloaded_at" TIMESTAMPTZ(3),
ADD COLUMN     "link_issued_at" TIMESTAMPTZ(3),
ADD COLUMN     "link_token_hash" VARCHAR(64),
ADD COLUMN     "signature" BYTEA,
ADD COLUMN     "signed_at" TIMESTAMPTZ(3),
ADD COLUMN     "signed_name" VARCHAR(200),
ADD COLUMN     "viewed_at" TIMESTAMPTZ(3);

-- CreateIndex
CREATE UNIQUE INDEX "offers_link_token_hash_key" ON "offers"("link_token_hash");

-- Hand-written: the link exists only while the offer is out or answered; a draft has no link and no link activity.
ALTER TABLE "offers" ADD CONSTRAINT "offers_link_check" CHECK (
  ("link_token_hash" IS NULL) = ("link_issued_at" IS NULL)
  AND (
    "status" <> 'DRAFT'
    OR ("link_token_hash" IS NULL AND "viewed_at" IS NULL AND "downloaded_at" IS NULL)
  )
);

-- Hand-written: a signature only from an answer on the link, all three fields together, PNG at most 200 kB.
ALTER TABLE "offers" ADD CONSTRAINT "offers_signature_check" CHECK (
  ("signature" IS NULL AND "signed_name" IS NULL AND "signed_at" IS NULL)
  OR (
    "signature" IS NOT NULL AND "signed_name" IS NOT NULL AND "signed_at" IS NOT NULL
    AND "responded_via" = 'LINK' AND "status" IN ('ACCEPTED', 'DECLINED')
    AND octet_length("signature") <= 200000
  )
);
