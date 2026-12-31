export const SEARCH_SOURCES_SCHEMA = `
CREATE TABLE IF NOT EXISTS search_sources (
  id INTEGER PRIMARY KEY,
  search_id TEXT NOT NULL REFERENCES searches(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  label TEXT NOT NULL COLLATE NOCASE,
  url TEXT NOT NULL,
  state TEXT NOT NULL,
  lane TEXT,
  phase TEXT,
  cards INTEGER NOT NULL DEFAULT 0,
  related INTEGER NOT NULL DEFAULT 0,
  unrelated INTEGER NOT NULL DEFAULT 0,
  seen INTEGER NOT NULL DEFAULT 0,
  failed_reads INTEGER NOT NULL DEFAULT 0,
  full_reads INTEGER,
  partial_reads INTEGER,
  found INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL DEFAULT 0,
  merged INTEGER,
  hidden INTEGER NOT NULL DEFAULT 0,
  message TEXT,
  UNIQUE(search_id, source_id)
);
CREATE INDEX IF NOT EXISTS search_sources_page ON search_sources(search_id, id);
CREATE INDEX IF NOT EXISTS search_sources_state ON search_sources(search_id, state, phase, id);
CREATE INDEX IF NOT EXISTS search_sources_label ON search_sources(search_id, label, id);
CREATE TABLE IF NOT EXISTS search_source_queue (
  search_id TEXT NOT NULL REFERENCES searches(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  target_json TEXT NOT NULL,
  full INTEGER NOT NULL DEFAULT 0,
  completed INTEGER NOT NULL DEFAULT 0,
  failure TEXT,
  PRIMARY KEY(search_id, source_id)
);
CREATE INDEX IF NOT EXISTS search_source_history ON search_source_queue(source_id);
CREATE TABLE IF NOT EXISTS search_listing_queue (
  id INTEGER PRIMARY KEY,
  search_id TEXT NOT NULL REFERENCES searches(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  url TEXT NOT NULL,
  card_json TEXT NOT NULL,
  leased INTEGER NOT NULL DEFAULT 0,
  completed_as TEXT,
  browser_read INTEGER NOT NULL DEFAULT 0,
  UNIQUE(search_id, source_id, url)
);
CREATE INDEX IF NOT EXISTS search_listing_queue_source ON search_listing_queue(search_id, source_id, id);
CREATE INDEX IF NOT EXISTS search_listing_queue_open ON search_listing_queue(search_id, source_id, leased, id) WHERE completed_as IS NULL;
CREATE TABLE IF NOT EXISTS search_source_pages (
  search_id TEXT NOT NULL REFERENCES searches(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  url TEXT NOT NULL,
  links_json TEXT NOT NULL,
  PRIMARY KEY(search_id, source_id, url)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS search_source_navigation (
  search_id TEXT NOT NULL REFERENCES searches(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  start_url TEXT NOT NULL,
  progress_json TEXT NOT NULL,
  PRIMARY KEY(search_id, source_id, start_url)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS search_sources_finished AFTER UPDATE OF state ON searches
WHEN NEW.state IN ('stopped', 'failed') BEGIN
  UPDATE search_sources SET state = 'stopped', phase = NULL WHERE search_id = NEW.id AND state IN ('waiting', 'searching');
END;
`;
