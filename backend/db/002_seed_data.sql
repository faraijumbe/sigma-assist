INSERT INTO suppliers (supplier_id, supplier_name) VALUES
  ('1001', 'SPAR DC Durban'),
  ('2304', 'ABC Beverages'),
  ('7789', 'Local Produce Wholesalers')
ON CONFLICT (supplier_id) DO NOTHING;

-- Invoices (headers) using your internal invoice_ref format
INSERT INTO invoices (
  invoice_ref, supplier_invoice_no, invoice_type, supplier_id, store_id, invoice_date, currency,
  total_excl, total_tax, total_incl, captured_by, status, source_system, sigma_order_ref, helpdesk_ticket_ref,
  marked_on_invoice, marked_on_invoice_at
) VALUES
  ('SIGA-2026-000241','INV-88921','DC','1001','KZN-UVG-001','2026-02-01','ZAR',24850.00,3727.50,28577.50,'Farai','DOWNLOADED','SIGMA','ORD-DC-88921',NULL,true,'2026-02-01 10:14:00'),
  ('SIGA-2026-000242',NULL,'DC','1001','KZN-UVG-001','2026-02-03','ZAR',18920.00,2838.00,21758.00,'Farai','DOWNLOADED','SIGMA','ORD-DC-89214','HD-77421',true,'2026-02-03 11:02:00'),
  ('SIGA-2026-000243','DS-55671','DROPSHIP','2304','KZN-UVG-001','2026-02-04','ZAR',9650.00,1447.50,11097.50,'Farai','IN_PROGRESS','SIGMA',NULL,NULL,true,'2026-02-04 09:45:00'),
  ('SIGA-2026-000244',NULL,'DIRECT','7789','KZN-UVG-001','2026-02-06','ZAR',4830.00,724.50,5554.50,'Farai','IN_PROGRESS','SIGMA',NULL,NULL,true,'2026-02-06 08:58:00')
ON CONFLICT (invoice_ref) DO NOTHING;

-- A few products (enough to show matching + internal codes)
INSERT INTO products (internal_product_code, product_name, default_uom, pack_size) VALUES
  ('SKU-10021','Milk Full Cream 2L','CASE',6),
  ('SKU-10234','Bread White','CASE',12),
  ('SKU-10987','Soft Drink 500ml','CASE',24),
  ('SKU-11245','Frozen Chicken IQF','CASE',10),
  ('SKU-20114','Cola 2L','CASE',6),
  ('SKU-20118','Orange Soda 2L','CASE',6),
  ('SKU-30551','Potatoes 7kg','PACK',1),
  ('SKU-30572','Onions 5kg','PACK',1)
ON CONFLICT (internal_product_code) DO NOTHING;

-- Helper: map invoice_ref -> invoice_id
WITH inv AS (
  SELECT invoice_id, invoice_ref FROM invoices
)
INSERT INTO invoice_lines (
  invoice_id, line_no, supplier_product_code, internal_product_code, product_description, product_id,
  qty, uom, pack_size, unit_cost_excl, line_total_excl, tax_rate, discount_excl, selling_price_unit,
  last_cost_excl, expected_qty, notes
)
SELECT
  inv.invoice_id,
  l.line_no,
  l.supplier_product_code,
  l.internal_product_code,
  l.product_description,
  p.product_id,
  l.qty, l.uom, l.pack_size,
  l.unit_cost_excl, l.line_total_excl,
  l.tax_rate, l.discount_excl, l.selling_price_unit,
  l.last_cost_excl, l.expected_qty, l.notes
FROM inv
JOIN (
  VALUES
    ('SIGA-2026-000241',1,'DC-MLK-002','SKU-10021','Milk Full Cream 2L',12::numeric,'CASE',6::numeric,210.00,2520.00,0.15,0.00,49.99,205.00,12::numeric,'Normal DC line'),
    ('SIGA-2026-000241',2,'DC-BRD-010','SKU-10234','Bread White',20::numeric,'CASE',12::numeric,135.00,2700.00,0.15,0.00,12.99,130.00,20::numeric,'GP borderline'),
    ('SIGA-2026-000242',1,'DC-SFT-005','SKU-10987','Soft Drink 500ml',30::numeric,'CASE',24::numeric,380.00,11400.00,0.15,0.00,11.99,360.00,30::numeric,'Possible pack/unit issue'),
    ('SIGA-2026-000242',2,'DC-CHK-001','SKU-11245','Frozen Chicken IQF',10::numeric,'CASE',10::numeric,520.00,5200.00,0.15,0.00,44.99,480.00,10::numeric,'GP unusually high'),

    ('SIGA-2026-000243',1,NULL,'SKU-20114','Cola 2L',8::numeric,'CASE',6::numeric,240.00,1920.00,0.15,0.00,17.99,235.00,NULL,'No supplier code'),
    ('SIGA-2026-000243',2,NULL,'SKU-20118','Orange Soda 2L',8::numeric,'CASE',6::numeric,240.00,1920.00,0.15,0.00,17.99,235.00,NULL,'Manual search required'),

    ('SIGA-2026-000244',1,NULL,'SKU-30551','Potatoes 7kg',10::numeric,'PACK',1::numeric,210.00,2100.00,0.15,0.00,24.99,200.00,NULL,'Direct supplier, manual creation'),
    ('SIGA-2026-000244',2,NULL,'SKU-30572','Onions 5kg',8::numeric,'PACK',1::numeric,180.00,1440.00,0.15,0.00,22.99,175.00,NULL,'Pack vs unit confusion risk')
) AS l(invoice_ref,line_no,supplier_product_code,internal_product_code,product_description,qty,uom,pack_size,unit_cost_excl,line_total_excl,tax_rate,discount_excl,selling_price_unit,last_cost_excl,expected_qty,notes)
  ON l.invoice_ref = inv.invoice_ref
LEFT JOIN products p
  ON p.internal_product_code = l.internal_product_code
ON CONFLICT (invoice_id, line_no) DO NOTHING;

-- Example helpdesk request for locked DC invoice
INSERT INTO helpdesk_requests (invoice_id, helpdesk_ticket_ref, issue_type, description, status)
SELECT invoice_id, 'HD-77421', 'PRICE_OR_QTY_DISCREPANCY', 'DC invoice locked; store cannot edit. Requesting correction.', 'LOGGED'
FROM invoices
WHERE invoice_ref = 'SIGA-2026-000242'
ON CONFLICT DO NOTHING;
