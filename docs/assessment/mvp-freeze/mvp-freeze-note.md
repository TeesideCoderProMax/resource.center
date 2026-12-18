# MVP Freeze Note — Campus Device Loan System (Resource Center)

**Module:** CIS3039-N Cloud Native DevOps | **Author:** Afonso Caboz | **Date:** 18 December 2026  
**Repository:** `github.com/TeesideCoderProMax/resource.center` (`main` @ `cdffadb`) | **Live Production:** `maistempo.me` & `api.maistempo.me` | **Presentation:** 14 January 2027

This note freezes the exact scope of the Campus Device Loan System for Stage 4 draft media/report work, the Stage 5 ICA submission ZIP, and the 14 January oral walkthrough. All ambiguous "maybe" items are resolved below as either frozen in the current MVP or explicitly cut.

## 1. Frozen MVP (Demo Media & ICA ZIP Scope)

| Area | Frozen Journeys & Capabilities (Implemented & Verified) |
| --- | --- |
| **R1 — Public Catalogue & Live Availability** *(Visitor)* | Unauthenticated browsing, search, and filtering of 36 seeded campus device models (80 units, 3–6 ordered technical specs each, local WebP imagery + `/image-credits`) with live stock counts and real-time date-range availability checks (`/`, `/devices/[id]`). |
| **R2 — Authenticated Reservation, Scheduling & Waitlist** *(Student)* | Auth0 OIDC/PKCE sign-in (branded light-mode Universal Login + Google OAuth, automatic `Student` role assignment via Post-Login Action) through the Next.js 16 BFF (encrypted `HttpOnly` cookies, zero tokens in browser scripts). Reserve 1–2 whole days immediately or via future-date calendar scheduling (`0005_scheduled_reservations.sql`, `/bag`, `/reservations`), or join/leave a per-model waitlist when stock is unavailable. |
| **R3 — Staff Operations, Inventory & Role Management** *(Staff)* | Backend-enforced RS256 JWT RBAC (deterministic `403 Forbidden` for students). Staff Dashboard (`/staff`, `/staff/dashboard`) to record physical collection and return with authoritative timestamps; Staff Inventory (`/staff/inventory`) to create, edit, and retire models/units; Staff Users (`/staff/users`) to promote/demote `Staff` roles via least-privilege Auth0 Management API. |
| **R4 — Concurrency-Safe Allocation & Atomic Outbox** *(Invariant)* | Private Azure PostgreSQL (`migrations 0001–0006` + idempotent `demo_seed.sql`), row-locked last-unit contention (single winner), overlap prevention, and single-transaction commits of loan state and outbox events (12/12 real TLS PostgreSQL tests passing in CI). |
| **R5 — Async Branded Email Notifications & Recovery** *(Invariant)* | Loan-owned Outbox Publisher cron job → Azure Service Bus (`PeekLock` + DLQ) → independent Notifications Worker (`min=1, max=1`) + serverless Azure Cosmos DB (ETag concurrency, `eventId` deduplication, bounded retries). Live **Resend** delivery with 5 light-brand React Email templates (`emails/`): reservation confirmation, collection confirmation, return confirmation, waitlist availability fan-out, and scheduled overdue reminders (`0006_overdue_reminders.sql`). |
| **Cloud Platform, Security & CI/CD** | Single live Azure Production environment (`spaincentral`, Container Apps with custom domains `maistempo.me` / `api.maistempo.me` + Managed TLS, 4 Entra Managed Identities, Key Vault secrets), Terraform IaC (`bootstrap`, `platform`, `workloads`), GitHub Actions CI + fail-closed `Deploy Production` (immutable ACR digests, `make image-test`, drain-migrate-seed-activate via `release.py`). |

## 2. Deferred or Cut Items (Explicitly Out of January Scope)

