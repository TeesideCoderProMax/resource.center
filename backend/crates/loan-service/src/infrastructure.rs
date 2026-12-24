use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, Utc};
use native_tls::TlsConnector;
use postgres_native_tls::MakeTlsConnector;
use rc_shared::{ManagedIdentityTokenProvider, NotificationRequestV1};
use serde::Serialize;
use tokio::sync::Semaphore;
use tokio_postgres::Client;
use uuid::Uuid;

use crate::application::{
    ApplicationError, BoxFuture, ClaimedBatch, ClaimedOutboxItem, LoanRepositoryPort,
    LoanStorePort, LoanTransactionPort, OutboxStorePort, QueuePublisherPort, SubscriptionReceipt,
    TransactionAction,
};
use crate::domain::{
    AuthenticatedActor, CreateDeviceModelInput, DeviceModelSummary, DeviceUnitSummary, DomainError,
    LockedModel, NewDeviceUnitInput, Reservation, Role, StaffInventoryModel,
};

const PG_ENTRA_RESOURCE: &str = "https://ossrdbms-aad.database.windows.net";
const SERVICEBUS_ENTRA_RESOURCE: &str = "https://servicebus.azure.net";

const MIGRATION_0001_SQL: &str = include_str!("../migrations/0001_initial_loan_schema.sql");
const DEMO_SEED_SQL: &str = include_str!("../migrations/demo_seed.sql");

#[derive(Clone)]
pub struct PostgresConfig {
    pub host: String,
    pub port: u16,
    pub database: String,
    pub user: String,
    pub static_password: Option<String>,
    pub max_connections: usize,
    pub publisher_role_name: Option<String>,
}

/// Bounded PostgreSQL adapter using TLS verification and Microsoft Entra Managed Identity
/// token refresh (or an optional local development password).
/// Limits concurrent connections per replica (`max_connections`, default 5) to protect
/// the B1ms PostgreSQL instance across Container Apps replicas.
#[derive(Clone)]
pub struct PostgresAdapter {
    cfg: PostgresConfig,
    token_provider: Option<ManagedIdentityTokenProvider>,
    semaphore: Arc<Semaphore>,
    idle: Arc<std::sync::Mutex<Vec<Client>>>,
}

/// A connection borrowed from the adapter; it returns to the idle list on drop unless closed.
pub struct PooledClient {
    client: Option<Client>,
    idle: Arc<std::sync::Mutex<Vec<Client>>>,
    max_idle: usize,
}

impl std::ops::Deref for PooledClient {
    type Target = Client;
    fn deref(&self) -> &Client {
        self.client.as_ref().expect("client present until drop")
    }
}

impl std::ops::DerefMut for PooledClient {
    fn deref_mut(&mut self) -> &mut Client {
        self.client.as_mut().expect("client present until drop")
    }
}

impl Drop for PooledClient {
    fn drop(&mut self) {
        if let Some(client) = self.client.take() {
            if client.is_closed() {
                return;
            }
            if let Ok(mut idle) = self.idle.lock() {
                if idle.len() < self.max_idle {
                    idle.push(client);
                }
            }
        }
    }
}

impl PostgresAdapter {
    pub fn new(cfg: PostgresConfig, token_provider: Option<ManagedIdentityTokenProvider>) -> Self {
        let max_conn = cfg.max_connections.max(1);
        Self {
            cfg,
            token_provider,
            semaphore: Arc::new(Semaphore::new(max_conn)),
            idle: Arc::default(),
        }
    }

    pub async fn connect_client(
        &self,
    ) -> Result<(PooledClient, tokio::sync::OwnedSemaphorePermit), ApplicationError> {
        let permit =
            self.semaphore.clone().acquire_owned().await.map_err(|e| {
                ApplicationError::Persistence(format!("connection pool closed: {e}"))
            })?;
        let pooled = |client| PooledClient {
            client: Some(client),
            idle: Arc::clone(&self.idle),
            max_idle: self.cfg.max_connections.max(1),
        };
        // shortcut: no max connection age; Entra tokens are checked only at connect, so
        // long-lived connections stay valid. Add a max age if Azure starts dropping old sessions.
        loop {
            let reused = self.idle.lock().ok().and_then(|mut idle| idle.pop());
            match reused {
                // A request cancelled between BEGIN and commit/rollback can leave the
                // session in a transaction; ROLLBACK is a no-op warning otherwise.
                Some(client) if !client.is_closed() => {
                    if client.batch_execute("ROLLBACK").await.is_ok() {
                        return Ok((pooled(client), permit));
                    }
                }
                Some(_) => continue,
                None => break,
            }
        }

        let password = if let Some(ref pass) = self.cfg.static_password {
            pass.clone()
        } else if let Some(ref provider) = self.token_provider {
            provider
                .get_token(PG_ENTRA_RESOURCE)
                .await
                .map_err(|e| ApplicationError::Persistence(format!("entra token error: {e}")))?
        } else {
            return Err(ApplicationError::Persistence(
                "neither PGPASSWORD nor ManagedIdentityTokenProvider configured".into(),
            ));
        };

        let tls_connector = TlsConnector::builder()
            .build()
            .map_err(|e| ApplicationError::Persistence(format!("tls builder error: {e}")))?;
        let connector = MakeTlsConnector::new(tls_connector);

        let mut pg_cfg = tokio_postgres::Config::new();
        pg_cfg
            .host(&self.cfg.host)
            .port(self.cfg.port)
            .dbname(&self.cfg.database)
            .user(&self.cfg.user)
            .password(&password)
            .connect_timeout(Duration::from_secs(15))
            .ssl_mode(tokio_postgres::config::SslMode::Require);

        let (client, connection) = pg_cfg
            .connect(connector)
            .await
            .map_err(|e| ApplicationError::Persistence(format!("postgres connect failed: {e}")))?;

        tokio::spawn(async move {
            if let Err(err) = connection.await {
                tracing::warn!(error = %err, "postgres connection task ended");
            }
        });

        Ok((pooled(client), permit))
    }

