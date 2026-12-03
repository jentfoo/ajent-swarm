-- Chains gain an option that stops the parent session once the child line
-- lands.
ALTER TABLE chains ADD COLUMN stop_parent INTEGER NOT NULL DEFAULT 0;
