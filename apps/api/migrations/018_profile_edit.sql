-- A role's responsibilities, environment and projects as edited in the app (null = taken from the resume)
ALTER TABLE employment_entries ADD COLUMN IF NOT EXISTS details JSONB;