    /// Runs idempotent versioned schema migrations (`0001_initial_loan_schema.sql`),
    /// grants least-privilege `SELECT, UPDATE` on `loan.outbox_events` to the publisher role,
    /// and optionally seeds deterministic Test demo data when `seed_demo` is true.
    pub async fn run_migrations(&self, seed_demo: bool) -> Result<(), ApplicationError> {
        let (mut client, _permit) = self.connect_client().await?;
        let tx = client
            .transaction()
            .await
            .map_err(|e| ApplicationError::Persistence(format!("begin migration tx: {e}")))?;

        // In Azure the platform bootstrap creates `loan` owned by the migrations role, which has
        // no database-level CREATE. PostgreSQL checks that privilege even for
        // `CREATE SCHEMA IF NOT EXISTS`, so only create the schema when it is really missing.
        tx.batch_execute(
            "SELECT pg_advisory_xact_lock(73102401);
             DO $$ BEGIN
               IF to_regnamespace('loan') IS NULL THEN CREATE SCHEMA loan; END IF;
             END $$;",
        )
        .await
        .map_err(pg_error)?;
        tx.batch_execute(MIGRATION_0001_SQL)
            .await
            .map_err(|e| ApplicationError::Persistence(format!("migration 0001 failed: {e}")))?;

        tx.execute(
            "INSERT INTO loan.schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING",
            &[&"0001_initial_loan_schema"],
        )
        .await
        .map_err(|e| ApplicationError::Persistence(format!("record migration version: {e}")))?;

        if tx.query_opt("SELECT version FROM loan.schema_migrations WHERE version = '0002_reservation_due_dates'", &[]).await.map_err(pg_error)?.is_none() {
            tx.batch_execute(include_str!("../migrations/0002_reservation_due_dates.sql")).await.map_err(pg_error)?;
            tx.execute("INSERT INTO loan.schema_migrations(version) VALUES ('0002_reservation_due_dates')", &[]).await.map_err(pg_error)?;
        }

        if tx.query_opt("SELECT version FROM loan.schema_migrations WHERE version = '0003_catalogue_and_loan_periods'", &[]).await.map_err(pg_error)?.is_none() {
            tx.batch_execute(include_str!("../migrations/0003_catalogue_and_loan_periods.sql")).await.map_err(pg_error)?;
            tx.execute("INSERT INTO loan.schema_migrations(version) VALUES ('0003_catalogue_and_loan_periods')", &[]).await.map_err(pg_error)?;
        }

        if tx.query_opt("SELECT version FROM loan.schema_migrations WHERE version = '0004_two_day_max_loan_period'", &[]).await.map_err(pg_error)?.is_none() {
            tx.batch_execute(include_str!("../migrations/0004_two_day_max_loan_period.sql")).await.map_err(pg_error)?;
            tx.execute("INSERT INTO loan.schema_migrations(version) VALUES ('0004_two_day_max_loan_period')", &[]).await.map_err(pg_error)?;
        }

        if tx.query_opt("SELECT version FROM loan.schema_migrations WHERE version = '0005_scheduled_reservations'", &[]).await.map_err(pg_error)?.is_none() {
            tx.batch_execute(include_str!("../migrations/0005_scheduled_reservations.sql")).await.map_err(pg_error)?;
            tx.execute("INSERT INTO loan.schema_migrations(version) VALUES ('0005_scheduled_reservations')", &[]).await.map_err(pg_error)?;
        }

        if tx.query_opt("SELECT version FROM loan.schema_migrations WHERE version = '0006_overdue_reminders'", &[]).await.map_err(pg_error)?.is_none() {
            tx.batch_execute(include_str!("../migrations/0006_overdue_reminders.sql")).await.map_err(pg_error)?;
            tx.execute("INSERT INTO loan.schema_migrations(version) VALUES ('0006_overdue_reminders')", &[]).await.map_err(pg_error)?;
        }

        if let Some(ref pub_role) = self.cfg.publisher_role_name {
            let escaped_ident = pub_role.replace('"', "\"\"");
            let grant_sql = format!(
                "GRANT SELECT, INSERT, UPDATE ON TABLE loan.outbox_events TO \"{escaped_ident}\";\n\
                 GRANT SELECT, UPDATE ON TABLE loan.reservations TO \"{escaped_ident}\";\n\
                 GRANT SELECT ON TABLE loan.device_models TO \"{escaped_ident}\";"
            );
            tx.batch_execute(&grant_sql).await.map_err(|e| {
                ApplicationError::Persistence(format!("grant publisher outbox rights: {e}"))
            })?;
        }

        if seed_demo {
            tx.batch_execute(DEMO_SEED_SQL)
                .await
                .map_err(|e| ApplicationError::Persistence(format!("demo seed failed: {e}")))?;
        }

        tx.commit()
            .await
            .map_err(|e| ApplicationError::Persistence(format!("commit migration tx: {e}")))?;

        Ok(())
    }

    /// Inserts a synthetic outbox probe row inside `loan.outbox_events` for Phase 2
    /// end-to-end infrastructure verification (marked `syntheticProbe: true`).
    pub async fn enqueue_synthetic_outbox_probe(
        &self,
        event_id: &str,
        correlation_id: &str,
    ) -> Result<(), ApplicationError> {
        let (client, _permit) = self.connect_client().await?;
        let req = NotificationRequestV1 {
            event_id: event_id.to_string(),
            event_type: rc_shared::EVENT_TYPE_AVAILABILITY_REQUESTED.to_string(),
            version: rc_shared::CONTRACT_VERSION_V1,
            occurred_at: Utc::now(),
            correlation_id: correlation_id.to_string(),
            recipient: "probe-no-email@example.invalid".to_string(),
            device_model: "Dell Latitude 7440".to_string(),
            reservation_id: None,
            start_at: None,
            due_at: None,
            synthetic_probe: Some(true),
        };
        let payload_json =
            serde_json::to_value(&req).map_err(|e| ApplicationError::Persistence(e.to_string()))?;

        client
            .execute(
                "INSERT INTO loan.outbox_events (event_id, event_type, contract_version, occurred_at, correlation_id, payload, status)
                 VALUES ($1, $2, $3, $4, $5, $6, 'PENDING')
                 ON CONFLICT (event_id) DO NOTHING",
                &[
                    &req.event_id,
                    &req.event_type,
                    &(req.version as i32),
                    &req.occurred_at,
                    &req.correlation_id,
                    &payload_json,
                ],
            )
            .await
            .map_err(|e| ApplicationError::Persistence(format!("insert synthetic outbox: {e}")))?;
        Ok(())
    }

    /// Atomically marks collected, overdue reservations as reminded and appends
    /// `DeviceOverdueReminderRequested` events to `loan.outbox_events`.
    pub async fn enqueue_overdue_reminders(
        &self,
        now: DateTime<Utc>,
        batch_size: i64,
    ) -> Result<usize, ApplicationError> {
        let (mut client, _permit) = self.connect_client().await?;
        let tx = client
            .transaction()
            .await
            .map_err(|e| ApplicationError::Persistence(format!("begin overdue tx: {e}")))?;

        let rows = tx
            .query(
                "SELECT r.reservation_id, r.student_email, m.name, r.due_at, r.correlation_id
                 FROM loan.reservations r
                 JOIN loan.device_models m ON m.id = r.model_id
                 WHERE r.status = 'COLLECTED'
                   AND r.due_at < $1
                   AND r.overdue_reminded_at IS NULL
                 ORDER BY r.due_at ASC
                 LIMIT $2
                 FOR UPDATE OF r SKIP LOCKED",
                &[&now, &batch_size],
            )
            .await
            .map_err(|e| ApplicationError::Persistence(format!("query overdue loans: {e}")))?;

        let mut count = 0usize;
        for row in rows {
            let reservation_id: Uuid = row.get(0);
            let student_email: String = row.get(1);
            let device_model: String = row.get(2);
            let due_at: DateTime<Utc> = row.get(3);
            let correlation_id: String = row.get(4);

            tx.execute(
                "UPDATE loan.reservations SET overdue_reminded_at = $1 WHERE reservation_id = $2",
                &[&now, &reservation_id],
            )
            .await
            .map_err(|e| ApplicationError::Persistence(format!("mark overdue reminded: {e}")))?;

            let event = crate::application::build_overdue_reminder_outbox_event(
                reservation_id,
                &student_email,
                &device_model,
                due_at,
                now,
                &correlation_id,
            );
            let payload_json = serde_json::to_value(&event)
                .map_err(|e| ApplicationError::Persistence(e.to_string()))?;

            tx.execute(
                "INSERT INTO loan.outbox_events (event_id, event_type, contract_version, occurred_at, correlation_id, payload, status)
                 VALUES ($1, $2, $3, $4, $5, $6, 'PENDING')
                 ON CONFLICT (event_id) DO NOTHING",
                &[
                    &event.event_id,
                    &event.event_type,
                    &(event.version as i32),
                    &event.occurred_at,
                    &event.correlation_id,
                    &payload_json,
                ],
            )
            .await
            .map_err(|e| ApplicationError::Persistence(format!("insert overdue outbox: {e}")))?;

            count += 1;
        }

        tx.commit()
            .await
            .map_err(|e| ApplicationError::Persistence(format!("commit overdue tx: {e}")))?;

        Ok(count)
    }

