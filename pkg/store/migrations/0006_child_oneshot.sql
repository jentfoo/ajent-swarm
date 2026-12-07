-- One-shot (cli prompted) runs: the fact rides the row, so an ended one-shot
-- still reads as one after a restart.
ALTER TABLE children ADD COLUMN oneshot INTEGER NOT NULL DEFAULT 0;
