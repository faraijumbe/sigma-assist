const { parse } = require("csv-parse/sync");
const { z } = require("zod");
const { pool } = require("./db");

// ---------- CSV helpers ----------
function csvToRows(csvText) {
  return parse(csvText, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
  });
}

const HeaderSchema = z.object({
  invoice_ref: z.string().min(1),
  supplier_invoice_no: z.string().optional().nullable(),
  invoice_type: z.enum(["DC", "DROPSHIP", "DIRECT"]),
  supplier_id: z.string().min(1),
  supplier_name: z.string().min(1),
  store_id: z.string().min(1),
  invoice_date: z.string().min(1),
  currency: z.string().default("ZAR"),
  total_excl: z.string().default("0"),
  total_tax: z.string().default("0"),
  total_incl: z.string().default("0"),
  captured_by: z.string().min(1),
  status: z.string().optional().default("IN_PROGRESS"),
  source_system: z.string().optional().default("SIGMA"),
  sigma_order_ref: z.string().optional().nullable(),
  helpdesk_ticket_ref: z.string().optional().nullable(),
  marked_on_invoice: z.string().optional().default("true"),
  marked_on_invoice_at: z.string().optional().nullable(),
});

function toBool(v) {
  if (v == null) return false;
  return String(v).toLowerCase() === "true" || String(v) === "1" || String(v).toLowerCase() === "yes";
}

function toNum(v) {
  if (v == null || v === "") return null;
  return Number(v);
}

async function upsertSupplier(client, supplier_id, supplier_name) {
  await client.query(
    `INSERT INTO suppliers (supplier_id, supplier_name)
     VALUES ($1, $2)
     ON CONFLICT (supplier_id) DO UPDATE SET supplier_name = EXCLUDED.supplier_name`,
    [supplier_id, supplier_name]
  );
}

// ---------- Main import ----------
async function importInvoice(headerCsv, linesCsv) {
  const headerRows = csvToRows(headerCsv);
  if (headerRows.length !== 1) {
    throw new Error("invoice_header.csv must contain exactly 1 row for this endpoint.");
  }
  const header = HeaderSchema.parse(headerRows[0]);

  const lines = csvToRows(linesCsv);
  if (lines.length < 1) throw new Error("invoice_lines.csv must contain at least 1 row.");

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    await upsertSupplier(client, header.supplier_id, header.supplier_name);

    // Upsert invoice header by invoice_ref (since imports may be re-run)
    const invRes = await client.query(
      `INSERT INTO invoices (
        invoice_ref, supplier_invoice_no, invoice_type, supplier_id, store_id, invoice_date, currency,
        total_excl, total_tax, total_incl, captured_by, status, source_system, sigma_order_ref, helpdesk_ticket_ref,
        marked_on_invoice, marked_on_invoice_at
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
      ON CONFLICT (invoice_ref) DO UPDATE SET
        supplier_invoice_no=EXCLUDED.supplier_invoice_no,
        invoice_type=EXCLUDED.invoice_type,
        supplier_id=EXCLUDED.supplier_id,
        store_id=EXCLUDED.store_id,
        invoice_date=EXCLUDED.invoice_date,
        currency=EXCLUDED.currency,
        total_excl=EXCLUDED.total_excl,
        total_tax=EXCLUDED.total_tax,
        total_incl=EXCLUDED.total_incl,
        captured_by=EXCLUDED.captured_by,
        status=EXCLUDED.status,
        source_system=EXCLUDED.source_system,
        sigma_order_ref=EXCLUDED.sigma_order_ref,
        helpdesk_ticket_ref=EXCLUDED.helpdesk_ticket_ref,
        marked_on_invoice=EXCLUDED.marked_on_invoice,
        marked_on_invoice_at=EXCLUDED.marked_on_invoice_at,
        updated_at=NOW()
      RETURNING invoice_id, invoice_ref`,
      [
        header.invoice_ref,
        header.supplier_invoice_no || null,
        header.invoice_type,
        header.supplier_id,
        header.store_id,
        header.invoice_date,
        header.currency || "ZAR",
        Number(header.total_excl || 0),
        Number(header.total_tax || 0),
        Number(header.total_incl || 0),
        header.captured_by,
        header.status || "IN_PROGRESS",
        header.source_system || "SIGMA",
        header.sigma_order_ref || null,
        header.helpdesk_ticket_ref || null,
        toBool(header.marked_on_invoice),
        header.marked_on_invoice_at ? new Date(header.marked_on_invoice_at) : null,
      ]
    );

    const invoice_id = invRes.rows[0].invoice_id;

    // Insert lines (upsert by invoice_id + line_no)
    for (const row of lines) {
      await client.query(
        `INSERT INTO invoice_lines (
          invoice_id, line_no, supplier_product_code, internal_product_code, product_description,
          qty, uom, pack_size, unit_cost_excl, line_total_excl, tax_rate, discount_excl, selling_price_unit,
          last_cost_excl, expected_qty, notes
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
        ON CONFLICT (invoice_id, line_no) DO UPDATE SET
          supplier_product_code=EXCLUDED.supplier_product_code,
          internal_product_code=EXCLUDED.internal_product_code,
          product_description=EXCLUDED.product_description,
          qty=EXCLUDED.qty,
          uom=EXCLUDED.uom,
          pack_size=EXCLUDED.pack_size,
          unit_cost_excl=EXCLUDED.unit_cost_excl,
          line_total_excl=EXCLUDED.line_total_excl,
          tax_rate=EXCLUDED.tax_rate,
          discount_excl=EXCLUDED.discount_excl,
          selling_price_unit=EXCLUDED.selling_price_unit,
          last_cost_excl=EXCLUDED.last_cost_excl,
          expected_qty=EXCLUDED.expected_qty,
          notes=EXCLUDED.notes`,
        [
          invoice_id,
          Number(row.line_no),
          row.supplier_product_code || null,
          row.internal_product_code || null,
          row.product_description,
          Number(row.qty),
          row.uom || null,
          toNum(row.pack_size),
          Number(row.unit_cost_excl),
          Number(row.line_total_excl),
          toNum(row.tax_rate),
          Number(row.discount_excl || 0),
          toNum(row.selling_price_unit),
          toNum(row.last_cost_excl),
          toNum(row.expected_qty),
          row.notes || null,
        ]
      );
    }

    await client.query("COMMIT");
    return { invoice_ref: invRes.rows[0].invoice_ref, lines_imported: lines.length };
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

module.exports = { importInvoice };
