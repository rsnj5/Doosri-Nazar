# ADR-0002: Composition-First Generic Salt Reading & Fail-Closed Dual-OCR Gate

- **Status:** Accepted
- **Date:** 2026-12-18
- **Requirements:** `REQ-05`, `REQ-07`

## Context
Two realities make brand-name SKU lookup unsafe in India:
1. **100,000+ local generic brands & multi-variant names:** There is no clean, authoritative real-time API covering every Indian OTC brand, and even major household brands (Calpol, Sinarest, Crocin, Alex) ship 4–6 sub-variants with different concentrations that companies periodically reformulate.
2. **Scissor-cut blister strips & foil glare:** Neighborhood chemists routinely snip 2–4 tablets off foil blister strips, clipping off brand name, mg strength, composition, or expiry. Single-pass multimodal LLMs frequently hallucinate missing strengths from partial packaging colors.

Under Indian Drugs & Cosmetics labeling rules, however, every intact bottle/box prints its **generic Indian Pharmacopoeia (IP) salt composition** (`"Each ml contains..."` / `"Each 5 ml contains..."` / `"Each tablet contains..."`).

## Decision
Adopt a **3-tier Composition-First hierarchy**:
1. **Primary Truth — Printed Generic Salt Composition:** Run **Amazon Textract (`DetectDocumentText`)** and **Amazon Bedrock Nova** in parallel to extract active generic salts and numeric strengths directly from the bottle/strip, normalizing synonyms via `saltAliases` (~13–20 canonical pediatric winter molecules) so *any* local Indian generic works even if the brand name is unseen.
2. **Secondary Cross-Check — Curated Top-20 OTC Catalog:** Use `catalog.v1.json` strictly to cross-check high-risk household variants and populate quick-add cabinet entries. Printed composition always wins; on discrepancy, select the higher (more conservative) concentration.
3. **Fail-Closed Gate:** Set `label_verified = true` **only** when `label_completeness` is `"complete"` or `"clipped"`, `confidence_pct >= 70`, AND Textract raw OCR tokens corroborate both canonical salt(s) and numeric strength(s). (Amended: a partly cut photo still counts when every salt and its mg are printed and read by both readers; real phone photos rarely reached 85%.) Strips cut through the salt or strength, or glare that hides them, set `label_verified = false`, triggering Cedar's formally verified `forbid_unverified_or_clipped_label` (`DENY: UNVERIFIABLE_LABEL`).

## Consequences
- **Pros:** Works across all Indian local & national brands without a brittle 100k-brand database; eliminates silent LLM hallucination on cut blister strips; turns foil glare into a demonstrable fail-closed safety feature.
- **Cons:** Requires caregivers to photograph the composition side of the bottle/box (clear 1-line prompt in the PWA camera UI); slightly higher false-refusal rate on blurry photos (intentional safety trade-off).
