const { pool } = require("./db");

function gpPercent(sellingPriceUnit, unitCostExcl) {
  // GP% = (SP - Cost) / SP * 100
  if (sellingPriceUnit == null || sellingPriceUnit === 0) return null;
  return ((sellingPriceUnit - unitCostExcl) / sellingPriceUnit) * 100;
}

function nearlyEqual(a, b, tolerance = 0.01) {
  return Math.abs(a - b) <= tolerance;
}

function inferredUnitCost(unitCostExcl, packSize) {
  if (packSize == null || packSize <= 1) return null;
  return unitCostExcl / packSize;
}

async function validateInvoice(invoice_ref) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const invRes = await client.query(
      `SELECT invoice_id, invoice_ref
       FROM invoices
       WHERE invoice_ref = $1`,
      [invoice_ref]
    );

    if (invRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return { ok: false, error: "Invoice not found" };
    }

    const invoice_id = invRes.rows[0].invoice_id;

    // Clear existing flags for idempotency
    await client.query(`DELETE FROM validation_flags WHERE invoice_id = $1`, [invoice_id]);

    const linesRes = await client.query(
      `SELECT line_id, line_no, supplier_product_code, product_description,
              qty, uom, pack_size, unit_cost_excl, line_total_excl, discount_excl,
              selling_price_unit
       FROM invoice_lines
       WHERE invoice_id = $1
       ORDER BY line_no`,
      [invoice_id]
    );

    const flags = [];

    for (const l of linesRes.rows) {
      const supplierCodeMissing = !l.supplier_product_code || String(l.supplier_product_code).trim() === "";
      if (supplierCodeMissing) {
        flags.push({
          line_id: l.line_id,
          flag_type: "MISSING_SUPPLIER_CODE",
          severity: "WARN",
          message: `Line ${l.line_no}: Supplier product code is missing (slows product identification and increases duplicate risk).`,
        });
      }

      // Line total mismatch check
      const expectedLineTotal = Number(l.qty) * Number(l.unit_cost_excl) - Number(l.discount_excl || 0);
      const actualLineTotal = Number(l.line_total_excl);

      if (!nearlyEqual(expectedLineTotal, actualLineTotal, 0.05)) {
        flags.push({
          line_id: l.line_id,
          flag_type: "LINE_TOTAL_MISMATCH",
          severity: "ERROR",
          message: `Line ${l.line_no}: Expected line_total_excl ${expectedLineTotal.toFixed(2)} but got ${actualLineTotal.toFixed(2)}.`,
        });
      }


     // GP validation with pack/unit inference
        if (l.selling_price_unit != null) {
        const sp = Number(l.selling_price_unit);
        const cost = Number(l.unit_cost_excl);
        const packSize = l.pack_size == null ? null : Number(l.pack_size);
        const uom = (l.uom || "").toUpperCase();

        // 1) raw GP using given cost
        const gpRaw = gpPercent(sp, cost);

        // 2) inferred GP assuming cost is per CASE/PACK and SP is per UNIT
        const unitCostInferred = inferredUnitCost(cost, packSize);
        const gpInferred = unitCostInferred != null ? gpPercent(sp, unitCostInferred) : null;

        // If raw GP is extreme BUT inferred GP becomes reasonable, we explain the likely mismatch
        const rawExtreme = gpRaw != null && (gpRaw < -70 || gpRaw > 70);
        const inferredReasonable = gpInferred != null && gpInferred >= -70 && gpInferred <= 70;

        const looksLikeCaseContext = (uom === "CASE" || uom === "PACK") && packSize != null && packSize > 1;

        if (rawExtreme && inferredReasonable && looksLikeCaseContext) {
            flags.push({
            line_id: l.line_id,
            flag_type: "POSSIBLE_CASE_COST",
            severity: "WARN",
            message: `Line ${l.line_no}: GP% looks extreme (${gpRaw.toFixed(2)}%), but becomes ${gpInferred.toFixed(2)}% if cost is treated as per ${uom} and divided by pack_size=${packSize}. Likely pack/unit capture mismatch.`,
            });
        } else if (rawExtreme) {
            flags.push({
            line_id: l.line_id,
            flag_type: "GP_OUT_OF_RANGE",
            severity: "WARN",
            message: `Line ${l.line_no}: GP% is ${gpRaw.toFixed(2)}% (outside -70% to +70%). Potential quantity, price, discount, or pack/unit capture issue.`,
            });
        }
        }



      // Pack/unit risk heuristics
      const uom = (l.uom || "").toUpperCase();
      const packSize = l.pack_size == null ? null : Number(l.pack_size);

      if ((uom === "CASE" || uom === "PACK") && (packSize == null || packSize === 0)) {
        flags.push({
          line_id: l.line_id,
          flag_type: "PACK_UNIT_RISK",
          severity: "WARN",
          message: `Line ${l.line_no}: UOM is ${uom} but pack_size is missing. Pack/unit ambiguity can cause GP and stocktake errors.`,
        });
      }

      if (packSize != null && packSize > 1 && uom === "UNIT") {
        flags.push({
          line_id: l.line_id,
          flag_type: "PACK_UNIT_RISK",
          severity: "WARN",
          message: `Line ${l.line_no}: pack_size=${packSize} but UOM is UNIT. Verify whether cost is per pack or per unit.`,
        });
      }
    }

    // Insert flags
    for (const f of flags) {
      await client.query(
        `INSERT INTO validation_flags (line_id, invoice_id, flag_type, severity, message)
         VALUES ($1, $2, $3, $4, $5)`,
        [f.line_id, invoice_id, f.flag_type, f.severity, f.message]
      );
    }

    await client.query("COMMIT");

    return {
      ok: true,
      invoice_ref,
      invoice_id,
      lines_checked: linesRes.rowCount,
      flags_created: flags.length,
    };
  } catch (e) {
    await client.query("ROLLBACK");
    return { ok: false, error: e.message };
  } finally {
    client.release();
  }
}

module.exports = { validateInvoice };
