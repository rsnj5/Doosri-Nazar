# ADR-0004: DynamoDB Transactional Optimistic Locking for Caregiver Race Prevention

- **Status:** Accepted
- **Date:** 2026-12-18
- **Requirements:** `REQ-09`, `REQ-12`

## Context
Two caregivers in the same household (e.g., Mom and Dad, or parent and grandparent) frequently share care during a fever night and can simultaneously approve and log the same dose. We need atomic double-dose prevention without introducing idle-cost databases (RDS/Aurora/ElastiCache) or VPC NAT Gateways.

## Decision
Use a single **Amazon DynamoDB** table (`MatraGateLedger`, `PAY_PER_REQUEST`, PITR enabled) with a dedicated concurrency-lock item (`SK = STATE#LATEST`) and execute every dose commit as a single `TransactWriteItems` request combining:
1. `Put` on `IDEM#<idempotencyKey>` (`attribute_not_exists(PK)`),
2. Conditional `Update` on `STATE#LATEST` incrementing `version` only when `#v = :expectedVersion AND :nowEpoch - lastDoseEpochSec >= :minLockSeconds`,
3. `Put` on immutable `DOSE#<epochMs>#<doseId>`.

Any concurrent loser catches `TransactionCanceledException` and receives HTTP `409 Conflict` (`DUPLICATE_CAREGIVER_RACE`).

## Consequences
- **Pros:** Linearizable atomic race prevention; zero idle cost; native AWS serverless primitive easily verified under parallel load tests and visible in AWS X-Ray traces.
- **Cons:** Client must pass `expectedVersion` returned from `/v1/evaluate` and refresh the ledger upon receiving `409`.
