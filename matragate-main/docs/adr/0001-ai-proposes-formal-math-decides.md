# ADR-0001: AI Proposes, Formal Math Decides (Fixed-Point PK + Cedar + SymCC)

- **Status:** Accepted
- **Date:** 2026-12-18
- **Requirements:** `REQ-01`, `REQ-02`, `REQ-03`, `REQ-04`, `REQ-05`, `REQ-06`, `REQ-08`

## Context
Pediatric dosing safety cannot rely on LLM prompt instructions ("please refuse if dose > 15 mg/kg"). LLMs hallucinate arithmetic, suffer prompt drift, and provide zero formal guarantee that a safety rule cannot be accidentally bypassed by a policy edit. At the same time, AWS Cedar evaluates 64-bit signed integers (`Long`) and booleans rather than IEEE-754 floating-point arithmetic.

## Decision
1. Strictly decouple perception from authorization:
   - **Bedrock Nova + Textract** only propose structured bottle/ingredient candidates.
   - **`packages/pk-engine`** computes deterministic fixed-point integer values (`mg_per_kg_x100` using fail-safe `ceil` rounding; `hours_since_last_x10` using fail-safe `floor` rounding).
   - **`packages/cedar-verifier`** evaluates default-deny + `forbid` Cedar policies over the typed `DoseCheckContext`.
   - **Rust `cedar-policy-symcc`** compiles the Cedar schema and policies to SMT in CI and proves 8 safety and non-vacuity theorems (`T1`–`T8`) with zero counterexamples.

## Consequences
- **Pros:** Policy logic is mathematically verified on every commit; zero floating-point rounding drift across Python/TS/Rust; strong Amazon SDE / AWS Strands engineering signal.
- **Cons:** Adds a Rust build step in CI for `symcc-proofs`; requires scaling conventions (`x100`, `x10`) to stay synchronized via `specs/validate_specs.py`.
- **Honest Boundary Mitigation:** Formal proofs cover the Cedar decision layer over typed context inputs, *not* camera/OCR physics. Perception uncertainty is explicitly guarded by ADR-0002.
