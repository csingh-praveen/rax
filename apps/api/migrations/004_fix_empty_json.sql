-- Earlier builds could store an empty list as {} in JSONB columns
UPDATE persons SET education = '[]' WHERE jsonb_typeof(education) = 'object';
UPDATE requirements SET locations = '[]' WHERE jsonb_typeof(locations) = 'object';
UPDATE submissions SET match_reasons = '[]' WHERE jsonb_typeof(match_reasons) = 'object';
UPDATE resume_versions SET changes = '[]' WHERE jsonb_typeof(changes) = 'object';
