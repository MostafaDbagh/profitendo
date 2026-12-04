-- Only approved customer returns contribute to an invoice's displayed status.
CREATE VIEW sale_return_states AS
WITH returned_lines AS (
  SELECT a.business_id, a.source_id AS sale_id, al.source_line_id, SUM(al.quantity) AS quantity
  FROM adjustments a
  JOIN adjustment_lines al ON al.business_id = a.business_id AND al.document_id = a.id
  WHERE a.kind = 'CUSTOMER_RETURN' AND a.status = 'COMPLETED'
  GROUP BY a.business_id, a.source_id, al.source_line_id
)
SELECT r.business_id, r.sale_id,
       BOOL_AND(r.quantity >= l.base_quantity) AND COUNT(*) = (
         SELECT COUNT(*) FROM sale_lines original
         WHERE original.business_id = r.business_id AND original.sale_id = r.sale_id
       ) AS fully_returned
FROM returned_lines r
JOIN sale_lines l ON l.business_id = r.business_id AND l.sale_id = r.sale_id AND l.id = r.source_line_id
GROUP BY r.business_id, r.sale_id;
