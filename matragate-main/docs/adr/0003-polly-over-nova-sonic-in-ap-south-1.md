# ADR-0003: Amazon Polly over Nova Sonic for Bilingual Voice in `ap-south-1`

- **Status:** Accepted
- **Date:** 2026-12-18
- **Requirements:** `REQ-11`, `REQ-12`

## Context
At 2:00 AM, a stressed parent holding a sick toddler needs calm spoken feedback in Hindi or English without reading dense tables. We evaluated Amazon Nova Sonic (speech-to-speech) versus Amazon Polly (`hi-IN` / `en-IN` neural voices).

## Decision
Use **Amazon Polly** (`Aditi` / `Kajal` neural voices) in `ap-south-1` to synthesize deterministic verdict explanations generated from structured PK/Cedar results.

## Consequences
- **Pros:** Native in-region `ap-south-1` low latency; zero cross-region WebSocket complexity; deterministic phrasing (voice audio cannot contradict the Cedar verdict or invent medical advice); negligible cost.
- **Cons:** One-way spoken readout rather than bidirectional voice conversation (acceptable because camera capture + numeric dose input is faster and less error-prone than voice-dictating decimal weights/volumes at 2 AM).
