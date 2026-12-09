-- The whole resume organised like a LinkedIn profile (summary, roles with responsibilities and projects, projects,
-- technical skills by category, education, certifications, other sections). Rebuilt when the resume text changes.
ALTER TABLE persons ADD COLUMN IF NOT EXISTS resume_profile JSONB;
