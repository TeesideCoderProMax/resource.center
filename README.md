<p align="left">
  <img src="frontend/public/brand/logo.png" alt="Campus Device Hub — Resource Center" width="380" />
</p>

# Campus Device Loan System — Resource Center

An academic cloud-native equipment lending platform (**Campus Device Hub** / **Resource Center**) built for **CIS3039-N Cloud Native DevOps** by Afonso Caboz. Visitors browse a campus device catalogue without signing in, students reserve equipment and join waitlists for out-of-stock models, and staff manage collections, returns, inventory, and roles through a role-protected administration panel.

- **Module:** CIS3039-N — Cloud Native DevOps
- **Author:** Afonso Caboz *(student user ID is supplied at submission packaging time via `scripts/package-submission.py`; not hardcoded in this repository README)*
- **Live Production:** [`https://maistempo.me`](https://maistempo.me) (Web) · [`https://api.maistempo.me`](https://api.maistempo.me) (Loan API)
- **Status snapshot:** Updated `2026-12-24` (Production verified ready on commit `18fcc88`; see [Academic Documentation and Status](#academic-documentation-and-status) for verified vs. remaining assessment items)

## Index

- [Project Overview](#project-overview)
- [Architecture Walkthrough](#architecture-walkthrough)
  - [System Context and User Roles](#system-context-and-user-roles)
  - [Containers and Service Ownership](#containers-and-service-ownership)
  - [Clean Architecture Inside Each Service](#clean-architecture-inside-each-service)
  - [End-to-End Request and Event Flows](#end-to-end-request-and-event-flows)
  - [Data Consistency, Concurrency, and Recovery](#data-consistency-concurrency-and-recovery)
  - [Security and Identity](#security-and-identity)
  - [Cloud Deployment, Scaling, and Observability](#cloud-deployment-scaling-and-observability)
- [Technology Stack](#technology-stack)
- [Repository Layout](#repository-layout)
- [Local Development and Verification](#local-development-and-verification)
- [CI/CD and Release Pipeline](#cicd-and-release-pipeline)
- [Academic Documentation and Status](#academic-documentation-and-status)
- [AI Tools Used](#ai-tools-used)

## Project Overview

- **Catalogue (`/` · `/devices/[id]` · `/image-credits`):** Public browsing, search, and filtering across **36 campus device models** (**80 physical units** in 8 categories: Accessory, Audio, Camera, Camera accessory, Lab equipment, Laptop, Presentation, and Tablet), with structured technical specifications, local WebP imagery, image attribution, and live date-range availability checks.
- **Student Borrowing (`/bag` · `/reservations`):** Authenticated reservation for **1–2 whole days** (immediate or future-date scheduled start via migration `0005_scheduled_reservations.sql`), a browser-side multi-item loan bag, active and past loan tracking, and per-model waitlist subscriptions when stock is unavailable.
- **Staff Operations (`/staff` · `/staff/dashboard` · `/staff/inventory` · `/staff/users`):** Role-protected desk for recording physical collection and return with authoritative timestamps, overdue visibility, model/unit CRUD and CSV export, and `Staff` role promotion/demotion via the Auth0 Management API v2.
- **Asynchronous Notifications:** Five branded React Email HTML templates compiled from `emails/` into `backend/crates/notifications-worker/templates/`: reservation confirmation, collection confirmation, return confirmation, waitlist availability alert, and scheduled overdue reminders (`0006_overdue_reminders.sql`).

## Architecture Walkthrough

The design is governed by four Architecture Decision Records — [ADR 0001](docs/architecture/adr/0001-azure-foundation.md) (Azure foundation), [ADR 0002](docs/architecture/adr/0002-rust-backend.md) (Rust backend), [ADR 0003](docs/architecture/adr/0003-phase2-workloads-and-ingress.md) (Container Apps workloads and managed HTTPS ingress), and [ADR 0004](docs/architecture/adr/0004-backend-use-cases-and-recovery.md) (use cases, transactions, and recovery) — alongside the [baseline architecture handoff](docs/architecture/2026-10-25-resource-center-handoff.md) and editable C4 diagram source ([`resource-center-c4.drawio`](docs/architecture/diagrams/resource-center-c4.drawio)).

### System Context and User Roles

![C4 System Context Diagram](docs/architecture/diagrams/1-context.png)

Three actors interact with the system over HTTPS, supported by two external SaaS dependencies:

- **Visitor:** Unauthenticated user browsing device models, specifications, and live availability counts.
- **Student:** Authenticated borrower reserving devices for 1–2 day windows, tracking loans, and subscribing to waitlist alerts.
- **Staff:** Authenticated operator recording collections and returns, maintaining inventory models/units, and managing `Staff` role assignments.
- **Auth0 (External):** Handles OIDC Authorization Code + PKCE sign-in, issues RS256 JWTs carrying role claims, publishes JWKS signing keys, and backs staff user/role management.
- **Resend (External):** Dispatches transactional HTML emails when live delivery is enabled (API key stored in Azure Key Vault).

### Containers and Service Ownership

![C4 Container Diagram](docs/architecture/diagrams/2-container.png)

| Container | Runtime and Path | Responsibilities | Exclusive Data Ownership |
| --- | --- | --- | --- |
| **Web Frontend** | Next.js 16 App Router BFF (`frontend/`) | Server-rendered UI, encrypted `HttpOnly` Auth0 session management, allow-listed `/api/loan/*` proxy with bearer JWT forwarding and `Origin` checks, and `/api/staff/users/*` endpoints | Browser session cookie only (no business database) |
| **Loan API** | Rust / Tokio / Axum (`backend/crates/loan-service`, `loan-service api`) | Public catalogue, live date-range availability, future-date overlap and overdue-unit blocking, reservations, collections, returns, waitlists, staff inventory CRUD, recipient selection | Azure Database for PostgreSQL (`loan` database, including `outbox_events`) |
| **Loan Jobs** | Loan-owned Container Apps Jobs (`loan-service migrate` · `loan-service publish`) | Manual schema migration and idempotent demo seeding; 1-minute cron job that enqueues due overdue reminders and publishes outbox rows to Service Bus | Same Loan boundary (no separate business service) |
| **Notification Queue** | Azure Service Bus (`notification-requests-v1`, Basic SKU) | Durable asynchronous hand-off with `PeekLock`, 1-minute lock duration, `max_delivery_count = 10`, and dead-letter queue on expiration | Transient broker messages (14-day TTL) |
| **Notifications Worker** | Independent Rust / Tokio process (`backend/crates/notifications-worker`, `notifications-worker worker`) | Consumes queue messages with no public HTTP ingress; deduplicates by `eventId`, manages retries and leases, renders HTML email templates, dispatches via Resend | Azure Cosmos DB for NoSQL (`notifications` / `jobs`, partition `/eventId`) |

**Strict ownership invariant:** Notifications never connects to PostgreSQL or calls the Loan API to reconstruct ordinary notification requests; the shared versioned `NotificationRequestV1` contract in `backend/crates/rc-shared` carries recipient, template, and correlation metadata directly. Loan never reads or writes notification records in Cosmos DB.

### Clean Architecture Inside Each Service

Both `loan-service` and `notifications-worker` separate business logic from framework and vendor SDKs across four layers (see [backend contracts](docs/backend/contracts.md)):

1. **`domain.rs`** — Pure domain rules (availability calculations, 1–2 day loan windows, overdue-unit blocking, reservation/job state transitions) free of HTTP, SQL, and cloud SDK types.
2. **`application.rs`** — Use cases depending strictly on port traits (`LoanStorePort`, `LoanTransactionPort`, `AccessTokenVerifierPort`, `NotificationJobStorePort`, `QueueConsumerPort`, and the email sender port), enabling fast, deterministic unit tests with in-memory fakes.
3. **`infrastructure.rs` / `auth.rs`** — Concrete adapters implementing those ports (`PostgresAdapter`, `Auth0JwtVerifier`, `ServiceBusRestPublisher`, `ServiceBusRestConsumer`, `CosmosRestJobStore`, `KeyVaultSecretClient`, `ConfigurableEmailSender`).
4. **`presentation.rs` / `main.rs`** — Axum HTTP router (`/health/startup`, `/health/live`, `/health/ready`, `/api/v1/catalogue`, `/api/v1/catalogue/{id}/availability`, `/api/v1/reservations`, `/api/v1/reservations/{id}/collect`, `/api/v1/reservations/{id}/return`, `/api/v1/subscriptions`, `/api/v1/staff/inventory/*`) and outer composition roots injecting adapters at startup.

### End-to-End Request and Event Flows

1. **Synchronous write and transactional outbox (Reserve / Collect / Return):**
   The browser calls a same-origin route on the Next.js BFF (`/api/loan/*`), which checks `Origin` on mutations, attaches a correlation ID, and forwards the bearer JWT extracted from the server-side Auth0 session. The Loan API verifies the RS256 JWT and role claim, then runs a single PostgreSQL transaction locking rows in deterministic order (`model → reservation/unit → subscriptions → outbox`) to update loan state and insert a versioned `NotificationRequestV1` row into `outbox_events` atomically. No remote HTTP or broker calls occur inside the SQL transaction, so Loan commits succeed even if Notifications or Resend is temporarily unavailable.
2. **Asynchronous delivery and waitlist fan-out:**
   Every minute, the `loan-service publish` job enqueues due overdue reminders and claims pending outbox rows with recoverable 60-second leases, publishing them to Azure Service Bus and marking rows published only after broker acknowledgement. KEDA scales `notifications-worker` from zero based on queue depth. The worker receives messages with `PeekLock`, creates or claims the Cosmos DB job document keyed by deterministic `eventId` using conditional ETag writes, renders the compiled React Email HTML template, sends via Resend (using the API key fetched from Key Vault), records the outcome, and settles the broker message — or schedules bounded retries / dead-letters poison payloads.

### Data Consistency, Concurrency, and Recovery

- **Row-locked allocation:** Model-first locking prevents double-booking under concurrent requests for the last unit (exactly one winner), blocks overlapping future reservations and units with overdue loans, and rolls back both domain and outbox rows on partial write failure.
- **At-least-once delivery (explicit tradeoff):** There is **no distributed ACID transaction (two-phase commit)** across PostgreSQL and Cosmos DB, and **no claim of exactly-once email delivery**. Deterministic `eventId` keys, Cosmos DB ETag optimistic concurrency, timed claim leases, bounded retries, and Service Bus dead-lettering minimize duplicates and isolate poison messages, while acknowledging the crash window between sending an email and persisting the completion record. See [notification recovery rules](docs/backend/notification-recovery.md).

### Security and Identity

- **Browser and BFF boundary:** Auth0 OIDC Authorization Code + PKCE via `@auth0/nextjs-auth0` stores session state in encrypted `HttpOnly` cookies so access tokens are never exposed to browser JavaScript. The `/api/loan/*` proxy allow-lists backend routes and validates `Origin` on mutating requests.
- **Backend RBAC:** The Loan API validates RS256 JWT signatures against Auth0 JWKS plus issuer, audience, and expiry, returning `403 Forbidden` when a `student` token attempts `staff` operations.
- **Zero-password cloud posture:** Five dedicated Azure User-Assigned Managed Identities (`loan`, `publisher`, `notifications`, `migrations`, `web`) plus a GitHub OIDC federated deploy identity replace stored cloud passwords. PostgreSQL runs inside a private delegated VNet subnet (`public_network_access_enabled = false`) with Entra-only authentication. Cosmos DB and Service Bus disable local key authentication (`local_auth_enabled = false`). Separate RBAC-only Azure Key Vaults hold Web Auth0 secrets and the Notifications Resend API key, and recipient email addresses are redacted in structured logs.

### Cloud Deployment, Scaling, and Observability

![Azure Production Deployment Diagram](docs/architecture/diagrams/3-deployment.png)

> *Note: `3-deployment.png` was exported on `2026-12-18` (when `loan-api` and `notifications-worker` kept 1 warm replica); commit `d3b15c0` subsequently updated [`infra/workloads/main.tf`](infra/workloads/main.tf) so all three Container Apps scale to zero (`min_replicas = 0`) after a 30-minute (`1800s`) cooldown.*

Production runs in Azure (`spaincentral`) provisioned via Terraform (`infra/bootstrap`, `infra/platform`, `infra/workloads`):

- **Networking and TLS:** Virtual network `10.42.0.0/16` split into the Container Apps subnet (`10.42.0.0/23`) and delegated private PostgreSQL subnet (`10.42.2.0/24`) with private DNS. Custom domains `maistempo.me` and `api.maistempo.me` use Container Apps managed HTTPS ingress (TLS 1.2+).
- **Scaling profile:**
  - `web`: `0–3` replicas (HTTP concurrency `20`, `1800s` cooldown)
  - `loan-api`: `0–2` replicas (HTTP concurrency `20`, `1800s` cooldown)
  - `notifications-worker`: `0–1` replicas (KEDA `azure-servicebus` queue-depth rule, `1800s` cooldown)
  - `loan-publisher`: scheduled Container Apps Job (`*/1 * * * *`); `migrations`: manual job
- **Cost and quota constraints:** Application replicas and Serverless Cosmos DB scale to zero when idle, whereas PostgreSQL Flexible Server (`B_Standard_B1ms`) incurs continuous compute cost. Azure for Students restricts the subscription to a single Container Apps Environment, so one gated `production` environment is live instead of simultaneous Test, Staging, and Production environments.
- **Observability and alerting:** Structured JSON logs with `correlation_id` and `event_id` flow to Azure Log Analytics (30-day retention) with three saved KQL searches (`rc-correlation-trace`, `rc-outbox-publisher-metrics`, `rc-service-warnings-and-errors` in [`infra/platform/monitoring.tf`](infra/platform/monitoring.tf)). Startup, liveness, and readiness probes expose `/health/{startup,live,ready}` and `/api/{health,ready}`. Six Azure Monitor metric alerts in [`infra/workloads/monitoring.tf`](infra/workloads/monitoring.tf) monitor Loan API 5xx errors, Service Bus DLQ messages, Service Bus active backlog, publisher job failures, PostgreSQL availability (`is_db_alive`), and PostgreSQL CPU pressure (> 85%).

## Technology Stack

| Layer | Technologies and Pinned Versions | Manifest |
| --- | --- | --- |
| **Backend** | Rust `1.94.0`, Tokio `1.44.1`, Axum `0.8.4`, `tokio-postgres`, `jsonwebtoken`, `reqwest` | [`backend/Cargo.toml`](backend/Cargo.toml) · [`backend/rust-toolchain.toml`](backend/rust-toolchain.toml) |
| **Frontend** | Next.js `16.4.6` (App Router), React `19.3.1`, TypeScript `5.8.2`, `@auth0/nextjs-auth0` `4.33.0`, Vitest `5.1.1`, Playwright `1.64.1` | [`frontend/package.json`](frontend/package.json) |
| **Email Templates** | React Email (`@react-email/components`, `@react-email/render`) compiled to static HTML | [`emails/package.json`](emails/package.json) |
| **Data and Messaging** | Azure Database for PostgreSQL 16 (private VNet), Azure Service Bus Basic, Azure Cosmos DB for NoSQL (Serverless) | [`infra/platform/data.tf`](infra/platform/data.tf) |
| **Identity and Secrets** | Auth0 (OIDC/PKCE, JWKS, Management API v2), Azure Entra User-Assigned Managed Identities, Azure Key Vault | [`infra/platform/identity.tf`](infra/platform/identity.tf) |
| **Infrastructure and CI/CD** | Terraform `1.14.3` (`bootstrap`, `platform`, `workloads`), Docker multi-stage builds, GitHub Actions, Azure Container Apps & ACR | [`infra/`](infra/) · [`.github/workflows/`](.github/workflows/) |

## Repository Layout

```text
.
├── backend/                  # Rust workspace: rc-shared, loan-service (migrations 0001–0006), notifications-worker
├── frontend/                 # Next.js 16 App Router BFF, UI components, brand assets, Vitest & Playwright suites
├── emails/                   # React Email source templates compiled into notifications-worker/templates/
├── infra/                    # Terraform roots (bootstrap, platform, workloads), release/smoke scripts, Python tests
├── .github/workflows/        # ci.yml (PR/push checks), deploy.yml (Deploy Production), service-checks.yml
├── docs/
│   ├── architecture/         # Baseline handoff, ADRs 0001–0004, draw.io C4 diagrams & PNG exports
│   ├── assessment/           # Stage 1, Stage 2, Stage 3 PDFs/HTML, MVP Freeze note, submission checklist
│   ├── backend/              # Phase handoffs, contracts, recovery rules, release runbook
│   ├── catalogue/            # Catalogue snapshot and documentation
│   ├── cloud/                # Cloud phase handoffs, runbook, assessment evidence map, costs
│   └── frontend/             # Redesign notes, phase handoffs, demo script
├── scripts/                  # Catalogue checker (catalogue.py) and Blackboard ZIP packager (package-submission.py)
├── Makefile                  # Unified local development, test, container, and Terraform validation targets
├── AGENTS.md                 # Repository engineering and governance guide
└── AI_LOG.md                 # Chronological append-only AI activity audit log
```

## Local Development and Verification

Install the pinned Rust toolchain (`1.94.0`), Node.js 22, Docker, Terraform `1.14.3`, and Python 3.

```sh
npm --prefix frontend ci
make dev                          # local PostgreSQL, Loan API, and Next.js web (hot reload)
make check backend-test-postgres  # catalogue, release, Rust fmt/clippy/test, real Postgres, frontend typecheck/unit/build/audit/e2e, Terraform fmt/validate
make docker-build image-test      # build and smoke-test backend and web container images
```

Additional targeted checks:

- `npm --prefix emails run check` — confirms rendered HTML templates in `notifications-worker/templates/` match `emails/src/`.
- `make backend-test-cosmos` — runs the ignored live Cosmos DB ETag conflict test (`notifications-worker`) when Azure credentials are available.

## CI/CD and Release Pipeline

- **Continuous Integration ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)):** Runs four parallel jobs on pushes and pull requests to `qa`, `dev`, and `main`:
  1. **Rust Backend** — `cargo fmt`, `clippy -D warnings`, unit/integration tests, real TLS PostgreSQL rollback/contention/seed tests (`make backend-test-postgres`), and Python release policy tests (`make release-test`).
  2. **Next.js Frontend** — TypeScript typecheck, Vitest unit/security tests, production build, `npm audit --omit=dev`, and Playwright E2E tests against the fake Loan API.
  3. **Terraform** — `terraform fmt -check` and `validate` across `bootstrap`, `platform`, and `workloads` for `production`.
  4. **Multi-stage Containers** — builds backend and web Docker images and runs `make image-test` (migration rerun and bounded catalogue load).
- **Production Deployment ([`.github/workflows/deploy.yml`](.github/workflows/deploy.yml)):** Triggered on pushes to `main` or manual dispatch. The `verify` job runs `make check backend-test-postgres` and uploads `checks.log`. The `release` job (`environment: production`) authenticates to Azure via GitHub OIDC, builds and pushes both images once to ACR resolved by immutable `@sha256:` digest, runs `make image-test` against those exact images, executes `infra/scripts/release.py production` (drain → migrate and seed → activate → smoke check), and uploads `release.json`.

See the [release runbook](docs/backend/release-runbook.md) and [cloud runbook](docs/cloud/runbook.md) for operational details.

## Academic Documentation and Status

| Deliverable | Document |
| --- | --- |
| Stage 1 — C4 Context, Container, and Deployment | [`docs/assessment/stage1/CND_Stage1_C4_Afonso_Caboz.pdf`](docs/assessment/stage1/CND_Stage1_C4_Afonso_Caboz.pdf) |
| Stage 2 — Annotated MVP Development Plan | [`docs/assessment/stage2/CND_Stage2_MVPPlan_Afonso_Caboz.pdf`](docs/assessment/stage2/CND_Stage2_MVPPlan_Afonso_Caboz.pdf) · [`4-stage2-plan.png`](docs/architecture/diagrams/4-stage2-plan.png) |
| Stage 3 — Implementation Progress Pack | [`docs/assessment/stage3/CND_Stage3_ProgressPack_Afonso_Caboz.pdf`](docs/assessment/stage3/CND_Stage3_ProgressPack_Afonso_Caboz.pdf) |
| MVP Freeze Note | [`docs/assessment/mvp-freeze/mvp-freeze-note.md`](docs/assessment/mvp-freeze/mvp-freeze-note.md) |
| Submission Checklist and Packager | [`docs/assessment/submission-checklist.md`](docs/assessment/submission-checklist.md) · [`scripts/package-submission.py`](scripts/package-submission.py) |
| Assessment Evidence Map and Phase 4 Handoff | [`docs/cloud/assessment-evidence.md`](docs/cloud/assessment-evidence.md) · [`docs/backend/phase-4-handoff.md`](docs/backend/phase-4-handoff.md) |

- **Verified:** Automated Rust, real PostgreSQL, Vitest/RTL, Playwright E2E, Terraform, and Docker image checks pass in CI. Live Azure Production (`maistempo.me` and `api.maistempo.me`) was verified ready on `2026-12-24` (`Deploy Production` run `51579579734`, commit `18fcc88`), with scale-to-zero (`30 min` cooldown), Staff Users and Inventory management, future-date scheduling, and compiled React Email templates deployed.
- **Open for final submission:** Retargeting the stale [`.github/workflows/service-checks.yml`](.github/workflows/service-checks.yml) workflow from `test`/`qa` to `production`/`main` for live Cosmos DB ETag conflict proof, archiving blocked-then-approved GitHub environment reviewer-gate screenshots, and packaging the final report and demo media via `scripts/package-submission.py` (which writes the student's supplied name and user ID into the submission ZIP's root `readme.txt`).

## AI Tools Used

Under CIS3039-N academic governance, AI tools were used to accelerate architecture exploration, implementation, testing, code review, documentation, and media preparation, while all architectural choices, ownership tradeoffs, verification decisions, and final report reasoning remain student-owned.

Every prompt, concise change summary, and observed validation outcome has been recorded chronologically from `2026-10-27` onward (233+ sequential entries) in **[`AI_LOG.md`](AI_LOG.md)**, governed by the repository rules in **[`AGENTS.md`](AGENTS.md)**.

| Category | Tool | Role in This Project |
| --- | --- | --- |
| Coding Agent | **Claude Code** *(Anthropic — Claude Opus & Sonnet)* | Architecture docs, draw.io C4 diagrams, frontend UI and staff features, Loan inventory API, and media scripting |
| Coding Agent | **OpenAI Codex** | Multi-phase Rust backend implementation (`loan-service`, `notifications-worker`, auth flows, release tooling) and catalogue planning |
| Coding Agent | **Antigravity (AGY)** *(Google DeepMind, via Orca)* | Infrastructure scale-to-zero updates, Staff Users/Auth0 bug fixes, demo video editing, CI verification, and documentation |
| Code Review | **GitHub Copilot** | Automated pull-request code review (PR #16 inline findings addressed and verified) |
| Code Intelligence and Memory | **Serena MCP** (`.serena/memories/`) | Symbol-level code navigation/editing and persistent cross-session architecture memories checked via `serena memories check` |
| UI Design Generation | **Google Stitch MCP** | Initial screen exploration and design mockups for the Campus Device Hub redesign (Catalogue, Device Detail, Loan Bag, Staff Admin) |
| Documentation Grounding | **Context7 MCP** | Version-accurate documentation lookups for external APIs and libraries (e.g., Resend domain verification, Auth0, Next.js) |
| Planning Workflow | **Superpowers** (`docs/superpowers/plans/`) | Structured implementation and audit-fix planning workflows |
| Video Composition | **HyperFrames** | Programmatic HTML-to-video rendering for the architecture decisions explainer and edited demo captions/overlays |
| Speech Synthesis (TTS) | **Kokoro TTS** | Local neural voice narration for the architecture decisions explainer video |
| Speech Recognition (ASR) | **faster-whisper (`large-v3`)** | Local word-level timestamp transcription for demo video captions |