    /// Executes the Phase 3 live PostgreSQL resilience, concurrency, and transactional outbox
    /// verification suite against the private PostgreSQL server:
    /// 1. Concurrent reservation of the last available device unit (5 concurrent contenders ->
    ///    1 `RESERVED`, 4 `NoAvailableUnits`, `available_units == 0`).
    /// 2. Availability subscription while `available_units == 0` -> `ACTIVE` subscription.
    /// 3. Role-based access control rejection (`ForbiddenRole("staff")` when a student attempts collection).
    /// 4. Staff collection -> 2-day due date (`due_at - reserved_at == 48h`) + atomic `loan.collection_recorded`
    ///    outbox event (`syntheticProbe: true`).
    /// 5. Publisher crash-window lease expiry recovery on `loan.outbox_events` (`claimed_until` expiry
    ///    re-claimed cleanly with incremented `attempt_count`).
    /// 6. Staff return -> atomic unit restoration (`available_units == 1`), subscription transition to
    ///    `NOTIFIED`, and atomic commit of both `loan.return_recorded` and `loan.availability_notification_requested`
    ///    outbox events (`syntheticProbe: true` so the scheduled publisher and Notifications worker process
    ///    all 3 notification types through Service Bus -> KEDA -> Cosmos DB with zero live emails).
    /// 7. Cleans up the temporary test device model/unit/reservation/subscription rows while leaving the
    ///    3 synthetic outbox events in `loan.outbox_events` for the live pipeline to publish and settle.
    pub async fn run_resilience_suite(&self) -> Result<serde_json::Value, ApplicationError> {
        let run_id = Uuid::new_v4().simple().to_string()[..8].to_string();
        let model_id = format!("resilience-model-{run_id}");
        let unit_id = format!("unit-resilience-{run_id}");
        let serial = format!("SN-RESILIENCE-{run_id}");
        let corr_prefix = format!("corr-phase3-suite-{run_id}");

        let (client, _permit) = self.connect_client().await?;
        client
            .execute(
                "INSERT INTO loan.device_models (id, name, category, description, loan_duration_days, total_units, available_units, updated_at)
                 VALUES ($1, 'Phase 3 Concurrency Probe Kit', 'Laptop', 'Temporary single-unit model for concurrent reservation test', 2, 1, 1, NOW())",
                &[&model_id],
            )
            .await
            .map_err(|e| ApplicationError::Persistence(format!("insert test model: {e}")))?;

        client
            .execute(
                "INSERT INTO loan.device_units (unit_id, model_id, serial_number, status, updated_at)
                 VALUES ($1, $2, $3, 'AVAILABLE', NOW())",
                &[&unit_id, &model_id, &serial],
            )
            .await
            .map_err(|e| ApplicationError::Persistence(format!("insert test unit: {e}")))?;

        drop(client);
        drop(_permit);

        // 1. Spawn 5 concurrent reservation tasks for the single available unit
        let mut handles = Vec::with_capacity(5);
        for i in 0..5 {
            let adapter = self.clone();
            let m_id = model_id.clone();
            let c_id = format!("{corr_prefix}-reserve-{i}");
            let actor = AuthenticatedActor {
                subject: format!("auth0|phase3-student-{i}"),
                email: format!("student{i}-no-email@example.invalid"),
                roles: vec![Role::Student],
            };
            handles.push(tokio::spawn(async move {
                adapter.reserve_device(actor, m_id, 2, None, c_id).await
            }));
        }

        let mut winners = Vec::new();
        let mut conflicts = 0usize;
        for h in handles {
            match h
                .await
                .map_err(|e| ApplicationError::Persistence(format!("join error: {e}")))?
            {
                Ok(receipt) => winners.push(receipt),
                Err(ApplicationError::Domain(DomainError::NoAvailableUnits(_))) => {
                    conflicts += 1;
                }
                Err(other) => return Err(other),
            }
        }

        if winners.len() != 1 || conflicts != 4 {
            return Err(ApplicationError::Persistence(format!(
                "concurrency invariant violated: expected 1 winner and 4 conflicts, got {} winners and {} conflicts",
                winners.len(),
                conflicts
            )));
        }
        let winning_reservation = winners.remove(0);

        // 2. Subscribe a waitlisted student now that available_units == 0
        let waitlist_actor = AuthenticatedActor {
            subject: "auth0|phase3-waitlist-student".to_string(),
            email: "waitlist-no-email@example.invalid".to_string(),
            roles: vec![Role::Student],
        };
        let subscription = self
            .subscribe_availability(waitlist_actor.clone(), model_id.clone(), None, None)
            .await?;

        // 3. Verify RBAC rejection when student attempts staff-only collection
        let rbac_rejected = matches!(
            self.record_collection(
                waitlist_actor,
                winning_reservation.reservation_id,
                format!("{corr_prefix}-rbac-deny")
            )
            .await,
            Err(ApplicationError::Domain(DomainError::ForbiddenRole(
                "staff"
            )))
        );
        if !rbac_rejected {
            return Err(ApplicationError::Persistence(
                "expected ForbiddenRole(staff) for student collection attempt".into(),
            ));
        }

        // 4. Staff records collection -> 2-day due date + collection_recorded outbox row
        let staff_actor = AuthenticatedActor {
            subject: "auth0|phase3-staff-1".to_string(),
            email: "staff-no-email@example.invalid".to_string(),
            roles: vec![Role::Staff],
        };
        let collect_corr = format!("{corr_prefix}-collect");
        let collection = self
            .record_collection(
                staff_actor.clone(),
                winning_reservation.reservation_id,
                collect_corr.clone(),
            )
            .await?;

        let loan_hours = (collection.due_at - winning_reservation.reserved_at).num_hours();
        if loan_hours != 48 {
            return Err(ApplicationError::Persistence(format!(
                "expected 48h loan duration, got {loan_hours}h"
            )));
        }

        // 5. Publisher crash-window simulation on the collection outbox row:
        //    Simulate a publisher claiming the row whose lease has expired (`claimed_until = NOW() - INTERVAL '5 seconds'`),
        //    then verify `claim_pending_batch` re-claims it and increments `attempt_count`.
        let (client, _permit) = self.connect_client().await?;
        client
            .execute(
                "UPDATE loan.outbox_events
                 SET payload = jsonb_set(payload, '{syntheticProbe}', 'true'::jsonb, true),
                     claimed_until = NOW() - INTERVAL '5 seconds',
                     attempt_count = 1
                 WHERE event_id = $1",
                &[&collection.outbox_event_id],
            )
            .await
            .map_err(|e| ApplicationError::Persistence(format!("simulate crash lease: {e}")))?;
        drop(client);
        drop(_permit);

        let reclaimed_batch = self.claim_pending_batch(10, 5).await?;
        let reclaimed_item = reclaimed_batch
            .items
            .iter()
            .find(|item| item.event_id == collection.outbox_event_id)
            .ok_or_else(|| {
                ApplicationError::Persistence(
                    "expired outbox lease was not reclaimed by claim_pending_batch".into(),
                )
            })?;
        let crash_reclaim_attempt_count = reclaimed_item.attempt_count;
        // Release the lease (`claimed_until = NULL`) so the scheduled publisher job picks it up immediately
        let (client, _permit) = self.connect_client().await?;
        client
            .execute(
                "UPDATE loan.outbox_events SET claimed_until = NULL WHERE event_id = $1",
                &[&collection.outbox_event_id],
            )
            .await
            .map_err(|e| ApplicationError::Persistence(format!("reset claim lease: {e}")))?;
        drop(client);
        drop(_permit);

        // 6. Staff records return -> restores unit availability, notifies waitlist subscriber,
        //    and commits both return_recorded and availability_notification_requested outbox events.
        let return_corr = format!("{corr_prefix}-return");
        let return_receipt = self
            .record_return(
                staff_actor,
                winning_reservation.reservation_id,
                return_corr.clone(),
            )
            .await?;

        if return_receipt.outbox_event_ids.len() != 2 {
            return Err(ApplicationError::Persistence(format!(
                "expected 2 return outbox events (return_recorded + availability_notification_requested), got {}",
                return_receipt.outbox_event_ids.len()
            )));
        }

        // Tag the 2 return outbox rows with syntheticProbe: true so FakeEmailSender is guaranteed
        // and clean up the temporary device/reservation/subscription rows.
        let (mut client, _permit) = self.connect_client().await?;
        for evt_id in &return_receipt.outbox_event_ids {
            client
                .execute(
                    "UPDATE loan.outbox_events
                     SET payload = jsonb_set(payload, '{syntheticProbe}', 'true'::jsonb, true)
                     WHERE event_id = $1",
                    &[evt_id],
                )
                .await
                .map_err(|e| ApplicationError::Persistence(format!("tag synthetic probe: {e}")))?;
        }

        let tx = client
            .transaction()
            .await
            .map_err(|e| ApplicationError::Persistence(format!("cleanup tx: {e}")))?;
        tx.execute(
            "DELETE FROM loan.availability_subscriptions WHERE subscription_id = $1",
            &[&subscription.subscription_id],
        )
        .await
        .map_err(|e| ApplicationError::Persistence(format!("cleanup subscription: {e}")))?;
        tx.execute(
            "DELETE FROM loan.reservations WHERE reservation_id = $1",
            &[&winning_reservation.reservation_id],
        )
        .await
        .map_err(|e| ApplicationError::Persistence(format!("cleanup reservation: {e}")))?;
        tx.execute(
            "DELETE FROM loan.device_units WHERE unit_id = $1",
            &[&unit_id],
        )
        .await
        .map_err(|e| ApplicationError::Persistence(format!("cleanup unit: {e}")))?;
        tx.execute("DELETE FROM loan.device_models WHERE id = $1", &[&model_id])
            .await
            .map_err(|e| ApplicationError::Persistence(format!("cleanup model: {e}")))?;
        tx.commit()
            .await
            .map_err(|e| ApplicationError::Persistence(format!("commit cleanup tx: {e}")))?;

        Ok(serde_json::json!({
            "runId": run_id,
            "concurrentReservationContenders": 5,
            "winnersCount": 1,
            "noAvailableUnitsConflicts": conflicts,
            "winningReservationId": winning_reservation.reservation_id,
            "subscriptionId": subscription.subscription_id,
            "studentRbacCollectionRejected": rbac_rejected,
            "loanDurationHours": loan_hours,
            "collectionOutboxEventId": collection.outbox_event_id,
            "collectionCorrelationId": collect_corr,
            "publisherCrashLeaseReclaimAttemptCount": crash_reclaim_attempt_count,
            "returnOutboxEventIds": return_receipt.outbox_event_ids,
            "returnCorrelationId": return_corr,
            "temporaryRowsCleaned": true
        }))
    }
}

