-- Revert model maximum loan period to 2 days (1–2 whole days).
-- Existing reservation due_at timestamps remain unchanged.
ALTER TABLE loan.device_models DROP CONSTRAINT device_models_loan_duration_days_check;
ALTER TABLE loan.device_models ALTER COLUMN loan_duration_days SET DEFAULT 2;
UPDATE loan.device_models SET loan_duration_days = LEAST(loan_duration_days, 2);
ALTER TABLE loan.device_models ADD CONSTRAINT device_models_loan_duration_days_check
    CHECK (loan_duration_days BETWEEN 1 AND 2);
