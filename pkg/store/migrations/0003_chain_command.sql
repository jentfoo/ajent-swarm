-- Chains gain an optional pre-delivery command whose output rides the child
-- line.
ALTER TABLE chains ADD COLUMN command TEXT NOT NULL DEFAULT '';