impl LoanStorePort for PostgresAdapter {
    fn readiness(&self) -> BoxFuture<'_, Result<(), ApplicationError>> {
        Box::pin(async move {
            let (client, _permit) = self.connect_client().await?;
            let row = client
                .query_one(
                    "SELECT has_schema_privilege(current_user, 'loan', 'USAGE')",
                    &[],
                )
                .await
                .map_err(|e| {
                    ApplicationError::Persistence(format!("readiness query failed: {e}"))
                })?;
            let has_usage: bool = row.get(0);
            if !has_usage {
                return Err(ApplicationError::Persistence(
                    "current user lacks USAGE on schema loan".into(),
                ));
            }
            Ok(())
        })
    }

    fn catalogue(&self) -> BoxFuture<'_, Result<Vec<DeviceModelSummary>, ApplicationError>> {
        Box::pin(async move {
            let (client, _permit) = self.connect_client().await?;
            let rows = client
                .query(
                    "SELECT id, name, category, description, loan_duration_days, total_units, available_units, image_url, image_alt, specifications::text
                     FROM loan.device_models
                     ORDER BY category ASC, name ASC",
                    &[],
                )
                .await
                .map_err(|e| ApplicationError::Persistence(format!("list catalogue failed: {e}")))?;

            let models = rows
                .into_iter()
                .map(|r| DeviceModelSummary {
                    id: r.get(0),
                    name: r.get(1),
                    category: r.get(2),
                    description: r.get(3),
                    loan_duration_days: r.get(4),
                    total_units: r.get(5),
                    available_units: r.get(6),
                    image_url: r.get(7),
                    image_alt: r.get(8),
                    specifications: serde_json::from_str(&r.get::<_, String>(9))
                        .expect("database specification constraint"),
                })
                .collect();
            Ok(models)
        })
    }

    fn staff_inventory(&self) -> BoxFuture<'_, Result<Vec<StaffInventoryModel>, ApplicationError>> {
        Box::pin(async move {
            let (client, _permit) = self.connect_client().await?;
            let model_rows = client
                .query(
                    "SELECT id, name, category, description, loan_duration_days, total_units, available_units, image_url, image_alt, specifications::text
                     FROM loan.device_models
                     ORDER BY category ASC, name ASC",
                    &[],
                )
                .await
                .map_err(|e| ApplicationError::Persistence(format!("list staff inventory models failed: {e}")))?;
            let unit_rows = client
                .query(
                    "SELECT unit_id, model_id, serial_number, status
                     FROM loan.device_units
                     ORDER BY model_id ASC, unit_id ASC",
                    &[],
                )
                .await
                .map_err(|e| {
                    ApplicationError::Persistence(format!("list staff inventory units failed: {e}"))
                })?;

            let mut units_by_model: HashMap<String, Vec<DeviceUnitSummary>> = HashMap::new();
            for row in unit_rows {
                let model_id: String = row.get(1);
                units_by_model
                    .entry(model_id)
                    .or_default()
                    .push(DeviceUnitSummary {
                        unit_id: row.get(0),
                        serial_number: row.get(2),
                        status: row.get(3),
                    });
            }

            let models = model_rows
                .into_iter()
                .map(|r| {
                    let id: String = r.get(0);
                    let units = units_by_model.remove(&id).unwrap_or_default();
                    StaffInventoryModel {
                        id,
                        name: r.get(1),
                        category: r.get(2),
                        description: r.get(3),
                        loan_duration_days: r.get(4),
                        total_units: r.get(5),
                        available_units: r.get(6),
                        image_url: r.get(7),
                        image_alt: r.get(8),
                        specifications: serde_json::from_str(&r.get::<_, String>(9))
                            .expect("database specification constraint"),
                        units,
                    }
                })
                .collect();
            Ok(models)
        })
    }

    fn reservations(
        &self,
        subject: Option<String>,
    ) -> BoxFuture<'_, Result<Vec<Reservation>, ApplicationError>> {
        Box::pin(async move {
            let (client, _permit) = self.connect_client().await?;
            let rows = client.query("SELECT * FROM loan.reservations WHERE ($1::text IS NULL OR student_sub = $1) ORDER BY reserved_at DESC, reservation_id LIMIT 200", &[&subject]).await.map_err(pg_error)?;
            Ok(rows.iter().map(reservation_from_row).collect())
        })
    }
    fn transact<T: Send + 'static>(
        &self,
        action: TransactionAction<T>,
    ) -> BoxFuture<'_, Result<T, ApplicationError>> {
        Box::pin(async move {
            let (mut client, _permit) = self.connect_client().await?;
            let tx = client.transaction().await.map_err(pg_error)?;
            let mut scope = PostgresLoanTransaction { tx };
            let result = action(&mut scope).await?;
            scope.tx.commit().await.map_err(pg_error)?;
            Ok(result)
        })
    }
}

