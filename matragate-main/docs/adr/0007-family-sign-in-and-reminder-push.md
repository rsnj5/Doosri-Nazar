# ADR-0007: Family Sign-In and Reminder Push Notifications

- **Status:** Accepted
- **Date:** 2026-12-19
- **Requirements:** `REQ-15`, `REQ-16`

## Context
Two parents share one child's dose log. Before this change, anyone who had (or guessed) a `?family=` link could read and write that family's log, and a next-dose reminder only appeared if the app was open. MATRAGATE is a double-check tool, not a dosing advisor: these features must keep records separate and remind, never recommend.

## Decision
1. **Sign-in with Amazon Cognito (email + password).** The HTTP API's JWT authorizer protects every route except the public health check and catalog. The Lambda also checks a `FAMILY#…/MEMBER#…` item on every family-scoped request, including `familyId` inside `/v1/evaluate` and `/v1/doses/commit` bodies, so a valid token for one family cannot touch another.
2. **Server-generated family ids and one-time invites.** `POST /v1/families` makes the id. The partner joins with a random 10-character code that expires in 48 hours; the invite is deleted in the same DynamoDB transaction that adds the member, so it works once.
3. **Reminder push via EventBridge Scheduler + Web Push.** Each reminder gets a one-time `at()` schedule (deleted after it runs) that can invoke only the push sender Lambda. The sender re-reads the reminder and sends nothing if it was already marked. Payloads are encrypted per phone (`aes128gcm`) and signed with a VAPID key kept in an SSM SecureString the operator creates.
4. **Partner notified of each logged dose.** After a successful commit the API invokes the same sender asynchronously; it re-reads the dose and notifies the family's phones except those of the parent who logged it.
5. **No new safety logic.** Notifications say only that a reminder is due and that the app checks the dose again. Giving a dose still goes through Cedar and the PK engine.

## Consequences (Pros / Cons / Mitigations)
- **Pro:** Families' records cannot mix; the partner joins without typing ids; reminders reach a closed app on both phones; no always-on servers (Scheduler, Lambda, DynamoDB are pay-per-use).
- **Con:** iPhone delivers Web Push only to a PWA added to the Home Screen (iOS 16.4+). **Mitigation:** the app explains this; in-app reminders still work.
- **Con:** Push delivery is best effort (phone offline, battery saver). **Mitigation:** 30-minute TTL so stale reminders are dropped; the reminder stays visible in the app; the minimum-gap rule does not depend on the notification.
- **Con:** The offline demo has no sign-in. **Mitigation:** it says the `?family=` link is not protected, and the deployed stack always requires sign-in.
