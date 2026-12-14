CREATE TABLE "billing_cards" (
  "key" TEXT PRIMARY KEY,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "features" JSONB NOT NULL CHECK (jsonb_typeof("features") = 'array')
);