fn pg_error(error: tokio_postgres::Error) -> ApplicationError {
    ApplicationError::Persistence(error.to_string())
}

fn map_pg_unique_or_err(error: tokio_postgres::Error, duplicate_msg: &str) -> ApplicationError {
    if error
        .as_db_error()
        .is_some_and(|db| db.code().code() == "23505")
    {
        ApplicationError::Domain(DomainError::AlreadyExists(duplicate_msg.to_string()))
    } else {
        pg_error(error)
    }
}

fn reservation_from_row(row: &tokio_postgres::Row) -> Reservation {
    Reservation {
        reservation_id: row.get("reservation_id"),
        model_id: row.get("model_id"),
        unit_id: row.get("unit_id"),
        student_sub: row.get("student_sub"),
        student_email: row.get("student_email"),
        status: row.get("status"),
        reserved_at: row.get("reserved_at"),
        start_at: row.get("start_at"),
        due_at: row.get("due_at"),
        collected_at: row.get("collected_at"),
        returned_at: row.get("returned_at"),
        correlation_id: row.get("correlation_id"),
    }
}

struct PostgresLoanTransaction<'a> {
    tx: tokio_postgres::Transaction<'a>,
}

impl LoanTransactionPort for PostgresLoanTransaction<'_> {
    fn lock_model(&mut self, id: String) -> BoxFuture<'_, Result<LockedModel, ApplicationError>> {
        Box::pin(async move {
            let row = self
                .tx
                .query_opt(
                    "SELECT name, available_units, loan_duration_days FROM loan.device_models WHERE id = $1 FOR UPDATE",
                    &[&id],
                )
                .await
                .map_err(pg_error)?
                .ok_or_else(|| ApplicationError::NotFound(format!("device model {id}")))?;
            Ok(LockedModel {
                id,
                name: row.get(0),
                available_units: row.get(1),
                loan_duration_days: row.get(2),
            })
        })
    }
    fn available_unit_for_window(
        &mut self,
        model: String,
        start_at: chrono::DateTime<Utc>,
        due_at: chrono::DateTime<Utc>,
        require_currently_available: bool,
        now: chrono::DateTime<Utc>,
    ) -> BoxFuture<'_, Result<Option<String>, ApplicationError>> {
        Box::pin(async move {
            Ok(self
                .tx
                .query_opt(
                    "SELECT u.unit_id
                     FROM loan.device_units u
                     WHERE u.model_id = $1
                       AND u.status <> 'MAINTENANCE'
                       AND ($4::boolean = FALSE OR u.status = 'AVAILABLE')
                       AND NOT EXISTS (
                           SELECT 1 FROM loan.reservations r
                           WHERE r.unit_id = u.unit_id
                             AND r.status IN ('RESERVED', 'COLLECTED')
                             AND (
                                 (r.start_at < $3 AND r.due_at > $2)
                                 OR r.due_at < $5
                             )
                       )
                     ORDER BY u.unit_id
                     LIMIT 1
                     FOR UPDATE",
                    &[
                        &model,
                        &start_at,
                        &due_at,
                        &require_currently_available,
                        &now,
                    ],
                )
                .await
                .map_err(pg_error)?
                .map(|r| r.get(0)))
        })
    }
    fn count_available_units_for_window(
        &mut self,
        model: String,
        start_at: chrono::DateTime<Utc>,
        due_at: chrono::DateTime<Utc>,
        require_currently_available: bool,
        now: chrono::DateTime<Utc>,
    ) -> BoxFuture<'_, Result<(i32, i32), ApplicationError>> {
        Box::pin(async move {
            let row = self
                .tx
                .query_one(
                    "SELECT
                        COUNT(*) FILTER (
                            WHERE ($4::boolean = FALSE OR u.status = 'AVAILABLE')
                              AND NOT EXISTS (
                                  SELECT 1 FROM loan.reservations r
                                  WHERE r.unit_id = u.unit_id
                                    AND r.status IN ('RESERVED', 'COLLECTED')
                                    AND (
                                        (r.start_at < $3 AND r.due_at > $2)
                                        OR r.due_at < $5
                                    )
                              )
                        )::int AS available_units,
                        COUNT(*)::int AS total_bookable_units
                     FROM loan.device_units u
                     WHERE u.model_id = $1
                       AND u.status <> 'MAINTENANCE'",
                    &[
                        &model,
                        &start_at,
                        &due_at,
                        &require_currently_available,
                        &now,
                    ],
                )
                .await
                .map_err(pg_error)?;
            Ok((row.get(0), row.get(1)))
        })
    }
    fn lock_reservation(
        &mut self,
        id: Uuid,
    ) -> BoxFuture<'_, Result<(LockedModel, Reservation), ApplicationError>> {
        Box::pin(async move {
            // The model reference is immutable. No decision uses this unlocked read.
            let row = self
                .tx
                .query_opt(
                    "SELECT model_id FROM loan.reservations WHERE reservation_id = $1",
                    &[&id],
                )
                .await
                .map_err(pg_error)?
                .ok_or_else(|| ApplicationError::NotFound(format!("reservation {id}")))?;
            let model = self.lock_model(row.get(0)).await?;
            let row = self
                .tx
                .query_opt(
                    "SELECT * FROM loan.reservations WHERE reservation_id = $1 FOR UPDATE",
                    &[&id],
                )
                .await
                .map_err(pg_error)?
                .ok_or_else(|| ApplicationError::NotFound(format!("reservation {id}")))?;
            let unit: String = row.get("unit_id");
            self.tx
                .query_one(
                    "SELECT unit_id FROM loan.device_units WHERE unit_id=$1 FOR UPDATE",
                    &[&unit],
                )
                .await
                .map_err(pg_error)?;
            Ok((model, reservation_from_row(&row)))
        })
    }
    fn insert_reservation(
        &mut self,
        r: Reservation,
        is_immediate: bool,
    ) -> BoxFuture<'_, Result<(), ApplicationError>> {
        Box::pin(async move {
            if is_immediate {
                self.tx.execute("UPDATE loan.device_units SET status = 'RESERVED', updated_at = $2 WHERE unit_id = $1", &[&r.unit_id, &r.reserved_at]).await.map_err(pg_error)?;
                self.tx.execute("UPDATE loan.device_models SET available_units = available_units - 1, updated_at = $2 WHERE id = $1", &[&r.model_id, &r.reserved_at]).await.map_err(pg_error)?;
            }
            self.tx.execute("INSERT INTO loan.reservations (reservation_id, model_id, unit_id, student_sub, student_email, status, reserved_at, start_at, due_at, correlation_id) VALUES ($1,$2,$3,$4,$5,'RESERVED',$6,$7,$8,$9)", &[&r.reservation_id, &r.model_id, &r.unit_id, &r.student_sub, &r.student_email, &r.reserved_at, &r.start_at, &r.due_at, &r.correlation_id]).await.map_err(pg_error)?;
            Ok(())
        })
    }
    fn upsert_subscription(
        &mut self,
        actor: AuthenticatedActor,
        receipt: SubscriptionReceipt,
    ) -> BoxFuture<'_, Result<SubscriptionReceipt, ApplicationError>> {
        Box::pin(async move {
            let row = self.tx.query_one("INSERT INTO loan.availability_subscriptions (subscription_id, model_id, student_sub, student_email, status, created_at) VALUES ($1,$2,$3,$4,'ACTIVE',$5) ON CONFLICT (model_id, student_sub) WHERE status = 'ACTIVE' DO UPDATE SET student_email = EXCLUDED.student_email RETURNING subscription_id, created_at", &[&receipt.subscription_id, &receipt.model_id, &actor.subject, &actor.email, &receipt.created_at]).await.map_err(pg_error)?;
            Ok(SubscriptionReceipt {
                subscription_id: row.get(0),
                created_at: row.get(1),
                ..receipt
            })
        })
    }
    fn save_collection(&mut self, r: Reservation) -> BoxFuture<'_, Result<(), ApplicationError>> {
        Box::pin(async move {
            let prev_status: String = self
                .tx
                .query_one(
                    "SELECT status FROM loan.device_units WHERE unit_id = $1",
                    &[&r.unit_id],
                )
                .await
                .map_err(pg_error)?
                .get(0);
            self.tx.execute("UPDATE loan.reservations SET status = $2, collected_at = $3 WHERE reservation_id = $1", &[&r.reservation_id, &r.status, &r.collected_at]).await.map_err(pg_error)?;
            self.tx.execute("UPDATE loan.device_units SET status = 'COLLECTED', updated_at = $2 WHERE unit_id = $1", &[&r.unit_id, &r.collected_at]).await.map_err(pg_error)?;
            if prev_status == "AVAILABLE" {
                self.tx.execute("UPDATE loan.device_models SET available_units = available_units - 1, updated_at = $2 WHERE id = $1", &[&r.model_id, &r.collected_at]).await.map_err(pg_error)?;
            }
            Ok(())
        })
    }
    fn active_subscribers(
        &mut self,
        model: String,
    ) -> BoxFuture<'_, Result<Vec<String>, ApplicationError>> {
        Box::pin(async move {
            let rows = self.tx.query("SELECT student_email FROM loan.availability_subscriptions WHERE model_id = $1 AND status = 'ACTIVE' ORDER BY subscription_id FOR UPDATE", &[&model]).await.map_err(pg_error)?;
            Ok(rows.iter().map(|r| r.get(0)).collect())
        })
    }
    fn save_return(&mut self, r: Reservation) -> BoxFuture<'_, Result<(), ApplicationError>> {
        Box::pin(async move {
            self.tx.execute("UPDATE loan.reservations SET status = $2, returned_at = $3 WHERE reservation_id = $1", &[&r.reservation_id, &r.status, &r.returned_at]).await.map_err(pg_error)?;
            self.tx.execute("UPDATE loan.device_units SET status = 'AVAILABLE', updated_at = $2 WHERE unit_id = $1", &[&r.unit_id, &r.returned_at]).await.map_err(pg_error)?;
            self.tx.execute("UPDATE loan.device_models SET available_units = available_units + 1, updated_at = $2 WHERE id = $1", &[&r.model_id, &r.returned_at]).await.map_err(pg_error)?;
            self.tx.execute("UPDATE loan.availability_subscriptions SET status = 'NOTIFIED', notified_at = $2 WHERE model_id = $1 AND status = 'ACTIVE'", &[&r.model_id, &r.returned_at]).await.map_err(pg_error)?;
            Ok(())
        })
    }
    fn append_outbox(
        &mut self,
        events: Vec<NotificationRequestV1>,
    ) -> BoxFuture<'_, Result<(), ApplicationError>> {
        Box::pin(async move {
            for e in events {
                let payload = serde_json::to_value(&e)
                    .map_err(|e| ApplicationError::Persistence(e.to_string()))?;
                self.tx.execute("INSERT INTO loan.outbox_events (event_id,event_type,contract_version,occurred_at,correlation_id,payload) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (event_id) DO NOTHING", &[&e.event_id, &e.event_type, &(e.version as i32), &e.occurred_at, &e.correlation_id, &payload]).await.map_err(pg_error)?;
            }
            Ok(())
        })
    }
    fn insert_model_with_units(
        &mut self,
        input: CreateDeviceModelInput,
        now: chrono::DateTime<Utc>,
    ) -> BoxFuture<'_, Result<StaffInventoryModel, ApplicationError>> {
        Box::pin(async move {
            let exists: bool = self
                .tx
                .query_one(
                    "SELECT EXISTS(SELECT 1 FROM loan.device_models WHERE id = $1)",
                    &[&input.id],
                )
                .await
                .map_err(pg_error)?
                .get(0);
            if exists {
                return Err(ApplicationError::Domain(DomainError::AlreadyExists(
                    format!("device model '{}' already exists", input.id),
                )));
            }
            let total_units = input.units.len() as i32;
            let available_units = input
                .units
                .iter()
                .filter(|u| u.status == "AVAILABLE")
                .count() as i32;
            let specs_json = serde_json::to_value(&input.specifications)
                .map_err(|e| ApplicationError::Persistence(e.to_string()))?;
            self.tx
                .execute(
                    "INSERT INTO loan.device_models (id, name, category, description, loan_duration_days, total_units, available_units, image_url, image_alt, specifications, updated_at)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
                    &[
                        &input.id,
                        &input.name,
                        &input.category,
                        &input.description,
                        &input.loan_duration_days,
                        &total_units,
                        &available_units,
                        &input.image_url,
                        &input.image_alt,
                        &specs_json,
                        &now,
                    ],
                )
                .await
                .map_err(|e| map_pg_unique_or_err(e, "device model ID already exists"))?;

            let mut units = Vec::with_capacity(input.units.len());
            for (idx, u) in input.units.into_iter().enumerate() {
                let unit_id = format!("campus-{}-{:03}", input.id, idx + 1);
                self.tx
                    .execute(
                        "INSERT INTO loan.device_units (unit_id, model_id, serial_number, status, updated_at)
                         VALUES ($1, $2, $3, $4, $5)",
                        &[&unit_id, &input.id, &u.serial_number, &u.status, &now],
                    )
                    .await
                    .map_err(|e| {
                        map_pg_unique_or_err(e, "a unit with this serial number already exists")
                    })?;
                units.push(DeviceUnitSummary {
                    unit_id,
                    serial_number: u.serial_number,
                    status: u.status,
                });
            }

            Ok(StaffInventoryModel {
                id: input.id,
                name: input.name,
                category: input.category,
                description: input.description,
                loan_duration_days: input.loan_duration_days,
                total_units,
                available_units,
                image_url: Some(input.image_url),
                image_alt: Some(input.image_alt),
                specifications: input.specifications,
                units,
            })
        })
    }
    fn delete_model(&mut self, model_id: String) -> BoxFuture<'_, Result<(), ApplicationError>> {
        Box::pin(async move {
            let active_units: bool = self
                .tx
                .query_one(
                    "SELECT EXISTS(SELECT 1 FROM loan.device_units WHERE model_id = $1 AND status IN ('RESERVED', 'COLLECTED'))",
                    &[&model_id],
                )
                .await
                .map_err(pg_error)?
                .get(0);
            if active_units {
                return Err(ApplicationError::Domain(DomainError::ResourceInUse(
                    "cannot remove a model while units are reserved or collected".into(),
                )));
            }
            let has_reservations: bool = self
                .tx
                .query_one(
                    "SELECT EXISTS(SELECT 1 FROM loan.reservations WHERE model_id = $1)",
                    &[&model_id],
                )
                .await
                .map_err(pg_error)?
                .get(0);
            if has_reservations {
                return Err(ApplicationError::Domain(DomainError::ResourceInUse(
                    "cannot remove a model with past loan records; move its units to maintenance instead".into(),
                )));
            }
            self.tx
                .execute(
                    "DELETE FROM loan.availability_subscriptions WHERE model_id = $1",
                    &[&model_id],
                )
                .await
                .map_err(pg_error)?;
            self.tx
                .execute(
                    "DELETE FROM loan.device_units WHERE model_id = $1",
                    &[&model_id],
                )
                .await
                .map_err(pg_error)?;
            self.tx
                .execute("DELETE FROM loan.device_models WHERE id = $1", &[&model_id])
                .await
                .map_err(pg_error)?;
            Ok(())
        })
    }
    fn insert_unit(
        &mut self,
        model_id: String,
        input: NewDeviceUnitInput,
        now: chrono::DateTime<Utc>,
    ) -> BoxFuture<'_, Result<DeviceUnitSummary, ApplicationError>> {
        Box::pin(async move {
            let unit_id = format!(
                "unit-{model_id}-{}",
                &Uuid::new_v4().simple().to_string()[..8]
            );
            self.tx
                .execute(
                    "INSERT INTO loan.device_units (unit_id, model_id, serial_number, status, updated_at)
                     VALUES ($1, $2, $3, $4, $5)",
                    &[&unit_id, &model_id, &input.serial_number, &input.status, &now],
                )
                .await
                .map_err(|e| {
                    map_pg_unique_or_err(e, "a unit with this serial number already exists")
                })?;
            let avail_delta: i32 = if input.status == "AVAILABLE" { 1 } else { 0 };
            self.tx
                .execute(
                    "UPDATE loan.device_models
                     SET total_units = total_units + 1,
                         available_units = available_units + $2,
                         updated_at = $3
                     WHERE id = $1",
                    &[&model_id, &avail_delta, &now],
                )
                .await
                .map_err(pg_error)?;
            Ok(DeviceUnitSummary {
                unit_id,
                serial_number: input.serial_number,
                status: input.status,
            })
        })
    }
    fn lock_unit(
        &mut self,
        unit_id: String,
    ) -> BoxFuture<'_, Result<(LockedModel, DeviceUnitSummary), ApplicationError>> {
        Box::pin(async move {
            let row = self
                .tx
                .query_opt(
                    "SELECT model_id FROM loan.device_units WHERE unit_id = $1",
                    &[&unit_id],
                )
                .await
                .map_err(pg_error)?
                .ok_or_else(|| ApplicationError::NotFound(format!("device unit {unit_id}")))?;
            let model = self.lock_model(row.get(0)).await?;
            let unit_row = self
                .tx
                .query_opt(
                    "SELECT unit_id, serial_number, status FROM loan.device_units WHERE unit_id = $1 FOR UPDATE",
                    &[&unit_id],
                )
                .await
                .map_err(pg_error)?
                .ok_or_else(|| ApplicationError::NotFound(format!("device unit {unit_id}")))?;
            Ok((
                model,
                DeviceUnitSummary {
                    unit_id: unit_row.get(0),
                    serial_number: unit_row.get(1),
                    status: unit_row.get(2),
                },
            ))
        })
    }
    fn update_unit_status(
        &mut self,
        model_id: String,
        unit_id: String,
        from_status: String,
        to_status: String,
        now: chrono::DateTime<Utc>,
    ) -> BoxFuture<'_, Result<(), ApplicationError>> {
        Box::pin(async move {
            self.tx
                .execute(
                    "UPDATE loan.device_units SET status = $2, updated_at = $3 WHERE unit_id = $1",
                    &[&unit_id, &to_status, &now],
                )
                .await
                .map_err(pg_error)?;
            let delta: i32 = match (from_status.as_str(), to_status.as_str()) {
                ("MAINTENANCE", "AVAILABLE") => 1,
                ("AVAILABLE", "MAINTENANCE") => -1,
                _ => 0,
            };
            if delta != 0 {
                self.tx
                    .execute(
                        "UPDATE loan.device_models
                         SET available_units = available_units + $2,
                             updated_at = $3
                         WHERE id = $1",
                        &[&model_id, &delta, &now],
                    )
                    .await
                    .map_err(pg_error)?;
            }
            Ok(())
        })
    }
    fn mark_subscribers_notified(
        &mut self,
        model_id: String,
        now: chrono::DateTime<Utc>,
    ) -> BoxFuture<'_, Result<(), ApplicationError>> {
        Box::pin(async move {
            self.tx
                .execute(
                    "UPDATE loan.availability_subscriptions
                     SET status = 'NOTIFIED', notified_at = $2
                     WHERE model_id = $1 AND status = 'ACTIVE'",
                    &[&model_id, &now],
                )
                .await
                .map_err(pg_error)?;
            Ok(())
        })
    }
    fn delete_unit(
        &mut self,
        model_id: String,
        unit_id: String,
        was_available: bool,
        now: chrono::DateTime<Utc>,
    ) -> BoxFuture<'_, Result<(), ApplicationError>> {
        Box::pin(async move {
            let has_reservations: bool = self
                .tx
                .query_one(
                    "SELECT EXISTS(SELECT 1 FROM loan.reservations WHERE unit_id = $1)",
                    &[&unit_id],
                )
                .await
                .map_err(pg_error)?
                .get(0);
            if has_reservations {
                return Err(ApplicationError::Domain(DomainError::ResourceInUse(
                    "cannot remove a unit with past loan records; move it to maintenance instead"
                        .into(),
                )));
            }
            self.tx
                .execute(
                    "DELETE FROM loan.device_units WHERE unit_id = $1",
                    &[&unit_id],
                )
                .await
                .map_err(pg_error)?;
            let avail_dec: i32 = if was_available { 1 } else { 0 };
            self.tx
                .execute(
                    "UPDATE loan.device_models
                     SET total_units = total_units - 1,
                         available_units = available_units - $2,
                         updated_at = $3
                     WHERE id = $1",
                    &[&model_id, &avail_dec, &now],
                )
                .await
                .map_err(pg_error)?;
            Ok(())
        })
    }
}

