-- Q2 (2026-12-07): a SENT offer becomes EXPIRED once its expiry date has passed in the location (hiring BR-HIR-050).
-- AlterEnum
ALTER TYPE "offer_status" ADD VALUE 'EXPIRED';
