BEGIN;

-- Keep old receipt IDs and every posted reference intact. Old documents get
-- a permanent display alias, independent of pagination, filters and edits.
ALTER TABLE purchase_documents ADD COLUMN short_reference text;
CREATE TABLE purchase_reference_counters (
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE ON UPDATE CASCADE,
  kind text NOT NULL CHECK (kind IN ('ORDER', 'RECEIPT')),
  last_number bigint NOT NULL CHECK (last_number > 0),
  PRIMARY KEY (business_id, kind)
);

-- Reserve any already-numbered references before assigning aliases.
INSERT INTO purchase_reference_counters (business_id, kind, last_number)
SELECT business_id, kind, max(split_part(reference, '-', 2)::bigint)
FROM purchase_documents
WHERE (kind = 'ORDER' AND reference ~ '^PO-[0-9]{1,18}$')
   OR (kind = 'RECEIPT' AND reference ~ '^RCV-[0-9]{1,18}$')
GROUP BY business_id, kind
HAVING max(split_part(reference, '-', 2)::bigint) > 0;

WITH numbered AS (
  SELECT d.id, d.kind,
    coalesce(c.last_number, 0) + row_number() OVER (
      PARTITION BY d.business_id, d.kind ORDER BY d.created_at, d.id
    ) AS n
  FROM purchase_documents d
  LEFT JOIN purchase_reference_counters c USING (business_id, kind)
  WHERE d.reference = (CASE d.kind WHEN 'ORDER' THEN 'PO-' ELSE 'RCV-' END) || d.id::text
), assigned AS (
  UPDATE purchase_documents d
  SET short_reference = (CASE n.kind WHEN 'ORDER' THEN 'PO-' ELSE 'RCV-' END) ||
    lpad(n.n::text, greatest(4, length(n.n::text)), '0')
  FROM numbered n
  WHERE d.id = n.id
  RETURNING d.business_id, d.kind, n.n
)
INSERT INTO purchase_reference_counters (business_id, kind, last_number)
SELECT business_id, kind, max(n) FROM assigned GROUP BY business_id, kind
ON CONFLICT (business_id, kind) DO UPDATE SET last_number = excluded.last_number;

CREATE UNIQUE INDEX purchase_documents_visible_reference_key
  ON purchase_documents (business_id, (coalesce(short_reference, reference)));
COMMIT;