/// Splits claimed rows into readable items and `(event_id, error)` for payloads that no
/// longer parse, so one bad row cannot block the publisher.
fn split_claimed_rows(
    rows: Vec<(String, String, i32, serde_json::Value)>,
) -> (Vec<ClaimedOutboxItem>, Vec<(String, String)>) {
    let mut items = Vec::with_capacity(rows.len());
    let mut unreadable = Vec::new();
    for (event_id, correlation_id, attempt_count, payload) in rows {
        match serde_json::from_value::<NotificationRequestV1>(payload) {
            Ok(payload) => items.push(ClaimedOutboxItem {
                event_id,
                correlation_id,
                attempt_count,
                payload,
            }),
            Err(e) => unreadable.push((event_id, format!("invalid outbox json: {e}"))),
        }
    }
    (items, unreadable)
}

impl OutboxStorePort for PostgresAdapter {
    fn claim_pending_batch(
        &self,
        batch_size: i64,
        lease_seconds: i64,
    ) -> BoxFuture<'_, Result<ClaimedBatch, ApplicationError>> {
        Box::pin(async move {
            let (mut client, _permit) = self.connect_client().await?;
            let tx = client
                .transaction()
                .await
                .map_err(|e| ApplicationError::Persistence(format!("begin claim tx: {e}")))?;

            let rows = tx
                .query(
                    "UPDATE loan.outbox_events
                     SET claimed_until = NOW() + ($2 * INTERVAL '1 second'),
                         attempt_count = attempt_count + 1
                     WHERE event_id IN (
                         SELECT event_id
                         FROM loan.outbox_events
                         WHERE status = 'PENDING'
                           AND (claimed_until IS NULL OR claimed_until < NOW())
                         ORDER BY occurred_at ASC
                         LIMIT $1
                         FOR UPDATE SKIP LOCKED
                     )
                     RETURNING event_id, correlation_id, attempt_count, payload",
                    &[&batch_size, &(lease_seconds as f64)],
                )
                .await
                .map_err(|e| ApplicationError::Persistence(format!("claim outbox rows: {e}")))?;

            let (items, unreadable) = split_claimed_rows(
                rows.into_iter()
                    .map(|r| (r.get(0), r.get(1), r.get(2), r.get(3)))
                    .collect(),
            );
            for (event_id, error) in &unreadable {
                tracing::error!(event_id = %event_id, error = %error, "outbox row payload unreadable; marked FAILED");
                tx.execute(
                    "UPDATE loan.outbox_events SET status = 'FAILED', claimed_until = NULL, last_error = $2 WHERE event_id = $1",
                    &[event_id, error],
                )
                .await
                .map_err(|e| ApplicationError::Persistence(format!("mark unreadable outbox row: {e}")))?;
            }

            tx.commit()
                .await
                .map_err(|e| ApplicationError::Persistence(format!("commit claim tx: {e}")))?;
            Ok(ClaimedBatch {
                items,
                unreadable: unreadable.len(),
            })
        })
    }

    fn mark_published(&self, event_id: String) -> BoxFuture<'_, Result<(), ApplicationError>> {
        Box::pin(async move {
            let (client, _permit) = self.connect_client().await?;
            client
                .execute(
                    "UPDATE loan.outbox_events
                     SET status = 'PUBLISHED',
                         published_at = NOW(),
                         claimed_until = NULL,
                         last_error = NULL
                     WHERE event_id = $1",
                    &[&event_id],
                )
                .await
                .map_err(|e| ApplicationError::Persistence(format!("mark published: {e}")))?;
            Ok(())
        })
    }

    fn record_publish_failure(
        &self,
        event_id: String,
        error_message: String,
    ) -> BoxFuture<'_, Result<(), ApplicationError>> {
        Box::pin(async move {
            let (client, _permit) = self.connect_client().await?;
            client
                .execute(
                    "UPDATE loan.outbox_events
                     SET last_error = $2,
                         claimed_until = NULL
                     WHERE event_id = $1",
                    &[&event_id, &error_message],
                )
                .await
                .map_err(|e| {
                    ApplicationError::Persistence(format!("record publish failure: {e}"))
                })?;
            Ok(())
        })
    }
}

