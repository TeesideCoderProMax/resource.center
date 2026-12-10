-- Add explicit loan start timestamp for future-date calendar scheduling and overlap indexes.
ALTER TABLE loan.reservations ADD COLUMN IF NOT EXISTS start_at TIMESTAMPTZ;
UPDATE loan.reservations SET start_at = reserved_at WHERE start_at IS NULL;
ALTER TABLE loan.reservations ALTER COLUMN start_at SET NOT NULL;
ALTER TABLE loan.reservations ADD CONSTRAINT reservation_window_valid
    CHECK (isfinite(start_at) AND isfinite(due_at) AND due_at > start_at);
CREATE INDEX IF NOT EXISTS idx_reservations_unit_active_window
    ON loan.reservations (unit_id, start_at, due_at)
    WHERE status IN ('RESERVED', 'COLLECTED');
CREATE INDEX IF NOT EXISTS idx_reservations_model_active_window
    ON loan.reservations (model_id, start_at, due_at)
    WHERE status IN ('RESERVED', 'COLLECTED');
