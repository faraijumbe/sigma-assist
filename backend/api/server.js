require("dotenv").config();
console.log("DATABASE_URL =", process.env.DATABASE_URL);
const express = require("express");
const cors = require("cors");
const { pool } = require("./db");
const {importInvoice} = require("./imports");
const { validateInvoice } = require("./validate");


const app = express();
app.use(cors());
app.use(express.json());

// ---- Helpers ----
function pad6(n) {
  return String(n).padStart(6, "0");
}

// Generate invoice_ref: SIGA-YYYY-NNNNNN
async function generateInvoiceRef(client) {
  const year = new Date().getFullYear();

  // Use a DB sequence for uniqueness (create once)
  await client.query(`
    DO $$ BEGIN
      CREATE SEQUENCE IF NOT EXISTS siga_invoice_seq;
    END $$;
  `);

  const seqRes = await client.query(`SELECT nextval('siga_invoice_seq') AS n;`);
  const n = seqRes.rows[0].n;

  return `SIGA-${year}-${pad6(n)}`;
}

// ---- Health check ----
app.get("/health", async (_req, res) => {
  try {
    const r = await pool.query("SELECT 1 AS ok");
    res.json({ ok: true, db: r.rows[0].ok });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * POST /invoices
 * Creates an invoice header and auto-generates invoice_ref.
 * Body:
 * {
 *   supplier_id, supplier_name?, supplier_invoice_no?, invoice_type,
 *   store_id, invoice_date, captured_by
 * }
 */
app.post("/invoices", async (req, res) => {
  const {
    supplier_id,
    supplier_name,
    supplier_invoice_no,
    invoice_type,
    store_id,
    invoice_date,
    captured_by,
  } = req.body;

  if (!supplier_id || !invoice_type || !store_id || !invoice_date || !captured_by) {
    return res.status(400).json({ error: "Missing required fields" });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Ensure supplier exists (upsert)
    if (supplier_name) {
      await client.query(
        `INSERT INTO suppliers (supplier_id, supplier_name)
         VALUES ($1, $2)
         ON CONFLICT (supplier_id) DO UPDATE SET supplier_name = EXCLUDED.supplier_name`,
        [supplier_id, supplier_name]
      );
    } else {
      await client.query(
        `INSERT INTO suppliers (supplier_id, supplier_name)
         VALUES ($1, $2)
         ON CONFLICT (supplier_id) DO NOTHING`,
        [supplier_id, "Unknown Supplier"]
      );
    }

    const invoice_ref = await generateInvoiceRef(client);

    const ins = await client.query(
      `INSERT INTO invoices
        (invoice_ref, supplier_invoice_no, invoice_type, supplier_id, store_id, invoice_date, captured_by, status)
       VALUES
        ($1, $2, $3, $4, $5, $6, $7, 'IN_PROGRESS')
       RETURNING invoice_id, invoice_ref, status`,
      [invoice_ref, supplier_invoice_no || null, invoice_type, supplier_id, store_id, invoice_date, captured_by]
    );

    await client.query("COMMIT");
    res.status(201).json(ins.rows[0]);
  } catch (e) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

/**
 * PATCH /invoices/:invoice_ref/marked
 * Enforces your workflow: clerk confirms the ref was written on the invoice.
 * Body: { marked: true }
 */
app.patch("/invoices/:invoice_ref/marked", async (req, res) => {
  const { invoice_ref } = req.params;
  const { marked } = req.body;

  if (marked !== true) {
    return res.status(400).json({ error: "marked must be true" });
  }

  try {
    const upd = await pool.query(
      `UPDATE invoices
       SET marked_on_invoice = TRUE,
           marked_on_invoice_at = NOW(),
           updated_at = NOW()
       WHERE invoice_ref = $1
       RETURNING invoice_ref, marked_on_invoice, marked_on_invoice_at`,
      [invoice_ref]
    );

    if (upd.rowCount === 0) return res.status(404).json({ error: "Invoice not found" });
    res.json(upd.rows[0]);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/**
 * PATCH /invoices/:invoice_ref/ready
 * Only allowed if marked_on_invoice = true
 * Sets status to READY_TO_FINALISE (overlay milestone)
 */
app.patch("/invoices/:invoice_ref/ready", async (req, res) => {
  const { invoice_ref } = req.params;

  try {
    // 1) Find invoice + ensure marked_on_invoice
    const inv = await pool.query(
      `SELECT invoice_id, marked_on_invoice
       FROM invoices
       WHERE invoice_ref = $1`,
      [invoice_ref]
    );

    if (inv.rowCount === 0) return res.status(404).json({ error: "Invoice not found" });

    const { invoice_id, marked_on_invoice } = inv.rows[0];

    if (!marked_on_invoice) {
      return res.status(409).json({ error: "Invoice must be marked_on_invoice before READY_TO_FINALISE" });
    }

    // 2) Check validation flags
    const flagCounts = await pool.query(
      `SELECT severity, COUNT(*)::int AS count
       FROM validation_flags
       WHERE invoice_id = $1
       GROUP BY severity`,
      [invoice_id]
    );

    const counts = { INFO: 0, WARN: 0, ERROR: 0 };
    for (const r of flagCounts.rows) counts[r.severity] = r.count;

    // Blocking errors
    if (counts.ERROR > 0) {
      const blocking = await pool.query(
        `SELECT vf.severity, vf.flag_type, vf.message, il.line_no
         FROM validation_flags vf
         LEFT JOIN invoice_lines il ON il.line_id = vf.line_id
         WHERE vf.invoice_id = $1 AND vf.severity = 'ERROR'
         ORDER BY il.line_no NULLS LAST, vf.flag_type`,
        [invoice_id]
      );

      return res.status(409).json({
        error: "Invoice has blocking validation errors. Fix before ready-to-finalise.",
        counts,
        blocking_errors: blocking.rows,
      });
    }

    // 3) If no errors, mark ready
    const upd = await pool.query(
      `UPDATE invoices
       SET status = 'READY_TO_FINALISE',
           updated_at = NOW()
       WHERE invoice_id = $1
       RETURNING invoice_ref, status`,
      [invoice_id]
    );

    res.json({
      ok: true,
      ...upd.rows[0],
      counts,
      warning: counts.WARN > 0 ? "Invoice has warnings; review recommended." : null,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});


const port = process.env.PORT || 4000;
app.post("/imports/invoice", async (req, res) => {
  const { headerCsv, linesCsv } = req.body;
  if (!headerCsv || !linesCsv) return res.status(400).json({ error: "headerCsv and linesCsv are required" });

  try {
    const result = await importInvoice(headerCsv, linesCsv);
    res.status(201).json({ ok: true, ...result });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

app.post("/invoices/:invoice_ref/validate", async (req, res) => {
  const { invoice_ref } = req.params;
  const result = await validateInvoice(invoice_ref);
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
});

app.get("/invoices/:invoice_ref/flags", async (req, res) => {
  const { invoice_ref } = req.params;

  const inv = await pool.query(`SELECT invoice_id FROM invoices WHERE invoice_ref=$1`, [invoice_ref]);
  if (inv.rowCount === 0) return res.status(404).json({ error: "Invoice not found" });

  const invoice_id = inv.rows[0].invoice_id;

  const flags = await pool.query(
    `SELECT vf.flag_id, vf.severity, vf.flag_type, vf.message, il.line_no
     FROM validation_flags vf
     LEFT JOIN invoice_lines il ON il.line_id = vf.line_id
     WHERE vf.invoice_id = $1
     ORDER BY vf.severity DESC, il.line_no NULLS LAST, vf.flag_type`,
    [invoice_id]
  );

  res.json({ invoice_ref, flags: flags.rows });
});

app.get("/products/search", async (req, res) => {
  const q = (req.query.q || "").toString().trim();
  const supplier_id = (req.query.supplier_id || "").toString().trim();

  if (!q) return res.status(400).json({ error: "q is required" });

  // Simple ILIKE match for MVP (we can improve with trigram later)
  const products = await pool.query(
    `SELECT product_id, internal_product_code, product_name, default_uom, pack_size
     FROM products
     WHERE product_name ILIKE $1 OR internal_product_code ILIKE $1
     ORDER BY product_name
     LIMIT 20`,
    [`%${q}%`]
  );

  // If supplier_id provided, include existing alias hits too
  let aliases = { rows: [] };
  if (supplier_id) {
    aliases = await pool.query(
      `SELECT pa.alias_text, pa.confidence, p.product_id, p.internal_product_code, p.product_name
       FROM product_aliases pa
       JOIN products p ON p.product_id = pa.product_id
       WHERE pa.supplier_id = $1 AND pa.alias_text ILIKE $2
       ORDER BY pa.confidence DESC
       LIMIT 20`,
      [supplier_id, `%${q}%`]
    );
  }

  res.json({ q, supplier_id: supplier_id || null, alias_hits: aliases.rows, products: products.rows });
});

app.post("/aliases", async (req, res) => {
  const { supplier_id, alias_text, product_id, confidence, created_by } = req.body;

  if (!supplier_id || !alias_text || !product_id) {
    return res.status(400).json({ error: "supplier_id, alias_text, product_id are required" });
  }

  const c = confidence == null ? 1.0 : Number(confidence);

  try {
    const r = await pool.query(
      `INSERT INTO product_aliases (supplier_id, alias_text, product_id, confidence, created_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (supplier_id, alias_text)
       DO UPDATE SET product_id = EXCLUDED.product_id, confidence = EXCLUDED.confidence, created_by = EXCLUDED.created_by
       RETURNING alias_id, supplier_id, alias_text, product_id, confidence`,
      [supplier_id, alias_text.trim(), Number(product_id), c, created_by || null]
    );
    res.status(201).json(r.rows[0]);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get("/invoices/:invoice_ref/suggestions", async (req, res) => {
  const { invoice_ref } = req.params;

  const inv = await pool.query(
    `SELECT i.invoice_id, i.supplier_id
     FROM invoices i
     WHERE i.invoice_ref = $1`,
    [invoice_ref]
  );
  if (inv.rowCount === 0) return res.status(404).json({ error: "Invoice not found" });

  const { invoice_id, supplier_id } = inv.rows[0];

  // Find lines missing supplier product code
  const lines = await pool.query(
    `SELECT line_id, line_no, product_description
     FROM invoice_lines
     WHERE invoice_id = $1 AND (supplier_product_code IS NULL OR BTRIM(supplier_product_code) = '')
     ORDER BY line_no`,
    [invoice_id]
  );

  // For each missing-code line, suggest products by name similarity (simple ILIKE for MVP)
  const suggestions = [];
  for (const l of lines.rows) {
    const hits = await pool.query(
      `SELECT product_id, internal_product_code, product_name
       FROM products
       WHERE product_name ILIKE $1
       ORDER BY product_name
       LIMIT 5`,
      [`%${l.product_description.split(" ").slice(0, 2).join(" ")}%`]
    );

    // Also include alias hits if any exist (in case clerk typed a known alias)
    const aliasHits = await pool.query(
      `SELECT pa.alias_text, pa.confidence, p.product_id, p.internal_product_code, p.product_name
       FROM product_aliases pa
       JOIN products p ON p.product_id = pa.product_id
       WHERE pa.supplier_id = $1 AND pa.alias_text ILIKE $2
       ORDER BY pa.confidence DESC
       LIMIT 5`,
      [supplier_id, `%${l.product_description}%`]
    );

    suggestions.push({
      line_no: l.line_no,
      description: l.product_description,
      product_suggestions: hits.rows,
      alias_hits: aliasHits.rows,
    });
  }

  res.json({ invoice_ref, supplier_id, missing_code_lines: lines.rowCount, suggestions });
});


app.post("/invoice-lines/:line_id/link-product", async (req, res) => {
  const { line_id } = req.params;
  const { product_id, internal_product_code } = req.body;

  if (!product_id && !internal_product_code) {
    return res.status(400).json({ error: "Provide product_id or internal_product_code" });
  }

  try {
    // Resolve product_id if only internal_product_code is provided
    let pid = product_id ? Number(product_id) : null;

    if (!pid && internal_product_code) {
      const p = await pool.query(
        `SELECT product_id FROM products WHERE internal_product_code = $1`,
        [internal_product_code]
      );
      if (p.rowCount === 0) return res.status(404).json({ error: "Product not found" });
      pid = Number(p.rows[0].product_id);
    }

    const upd = await pool.query(
      `UPDATE invoice_lines
       SET product_id = $1
       WHERE line_id = $2
       RETURNING line_id, line_no, product_id, product_description`,
      [pid, Number(line_id)]
    );

    if (upd.rowCount === 0) return res.status(404).json({ error: "Invoice line not found" });

    res.json({ ok: true, linked: upd.rows[0] });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post("/invoice-lines/:line_id/save-alias", async (req, res) => {
  const { line_id } = req.params;
  const { alias_text, confidence, created_by } = req.body;

  if (!alias_text) return res.status(400).json({ error: "alias_text is required" });

  try {
    // Find supplier_id + product_id from the line and its invoice
    const r = await pool.query(
      `SELECT il.product_id, i.supplier_id
       FROM invoice_lines il
       JOIN invoices i ON i.invoice_id = il.invoice_id
       WHERE il.line_id = $1`,
      [Number(line_id)]
    );

    if (r.rowCount === 0) return res.status(404).json({ error: "Line not found" });
    const { product_id, supplier_id } = r.rows[0];
    if (!product_id) return res.status(409).json({ error: "Link a product to the line first" });

    const c = confidence == null ? 0.9 : Number(confidence);

    const ins = await pool.query(
      `INSERT INTO product_aliases (supplier_id, alias_text, product_id, confidence, created_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (supplier_id, alias_text)
       DO UPDATE SET product_id = EXCLUDED.product_id, confidence = EXCLUDED.confidence, created_by = EXCLUDED.created_by
       RETURNING alias_id, supplier_id, alias_text, product_id, confidence`,
      [supplier_id, alias_text.trim(), Number(product_id), c, created_by || null]
    );

    res.status(201).json({ ok: true, alias: ins.rows[0] });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get("/invoices/:invoice_ref/lines", async (req, res) => {
  const { invoice_ref } = req.params;

  const inv = await pool.query(`SELECT invoice_id FROM invoices WHERE invoice_ref=$1`, [invoice_ref]);
  if (inv.rowCount === 0) return res.status(404).json({ error: "Invoice not found" });

  const lines = await pool.query(
    `SELECT line_id, line_no, product_description, supplier_product_code, internal_product_code, product_id
     FROM invoice_lines
     WHERE invoice_id = $1
     ORDER BY line_no`,
    [inv.rows[0].invoice_id]
  );

  res.json({ invoice_ref, lines: lines.rows });
});

app.get("/dashboard/summary", async (_req, res) => {
  try {
    const kpisRes = await pool.query(`
      WITH inv AS (
        SELECT invoice_id, invoice_ref, invoice_type, supplier_id, store_id, invoice_date, status
        FROM invoices
      ),
      flags AS (
        SELECT invoice_id,
               SUM(CASE WHEN severity='ERROR' THEN 1 ELSE 0 END)::int AS errors,
               SUM(CASE WHEN severity='WARN'  THEN 1 ELSE 0 END)::int AS warns
        FROM validation_flags
        GROUP BY invoice_id
      )
      SELECT
        (SELECT COUNT(*)::int FROM inv) AS total_invoices,
        (SELECT COUNT(*)::int FROM inv WHERE status='IN_PROGRESS') AS in_progress,
        (SELECT COUNT(*)::int FROM inv WHERE status='READY_TO_FINALISE') AS ready_to_finalise,
        (SELECT COUNT(*)::int FROM inv WHERE status='FINALIZED') AS finalized,
        (SELECT COUNT(*)::int
           FROM inv i LEFT JOIN flags f ON f.invoice_id=i.invoice_id
           WHERE COALESCE(f.errors,0) > 0
        ) AS invoices_with_errors,
        (SELECT COUNT(*)::int
           FROM inv i LEFT JOIN flags f ON f.invoice_id=i.invoice_id
           WHERE COALESCE(f.warns,0) > 0
        ) AS invoices_with_warnings
    `);

    const recentRes = await pool.query(`
      WITH flags AS (
        SELECT invoice_id,
               SUM(CASE WHEN severity='ERROR' THEN 1 ELSE 0 END)::int AS errors,
               SUM(CASE WHEN severity='WARN'  THEN 1 ELSE 0 END)::int AS warns
        FROM validation_flags
        GROUP BY invoice_id
      )
      SELECT
        i.invoice_ref,
        i.invoice_type,
        i.status,
        i.invoice_date,
        i.store_id,
        i.supplier_id,
        s.supplier_name,
        COALESCE(f.errors,0) AS errors,
        COALESCE(f.warns,0) AS warns
      FROM invoices i
      JOIN suppliers s ON s.supplier_id = i.supplier_id
      LEFT JOIN flags f ON f.invoice_id = i.invoice_id
      ORDER BY i.invoice_date DESC, i.invoice_id DESC
      LIMIT 25
    `);

    res.json({
      kpis: kpisRes.rows[0],
      recent: recentRes.rows,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});




app.listen(port, () => console.log(`API running on http://localhost:${port}`));
