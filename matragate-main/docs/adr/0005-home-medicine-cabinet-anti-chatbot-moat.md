# ADR-0005: Shared Home Medicine Cabinet & Proactive Shelf Hazard Detection

- **Status:** Accepted
- **Date:** 2026-12-18
- **Requirements:** `REQ-13`

## Context
A common judge question for any AI consumer safety app is: *"Why wouldn't a parent just snap a photo and ask ChatGPT?"* A stateless chatbot cannot maintain shared multi-caregiver state, remember which medicines are sitting together in a household cabinet, or enforce deterministic shelf-wide conflict alerts.

## Decision
Add a lightweight **Home Medicine Cabinet** to the existing DynamoDB single table (`PK = FAMILY#{familyId}`, `SK = CABINET#{productId}`) with three REST endpoints (`GET / POST /v1/families/{familyId}/cabinet` and `DELETE /v1/families/{familyId}/cabinet/{productId}`). On every read/write, deterministically compute three shelf-level hazards:
1. `CONCENTRATION_MIXUP_RISK`: cabinet contains both paracetamol drops and paracetamol syrup.
2. `HIDDEN_PARACETAMOL_STACKING_RISK`: cabinet contains 2 or more distinct paracetamol-containing products.
3. `UNDER_4_RESTRICTED_ITEM_ON_SHELF`: cabinet contains a CPM+PE FDC product (MoHFW S.O. 4595(E)).

Caregivers can either snap a fresh photo at 2:00 AM or tap a bottle already saved in their Home Medicine Cabinet.

## Consequences
- **Pros:** Directly answers *"Why not ChatGPT?"* with persistent shared household state; zero extra AWS infrastructure (reuses `MatraGateLedger` DynamoDB table); minimal code footprint.
- **Cons:** Caregivers must remove discarded bottles to keep shelf warnings accurate (mitigated with a 1-tap remove action).
