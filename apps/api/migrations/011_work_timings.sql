-- Work timings per requirement (client shift, hours, time zone, days)
ALTER TABLE requirements ADD COLUMN IF NOT EXISTS work_shift TEXT;          -- general | us | uk | apac | night | rotational | flexible
ALTER TABLE requirements ADD COLUMN IF NOT EXISTS work_start TEXT;          -- "14:00"
ALTER TABLE requirements ADD COLUMN IF NOT EXISTS work_end TEXT;            -- "23:00"
ALTER TABLE requirements ADD COLUMN IF NOT EXISTS work_timezone TEXT;       -- IST, EST, GMT ...
ALTER TABLE requirements ADD COLUMN IF NOT EXISTS work_days TEXT;           -- "Mon-Fri"
ALTER TABLE requirements ADD COLUMN IF NOT EXISTS work_timing_notes TEXT;   -- "4 hours overlap with EST", "weekend support on rotation"
