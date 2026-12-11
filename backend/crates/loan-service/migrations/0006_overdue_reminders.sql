-- Migration 0006: Track overdue reminder delivery on collected reservations
ALTER TABLE loan.reservations
    ADD COLUMN IF NOT EXISTS overdue_reminded_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_reservations_overdue_unreminded
    ON loan.reservations (due_at ASC)
    WHERE status = 'COLLECTED' AND overdue_reminded_at IS NULL;