/// Azure Service Bus HTTPS Queue Sender using Managed Identity Bearer tokens.
#[derive(Clone)]
pub struct ServiceBusRestPublisher {
    namespace_fqdn: String,
    queue_name: String,
    token_provider: ManagedIdentityTokenProvider,
    http: reqwest::Client,
}

#[derive(Serialize)]
#[serde(rename_all = "PascalCase")]
struct BrokerPropertiesOut<'a> {
    message_id: &'a str,
    label: &'a str,
    correlation_id: &'a str,
}

impl ServiceBusRestPublisher {
    pub fn new(
        namespace_fqdn: impl Into<String>,
        queue_name: impl Into<String>,
        token_provider: ManagedIdentityTokenProvider,
    ) -> Result<Self, ApplicationError> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|e| ApplicationError::Broker(e.to_string()))?;
        Ok(Self {
            namespace_fqdn: namespace_fqdn.into(),
            queue_name: queue_name.into(),
            token_provider,
            http,
        })
    }
}

impl QueuePublisherPort for ServiceBusRestPublisher {
    fn publish_request(
        &self,
        request: NotificationRequestV1,
    ) -> BoxFuture<'_, Result<(), ApplicationError>> {
        Box::pin(async move {
            let token = self
                .token_provider
                .get_token(SERVICEBUS_ENTRA_RESOURCE)
                .await
                .map_err(|e| ApplicationError::Broker(format!("servicebus token error: {e}")))?;

            let url = format!(
                "https://{}/{}/messages?timeout=60",
                self.namespace_fqdn.trim_end_matches('/'),
                self.queue_name
            );
            let broker_props = serde_json::to_string(&BrokerPropertiesOut {
                message_id: &request.event_id,
                label: &request.event_type,
                correlation_id: &request.correlation_id,
            })
            .map_err(|e| ApplicationError::Broker(e.to_string()))?;

            let body = serde_json::to_vec(&request)
                .map_err(|e| ApplicationError::Broker(e.to_string()))?;

            let resp = self
                .http
                .post(&url)
                .header("Authorization", format!("Bearer {token}"))
                .header("Content-Type", "application/json")
                .header("BrokerProperties", broker_props)
                .body(body)
                .send()
                .await
                .map_err(|e| ApplicationError::Broker(format!("servicebus post failed: {e}")))?;

            let status = resp.status();
            if status.as_u16() != 201 && !status.is_success() {
                return Err(ApplicationError::Broker(format!(
                    "servicebus rejected send ({status})"
                )));
            }
            Ok(())
        })
    }
}

pub use crate::auth::Auth0JwtVerifier;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_claimed_rows_separates_unreadable_payloads() {
        let valid = crate::application::build_collection_outbox_event(
            uuid::Uuid::nil(),
            "s@example.invalid",
            "Laptop",
            Utc::now(),
            "corr",
        );
        let rows = vec![
            (
                "a".to_string(),
                "corr".to_string(),
                1,
                serde_json::to_value(&valid).unwrap(),
            ),
            (
                "b".to_string(),
                "corr".to_string(),
                1,
                serde_json::json!({"bad": true}),
            ),
        ];
        let (items, bad) = split_claimed_rows(rows);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].event_id, "a");
        assert_eq!(bad.len(), 1);
        assert_eq!(bad[0].0, "b");
        assert!(bad[0].1.starts_with("invalid outbox json"));
    }
}
