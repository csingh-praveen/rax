-- What a blocked fingerprint was, so an admin can decide to allow it again
ALTER TABLE blocked_files ADD COLUMN IF NOT EXISTS filename TEXT;
ALTER TABLE blocked_files ADD COLUMN IF NOT EXISTS person_name TEXT;
ALTER TABLE blocked_files ADD COLUMN IF NOT EXISTS blocked_by INT REFERENCES users(id) ON DELETE SET NULL;
