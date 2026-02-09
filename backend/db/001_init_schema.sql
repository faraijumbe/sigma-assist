-- Enums
DO $$ BEGIN
  CREATE TYPE invoice_type AS ENUM ('DC', 'DROPSHIP', 'DIRECT');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE invoice_status AS ENUM ('DOWNLOADED', 'IN_PROGRESS', 'READY_TO_FINALISE', 'FINALIZED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE severity_level AS ENUM ('INFO', 'WARN', 'ERROR');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE helpdesk_status AS ENUM ('LOGGED', 'IN_PROGRESS', 'RESOLVED', 'CLOSED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Suppliers
CREATE TABLE IF NOT EXISTS suppliers (
  supplier_id   VARCHAR(20) PRIMARY KEY,
  supplier_name VARCHAR(150) NOT NULL
);

-- Invoices (header)
CREATE TABLE IF NOT EXISTS invoices (
  invoice_id            BIGSERIAL PRIMARY KEY,
  invoice_ref           VARCHAR(20) UNIQUE NOT NULL,  -- SIGA-2026-000241
  supplier_invoice_no   VARCHAR(50),                  -- printed invoice no (nullable)
  invoice_type          invoice_type NOT NULL,
  supplier_id           VARCHAR(20) NOT NULL REFERENCES suppliers(supplier_id),
  store_id              VARCHAR(30) NOT NULL,         -- KZN-UVG-001
  invoice_date          DATE NOT NULL,
  currency              VARCHAR(10) NOT NULL DEFAULT 'ZAR',
  total_excl            NUMERIC(12,2) NOT NULL DEFAULT 0,
  total_tax             NUMERIC(12,2) NOT NULL DEFAULT 0,
  total_incl            NUMERIC(12,2) NOT NULL DEFAULT 0,
  captured_by           VARCHAR(80) NOT NULL,
  status                invoice_status NOT NULL DEFAULT 'DOWNLOADED',
  source_system         VARCHAR(40) NOT NULL DEFAULT 'SIGMA',
  sigma_order_ref       VARCHAR(50),
  helpdesk_ticket_ref   VARCHAR(50),

  marked_on_invoice     BOOLEAN NOT NULL DEFAULT FALSE,
  marked_on_invoice_at  TIMESTAMP,

  created_at            TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_invoices_supplier_date ON invoices (supplier_id, invoice_date);
CREATE INDEX IF NOT EXISTS idx_invoices_store_date ON invoices (store_id, invoice_date);

-- Products
CREATE TABLE IF NOT EXISTS products (
  product_id             BIGSERIAL PRIMARY KEY,
  internal_product_code  VARCHAR(50) UNIQUE,
  product_name           VARCHAR(200) NOT NULL,
  default_uom            VARCHAR(20),
  pack_size              NUMERIC(12,3),
  active                 BOOLEAN NOT NULL DEFAULT TRUE,
  created_at             TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Product aliases
CREATE TABLE IF NOT EXISTS product_aliases (
  alias_id     BIGSERIAL PRIMARY KEY,
  supplier_id  VARCHAR(20) NOT NULL REFERENCES suppliers(supplier_id),
  alias_text   VARCHAR(120) NOT NULL,
  product_id   BIGINT NOT NULL REFERENCES products(product_id),
  confidence   NUMERIC(4,3) NOT NULL DEFAULT 1.000,
  created_by   VARCHAR(80),
  created_at   TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE (supplier_id, alias_text)
);

CREATE INDEX IF NOT EXISTS idx_alias_supplier ON product_aliases (supplier_id);

-- Invoice lines
CREATE TABLE IF NOT EXISTS invoice_lines (
  line_id               BIGSERIAL PRIMARY KEY,
  invoice_id            BIGINT NOT NULL REFERENCES invoices(invoice_id) ON DELETE CASCADE,
  line_no               INT NOT NULL,

  supplier_product_code VARCHAR(60),
  internal_product_code VARCHAR(60),
  product_description   VARCHAR(250) NOT NULL,

  product_id            BIGINT REFERENCES products(product_id),

  qty                   NUMERIC(12,3) NOT NULL,
  uom                   VARCHAR(20),
  pack_size             NUMERIC(12,3),

  unit_cost_excl        NUMERIC(12,2) NOT NULL,
  line_total_excl       NUMERIC(12,2) NOT NULL,
  tax_rate              NUMERIC(5,3),
  discount_excl         NUMERIC(12,2) NOT NULL DEFAULT 0,

  selling_price_unit    NUMERIC(12,2),
  last_cost_excl        NUMERIC(12,2),
  expected_qty          NUMERIC(12,3),

  notes                 VARCHAR(300),
  created_at            TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(invoice_id, line_no)
);

CREATE INDEX IF NOT EXISTS idx_lines_invoice ON invoice_lines (invoice_id);
CREATE INDEX IF NOT EXISTS idx_lines_supplier_code ON invoice_lines (supplier_product_code);

-- Validation flags
CREATE TABLE IF NOT EXISTS validation_flags (
  flag_id     BIGSERIAL PRIMARY KEY,
  line_id     BIGINT REFERENCES invoice_lines(line_id) ON DELETE CASCADE,
  invoice_id  BIGINT NOT NULL REFERENCES invoices(invoice_id) ON DELETE CASCADE,
  flag_type   VARCHAR(60) NOT NULL,
  severity    severity_level NOT NULL,
  message     VARCHAR(250) NOT NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_flags_invoice ON validation_flags (invoice_id);
CREATE INDEX IF NOT EXISTS idx_flags_line ON validation_flags (line_id);

-- Helpdesk requests
CREATE TABLE IF NOT EXISTS helpdesk_requests (
  request_id          BIGSERIAL PRIMARY KEY,
  invoice_id          BIGINT NOT NULL REFERENCES invoices(invoice_id) ON DELETE CASCADE,
  helpdesk_ticket_ref VARCHAR(50),
  issue_type          VARCHAR(80) NOT NULL,
  description         VARCHAR(300),
  status              helpdesk_status NOT NULL DEFAULT 'LOGGED',
  logged_at           TIMESTAMP NOT NULL DEFAULT NOW(),
  resolved_at         TIMESTAMP
);

-- Adjustment notes + lines (post-finalisation correction path)
CREATE TABLE IF NOT EXISTS adjustment_notes (
  note_id     BIGSERIAL PRIMARY KEY,
  invoice_id  BIGINT NOT NULL REFERENCES invoices(invoice_id) ON DELETE CASCADE,
  created_by  VARCHAR(80) NOT NULL,
  reason      VARCHAR(250) NOT NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS adjustment_lines (
  adj_line_id    BIGSERIAL PRIMARY KEY,
  note_id        BIGINT NOT NULL REFERENCES adjustment_notes(note_id) ON DELETE CASCADE,
  line_no        INT,
  field_changed  VARCHAR(80) NOT NULL,
  old_value      VARCHAR(120),
  new_value      VARCHAR(120),
  created_at     TIMESTAMP NOT NULL DEFAULT NOW()
);
