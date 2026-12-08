-- Role-folder archives: "NN Role name/" holds resumes repurposed for a client JD, "NN Role name/Others/" holds the originals
ALTER TABLE documents ADD COLUMN IF NOT EXISTS variant TEXT CHECK (variant IN ('original','repurposed'));
ALTER TABLE documents ADD COLUMN IF NOT EXISTS role_folder TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS role_name TEXT;
CREATE INDEX IF NOT EXISTS documents_role_folder_idx ON documents (role_folder, variant) WHERE role_folder IS NOT NULL;
-- what the profile was built from: an original resume wins over a repurposed one whatever the file dates
ALTER TABLE persons ADD COLUMN IF NOT EXISTS profile_basis TEXT CHECK (profile_basis IN ('original','repurposed'));
