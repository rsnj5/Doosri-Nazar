# ADR-0006: Identification Sources: Label, Cabinet, and Parent-Confirmed Composition

- **Status:** Accepted
- **Date:** 2026-12-19
- **Requirements:** `REQ-07`, `REQ-13`, `REQ-14`

## Context
ADR-0002 made the label gate fail closed: a scissor-cut strip with no readable strength is refused. That is safe, but at 2 AM it leaves the parent with nothing to do. Parents usually know which strip it is ("it's the Dolo from the box"), and the family cabinet often already holds that product, verified when the box was scanned.

## Decision
A dose can be evaluated from one of three identification sources, and every verdict says which one was used:

1. **`label` — "Verified from label".** Textract and Nova agree on salt and strength, line by line (ADR-0002, REQ-07).
2. **`cabinet` — "Matched to your cabinet".** The parent taps an item in the family cabinet. The composition comes from that item. If the item was added manually, the verdict also says "added manually, not verified from label".
3. **`parent_confirmed` — "Confirmed by you".** The label failed, the parent picks a product from a short list (cabinet first, then a spelling-tolerant catalog search where typed numbers must match exactly) and confirms "Dolo 650: Paracetamol 650 mg per tablet. Is this right?". Only then is the curated catalog composition used.

Rules that do not change:
- An unidentified medicine is never evaluated. "Not sure" asks for a photo of the back of the strip or the box.
- The Cedar policies, the PK engine and every forbid rule apply unchanged to all three sources. A confirmed Dolo 650 split for a toddler is still denied.
- A cabinet item is stored as `label` only through a server-signed, family-bound `cabinetToken` issued after a verified scan. Client-supplied compositions are always stored as `manual`.

## Consequences
- **Pros:** The cut-strip case ends in a checked answer instead of a dead end. Parents see exactly what the answer rests on.
- **Cons:** This widens the trust boundary. With `cabinet` (manual) and `parent_confirmed`, the composition is the parent's word plus the curated catalog, not OCR. A parent who confirms the wrong product gets a check of the wrong product.
- **Mitigations:** The verdict badge names the source. Catalog search refuses strength mismatches ("dolo 650" never returns Dolo 500). The confirmation shows the full composition. The catalog stays small and curated; widening it needs pharmacist review.
