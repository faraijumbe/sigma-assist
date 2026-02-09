# SIGMA Assist – Demo Walkthrough

## Context
SIGMA Assist is a validation and learning overlay designed to reduce invoice capturing errors
in SPAR retail environments using the legacy SIGMA system.

The tool focuses on:
- Preventing GP errors
- Reducing pack/unit confusion
- Improving product identification
- Learning supplier-specific aliases over time

---

## Demo Steps

1. Load invoice `SIGA-2026-000241`
2. Click **Validate**
   - Observe GP warnings caused by case vs unit mismatch
   - System explains inferred unit cost
3. Review validation flags
4. Click **Ready to finalise**
   - Invoice allowed through with warnings (no blocking errors)
5. Load invoice `SIGA-2026-000244`
   - Supplier product codes missing
6. Review **Suggestions**
   - System suggests correct products
   - Alias hits appear from previous learning
7. Save alias
   - System learns and improves future matches

---

## Why This Matters

These issues previously caused:
- Hours of manual re-capturing
- Incorrect GP and stocktakes
- Duplicate product creation
- Dependency on DC or Helpdesk

SIGMA Assist introduces explainable, rule-based validation without
changing the underlying SIGMA system.
