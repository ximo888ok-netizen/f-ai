ALTER TABLE operation_records ADD COLUMN shipment_stage smallint CHECK (shipment_stage BETWEEN 0 AND 2);

UPDATE operation_records
SET shipment_stage = CASE details->>'status' WHEN '已交运' THEN 2 WHEN '已配货' THEN 1 ELSE 0 END
WHERE kind = 'shipments';

CREATE INDEX operation_shipments_order ON operation_records (book_id, (details->>'orderRef'), shipment_stage)
WHERE kind = 'shipments';

CREATE INDEX operation_shipments_tracking ON operation_records
  (book_id, lower(btrim(details->>'carrier')), lower(btrim(details->>'tracking')))
WHERE kind = 'shipments';