| Item | Decision | Rationale |
| --- | --- | --- |
| **Separate Live Azure Test & Staging Environments** | **Cut** | Azure for Students enforces a hard subscription cap of 1 Container Apps Environment (`MaxNumberOfGlobalEnvironmentsInSubExceeded`). Gated promotion is preserved via `main`-only policy, automated CI/`image-test` gates, and required-reviewer approval on `production`. |
| **Extended Operational Workflows** *(smart lockers, multi-step approvals, overdue fines, peer transfers)* | **Deferred** | Adds hardware, financial, and workflow complexity without strengthening core CIS3039-N cloud-native invariants (concurrency, async messaging, RBAC, IaC, CI/CD). |
| **Distributed ACID / Exactly-Once Email Delivery** | **Cut by design** | Cross-service coordination intentionally uses at-least-once Service Bus delivery + Cosmos DB `eventId` deduplication; no two-phase commit across PostgreSQL and Cosmos DB. |
| **New Domain or UI Features Post-Freeze** | **Frozen** | No new features after 18 December; remaining time is reserved strictly for gap closure, media capture, final report, and 14 January walkthrough preparation. |

## 3. Gap List & Mitigations for January Submission

| Known Incomplete Item | Mitigation Plan Before Stage 4 / Stage 5 |
| --- | --- |
| **Uncommitted Terraform replica diff & `WORKLOADS_TFVARS` drift** — Local `infra/workloads/main.tf` (`loan-api` `min=1, max=2`; `notifications` `min=1, max=1`) is uncommitted, and GitHub `WORKLOADS_TFVARS` still sets `email_delivery_mode = "fake"` (reverting live Resend on deploy). | Commit `infra/workloads/main.tf`, update `WORKLOADS_TFVARS` to `email_delivery_mode = "resend"`, run `Deploy Production`, and tag `mvp-freeze` on `main` before recording media. |
| **GitHub reviewer gate & branch protection proof** — `Required reviewers` + `Prevent self-review` on `production` and `main` protection have not yet been captured in a blocked→approved run. | Enable protection rules in GitHub Settings, trigger one gated `Deploy Production` run, and archive the blocked→approved screenshots for Stage 4/5. |
| **Stale `service-checks.yml` workflow** — `.github/workflows/service-checks.yml` still targets the retired `test` environment on `qa`. | Retarget workflow to `production` / `main` and execute once to archive live Cosmos DB ETag conflict proof (no email sent). |
| **Live telemetry, resilience & RBAC media capture** — Automated CI tests and live Resend delivery are verified, but formal Stage 4/5 clips/screenshots (end-to-end correlation ID trace across Web → Loan API → Publisher → Worker, bounded load/scale-out probe, outage/backlog drain, and live Student→Staff `403` walkthrough) are not yet packaged. | Execute the capture checklist against `maistempo.me` (20–30 s H.264 clips, <5 min total) and package the final ZIP using `scripts/package-submission.py`. |
| **Open tutor policy confirmations** — Student email retention duration in Cosmos DB and reservation-vs-collection start of the 2-day window await final tutor confirmation. | Document frozen defaults transparently in the final report (2-day max from reservation/scheduled start; redacted emails in logs) and adjust only if directed. |

## 4. Stage 2 Plan Baseline Confirmation

The **Stage 2 MVP Development Plan remains the architectural and functional baseline** (R1–R5, Rust/Tokio/Axum + Next.js BFF, strict Loan PostgreSQL / Notifications Cosmos DB isolation, transactional outbox + Service Bus, Auth0 + backend RBAC). Three bounded, justified operational revisions were absorbed since Stage 2 without altering any Stage 1–2 architectural invariant:

1. **Single live `production` environment (`spaincentral`)** with serverless Cosmos DB and custom domains (`maistempo.me`, `api.maistempo.me`) to comply with Azure for Students' 1-environment quota and eliminate idle RU/s cost.
2. **Completed high-value MVP capabilities** now frozen in scope: Staff Inventory CRUD (`77654f1`, `d7583dc`), Staff Panel User/Role Management (`4c219a9`), future-date calendar scheduling (`0005_scheduled_reservations.sql`), and live Resend branded React Emails (`39a099f`, 5 templates including reservation confirmation and overdue reminders).
3. **Warm backend replicas** (`loan-api` `min=1, max=2`; `notifications` `min=1, max=1`) to eliminate cold-start delays during live demo and email delivery, while keeping `web` at `min=0, max=3` for cost efficiency.
