-- Change Records: an index of uploaded .html change reports.
-- The report files themselves live in object storage (Neon Object Storage when the
-- site is configured for it, Netlify Blobs otherwise); this table is the
-- searchable metadata index for them.
CREATE TABLE change_records (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  uploaded_by_uid TEXT NOT NULL,
  uploaded_by_email TEXT,
  source_tool TEXT NOT NULL DEFAULT '',
  commit_sha TEXT,
  sha256 TEXT NOT NULL,
  -- Full object path, e.g. change-records/2026/chg_20261226_4f7a2b90.html
  storage_key TEXT NOT NULL,
  -- Which object store holds the file: 'neon' or 'blobs'.
  storage_backend TEXT NOT NULL DEFAULT 'neon',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  -- Year folder inside the storage path.
  year INTEGER NOT NULL
);

CREATE INDEX change_records_created_idx ON change_records (created_at DESC);
CREATE INDEX change_records_uploader_idx ON change_records (uploaded_by_uid);
CREATE INDEX change_records_year_idx ON change_records (year DESC);
CREATE INDEX change_records_tool_idx ON change_records (source_tool);
