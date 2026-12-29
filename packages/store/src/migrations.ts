import type { DatabaseSync } from 'node:sqlite';

/**
 * Numbered schema migrations. Append only: never edit a migration that has shipped; add a new one.
 * Each runs in its own transaction; a backup of the file is taken before any pending one runs.
 */
export interface Migration {
  version: number;
  name: string;
  up: string | ((db: DatabaseSync) => void);
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial schema',
    up: `
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  path_key TEXT NOT NULL UNIQUE,
  trusted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_opened_at INTEGER
);

CREATE TABLE agents (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  spec TEXT NOT NULL,
  status TEXT NOT NULL,
  branch TEXT,
  worktree_path TEXT,
  base_ref TEXT,
  session_id TEXT,
  attempt_group TEXT,
  summary TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX agents_project ON agents(project_id);
CREATE INDEX agents_attempt_group ON agents(attempt_group);

CREATE TABLE subagents (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  status TEXT NOT NULL,
  tier TEXT,
  model TEXT,
  started_at INTEGER,
  ended_at INTEGER,
  data TEXT NOT NULL,
  PRIMARY KEY (agent_id, id)
);

CREATE TABLE events (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  ts INTEGER NOT NULL,
  data TEXT NOT NULL,
  raw TEXT,
  PRIMARY KEY (agent_id, seq)
);
CREATE INDEX events_ts ON events(ts);

CREATE TABLE event_summaries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  from_seq INTEGER NOT NULL,
  to_seq INTEGER NOT NULL,
  from_ts INTEGER NOT NULL,
  to_ts INTEGER NOT NULL,
  count INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX event_summaries_agent ON event_summaries(agent_id, from_seq);

CREATE TABLE usage_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
  subagent_id TEXT,
  ts INTEGER NOT NULL,
  model TEXT,
  input INTEGER NOT NULL DEFAULT 0,
  output INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  cache_creation INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX usage_ts ON usage_samples(ts);
CREATE INDEX usage_agent ON usage_samples(agent_id);

CREATE TABLE review_comments (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  line INTEGER,
  body TEXT NOT NULL,
  sent INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX review_comments_agent ON review_comments(agent_id, created_at);

CREATE TABLE review_viewed (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  viewed_at INTEGER NOT NULL,
  PRIMARY KEY (agent_id, path)
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE ui_state (
  key TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE artifacts (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  location TEXT NOT NULL,
  dir TEXT NOT NULL,
  dir_key TEXT NOT NULL UNIQUE,
  version INTEGER NOT NULL,
  meta TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX artifacts_project ON artifacts(project_id, kind);

CREATE TABLE artifact_uses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  op TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX artifact_uses_artifact ON artifact_uses(artifact_id, ts);
CREATE INDEX artifact_uses_agent ON artifact_uses(agent_id, ts);

CREATE TABLE extensions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE custom_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE secrets (
  key TEXT PRIMARY KEY,
  ciphertext BLOB NOT NULL,
  updated_at INTEGER NOT NULL
);
`,
  },
  {
    version: 2,
    name: 'review comment side',
    // Which side of the diff a comment's line number refers to; existing comments were all new-side.
    up: `ALTER TABLE review_comments ADD COLUMN side TEXT NOT NULL DEFAULT 'new' CHECK (side IN ('old', 'new'));`,
  },
  {
    version: 3,
    name: 'archived agents',
    // Merged, discarded, completed and hand-archived agents keep their row, summary and events.
    // NULL archived_at = on the Wall. The summary's `archived` field mirrors these columns.
    up: `
ALTER TABLE agents ADD COLUMN archived_at INTEGER;
ALTER TABLE agents ADD COLUMN archive_reason TEXT CHECK (archive_reason IN ('merged', 'discarded', 'completed', 'archived-by-user'));
ALTER TABLE agents ADD COLUMN merge_commit TEXT;
CREATE INDEX agents_archived ON agents(archived_at DESC, id DESC) WHERE archived_at IS NOT NULL;
`,
  },
  {
    version: 4,
    name: 'daily usage rollup',
    // Token samples older than the retention window are summed into one row per local day,
    // project and model before they are deleted, so the Usage screen can show a year.
    // `day`: days since 1970-01-01 in local time at rollup; '' project / model = unknown.
    up: `
CREATE TABLE usage_daily (
  day INTEGER NOT NULL,
  project_id TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  input INTEGER NOT NULL DEFAULT 0,
  output INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  cache_creation INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, project_id, model)
);
CREATE INDEX agents_created ON agents(created_at);
`,
  },
  {
    version: 5,
    name: 'reviewer comments',
    // A reviewer agent's findings become review comments (ADR 0034): who wrote each, and its severity.
    up: `
ALTER TABLE review_comments ADD COLUMN author TEXT NOT NULL DEFAULT 'user' CHECK (author IN ('user', 'reviewer'));
ALTER TABLE review_comments ADD COLUMN severity TEXT CHECK (severity IS NULL OR severity IN ('blocker', 'major', 'minor'));
`,
  },
  {
    version: 6,
    name: 'flow events',
    // Moments of an agent's flow (Usage › Flow, the board header): ids, kinds, times and one small
    // number; never titles, goals or paths. Go with the agent ("Delete permanently", its project
    // removed); archived agents keep them. Local only: nothing here is ever sent.
    up: `
CREATE TABLE flow_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('started', 'submitted', 'gate_verified', 'gate_needs_person', 'gate_failed', 'feedback_sent', 'pr_opened', 'merged', 'discarded', 'archived', 'card_approved', 'card_started')),
  at INTEGER NOT NULL,
  value INTEGER,
  board_id TEXT,
  card_id TEXT
);
CREATE INDEX flow_events_agent ON flow_events(agent_id, at);
CREATE INDEX flow_events_at ON flow_events(at);
CREATE INDEX flow_events_board ON flow_events(board_id) WHERE board_id IS NOT NULL;
`,
  },
  {
    version: 7,
    name: 'schedules',
    // Saved Spawns that start at set times while oIDE is open (ADR 0039, Schedules). Local to this
    // machine, never read from a repository. `data` is the whole Schedule (spec, rule, last run);
    // a removed project takes its schedules with it.
    up: `
CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1,
  next_run_at INTEGER,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS schedules_next ON schedules(next_run_at) WHERE enabled = 1;
`,
  },
  {
    version: 8,
    name: 'flow events: flaky checks',
    // `checks_flaky` (a gate's checks that failed, then passed on the rerun; `value` = how many). SQLite
    // cannot change a CHECK constraint in place: the table is rebuilt with its rows and indexes.
    up: `
CREATE TABLE flow_events_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('started', 'submitted', 'gate_verified', 'gate_needs_person', 'gate_failed', 'feedback_sent', 'pr_opened', 'merged', 'discarded', 'archived', 'card_approved', 'card_started', 'checks_flaky')),
  at INTEGER NOT NULL,
  value INTEGER,
  board_id TEXT,
  card_id TEXT
);
INSERT INTO flow_events_new (id, agent_id, project_id, kind, at, value, board_id, card_id)
  SELECT id, agent_id, project_id, kind, at, value, board_id, card_id FROM flow_events;
DROP TABLE flow_events;
ALTER TABLE flow_events_new RENAME TO flow_events;
CREATE INDEX flow_events_agent ON flow_events(agent_id, at);
CREATE INDEX flow_events_at ON flow_events(at);
CREATE INDEX flow_events_board ON flow_events(board_id) WHERE board_id IS NOT NULL;
`,
  },
  {
    version: 9,
    name: 'flow events: budget hits',
    // Budget per card (ADR 0039): a `budget_hit` flow moment when an unattended agent goes over its
    // budget and oIDE pauses it. SQLite cannot change a CHECK constraint in place: the table is rebuilt
    // with its rows and indexes.
    up: `
CREATE TABLE flow_events_v9 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('started', 'submitted', 'gate_verified', 'gate_needs_person', 'gate_failed', 'feedback_sent', 'pr_opened', 'merged', 'discarded', 'archived', 'card_approved', 'card_started', 'checks_flaky', 'budget_hit')),
  at INTEGER NOT NULL,
  value INTEGER,
  board_id TEXT,
  card_id TEXT
);
INSERT INTO flow_events_v9 (id, agent_id, project_id, kind, at, value, board_id, card_id)
  SELECT id, agent_id, project_id, kind, at, value, board_id, card_id FROM flow_events;
DROP TABLE flow_events;
ALTER TABLE flow_events_v9 RENAME TO flow_events;
CREATE INDEX flow_events_agent ON flow_events(agent_id, at);
CREATE INDEX flow_events_at ON flow_events(at);
CREATE INDEX flow_events_board ON flow_events(board_id) WHERE board_id IS NOT NULL;
`,
  },
  {
    version: 10,
    name: 'flow events: what produced a gate verdict',
    // Gate ends record the oIDE version that ran the gate and the short hash of the checks list it used,
    // so Usage › Flow can split first-pass yield by oIDE version and by checks list. Versions and hashes
    // only; local, never sent. Older rows have neither (NULL).
    up: `
ALTER TABLE flow_events ADD COLUMN oide_version TEXT;
ALTER TABLE flow_events ADD COLUMN checks_list TEXT;
`,
  },
  {
    version: 11,
    name: 'flow events: rounds not caused by the branch',
    // `not_branch` (a round on check failures that main has too, or a no-change answer to one). The table is
    // rebuilt with its rows, columns (version 10's included) and indexes, as in versions 8 and 9.
    up: `
CREATE TABLE flow_events_v11 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('started', 'submitted', 'gate_verified', 'gate_needs_person', 'gate_failed', 'feedback_sent', 'pr_opened', 'merged', 'discarded', 'archived', 'card_approved', 'card_started', 'checks_flaky', 'budget_hit', 'not_branch')),
  at INTEGER NOT NULL,
  value INTEGER,
  board_id TEXT,
  card_id TEXT,
  oide_version TEXT,
  checks_list TEXT
);
INSERT INTO flow_events_v11 (id, agent_id, project_id, kind, at, value, board_id, card_id, oide_version, checks_list)
  SELECT id, agent_id, project_id, kind, at, value, board_id, card_id, oide_version, checks_list FROM flow_events;
DROP TABLE flow_events;
ALTER TABLE flow_events_v11 RENAME TO flow_events;
CREATE INDEX flow_events_agent ON flow_events(agent_id, at);
CREATE INDEX flow_events_at ON flow_events(at);
CREATE INDEX flow_events_board ON flow_events(board_id) WHERE board_id IS NOT NULL;
`,
  },
  {
    version: 12,
    name: 'flow events: where a landing spent its time',
    // A `merged` event the landing queue made keeps how long the agent spent in each state from Verified to merged
    // (`FlowLanding` as JSON: states, hold reasons, milliseconds and a count; no names or paths). NULL for every
    // other merge and for older rows. Local, never sent.
    up: `
ALTER TABLE flow_events ADD COLUMN landing TEXT;
`,
  },
  {
    version: 13,
    name: 'flow events: agent setups',
    // `setup` (an agent's worktree setup ran; `value`: its milliseconds), for Usage › Flow's setup time per week. The
    // table is rebuilt with its rows, columns (versions 10 and 12 included) and indexes, as in version 11.
    up: `
CREATE TABLE flow_events_v13 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('started', 'submitted', 'gate_verified', 'gate_needs_person', 'gate_failed', 'feedback_sent', 'pr_opened', 'merged', 'discarded', 'archived', 'card_approved', 'card_started', 'checks_flaky', 'budget_hit', 'not_branch', 'setup')),
  at INTEGER NOT NULL,
  value INTEGER,
  board_id TEXT,
  card_id TEXT,
  oide_version TEXT,
  checks_list TEXT,
  landing TEXT
);
INSERT INTO flow_events_v13 (id, agent_id, project_id, kind, at, value, board_id, card_id, oide_version, checks_list, landing)
  SELECT id, agent_id, project_id, kind, at, value, board_id, card_id, oide_version, checks_list, landing FROM flow_events;
DROP TABLE flow_events;
ALTER TABLE flow_events_v13 RENAME TO flow_events;
CREATE INDEX flow_events_agent ON flow_events(agent_id, at);
CREATE INDEX flow_events_at ON flow_events(at);
CREATE INDEX flow_events_board ON flow_events(board_id) WHERE board_id IS NOT NULL;
`,
  },
  {
    version: 14,
    name: 'flow events: gate checks done and gate batches',
    // `checks_done` (a gate's checks run ended with an answer: submit → checks done) and `gate_batch` (a gate batch
    // ended; its `gate_batch` column holds `FlowGateBatch` as JSON), for Usage › Flow. The table is rebuilt with its
    // rows, columns and indexes, as in version 13.
    up: `
CREATE TABLE flow_events_v14 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('started', 'submitted', 'gate_verified', 'gate_needs_person', 'gate_failed', 'feedback_sent', 'pr_opened', 'merged', 'discarded', 'archived', 'card_approved', 'card_started', 'checks_flaky', 'budget_hit', 'not_branch', 'setup', 'checks_done', 'gate_batch')),
  at INTEGER NOT NULL,
  value INTEGER,
  board_id TEXT,
  card_id TEXT,
  oide_version TEXT,
  checks_list TEXT,
  landing TEXT,
  gate_batch TEXT
);
INSERT INTO flow_events_v14 (id, agent_id, project_id, kind, at, value, board_id, card_id, oide_version, checks_list, landing)
  SELECT id, agent_id, project_id, kind, at, value, board_id, card_id, oide_version, checks_list, landing FROM flow_events;
DROP TABLE flow_events;
ALTER TABLE flow_events_v14 RENAME TO flow_events;
CREATE INDEX flow_events_agent ON flow_events(agent_id, at);
CREATE INDEX flow_events_at ON flow_events(at);
CREATE INDEX flow_events_board ON flow_events(board_id) WHERE board_id IS NOT NULL;
`,
  },
  {
    version: 15,
    name: 'artifact folders',
    // ADR 0053: the person's own folders for the artifact library, in oIDE's database only (never in
    // artifact.json). An artifact sits in at most one folder; no row means the root. Its row goes with it.
    up: `
CREATE TABLE artifact_folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id TEXT REFERENCES artifact_folders(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX artifact_folders_parent ON artifact_folders(parent_id);

CREATE TABLE artifact_folder_items (
  artifact_id TEXT PRIMARY KEY REFERENCES artifacts(id) ON DELETE CASCADE,
  folder_id TEXT NOT NULL REFERENCES artifact_folders(id)
);
CREATE INDEX artifact_folder_items_folder ON artifact_folder_items(folder_id);
`,
  },
  {
    version: 16,
    name: 'flow events: waits for a slot, reviews and answers',
    // `slot_wait` (queued for a Max running slot), `review_done` (review asked → verdict) and `asked` (waiting for a
    // person's answer), each with its milliseconds in `value`, for Usage › Flow. The table is rebuilt with its rows,
    // columns and indexes, as in version 14.
    up: `
CREATE TABLE flow_events_v16 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('started', 'submitted', 'gate_verified', 'gate_needs_person', 'gate_failed', 'feedback_sent', 'pr_opened', 'merged', 'discarded', 'archived', 'card_approved', 'card_started', 'checks_flaky', 'budget_hit', 'not_branch', 'setup', 'checks_done', 'gate_batch', 'slot_wait', 'review_done', 'asked')),
  at INTEGER NOT NULL,
  value INTEGER,
  board_id TEXT,
  card_id TEXT,
  oide_version TEXT,
  checks_list TEXT,
  landing TEXT,
  gate_batch TEXT
);
INSERT INTO flow_events_v16 (id, agent_id, project_id, kind, at, value, board_id, card_id, oide_version, checks_list, landing, gate_batch)
  SELECT id, agent_id, project_id, kind, at, value, board_id, card_id, oide_version, checks_list, landing, gate_batch FROM flow_events;
DROP TABLE flow_events;
ALTER TABLE flow_events_v16 RENAME TO flow_events;
CREATE INDEX flow_events_agent ON flow_events(agent_id, at);
CREATE INDEX flow_events_at ON flow_events(at);
CREATE INDEX flow_events_board ON flow_events(board_id) WHERE board_id IS NOT NULL;
`,
  },
  {
    version: 17,
    name: 'plan usage samples',
    // The history of plan-usage readings per subscription (`claude:default`, `claude:acc-…`, `codex`: Autopilot's
    // `poolMemberKey`), so quota burn per hour can be worked out. Readings only: no agent ids, no paths.
    up: `
CREATE TABLE plan_usage_samples (
  ts INTEGER NOT NULL,
  subscription TEXT NOT NULL,
  window TEXT NOT NULL,
  utilization REAL NOT NULL,
  resets_at INTEGER
);
CREATE INDEX plan_usage_samples_key ON plan_usage_samples(subscription, window, ts);
CREATE INDEX plan_usage_samples_ts ON plan_usage_samples(ts);
`,
  },
  {
    version: 18,
    name: 'flow events: which gate step sent the work back',
    // `sent_back` (a delivered send-back; `value` 0 the checks, 1 the reviewer, 2 merge conflicts), for the Autopilot
    // screen's loops. The table is rebuilt with its rows, columns and indexes, as in version 16.
    up: `
CREATE TABLE flow_events_v18 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('started', 'submitted', 'gate_verified', 'gate_needs_person', 'gate_failed', 'feedback_sent', 'pr_opened', 'merged', 'discarded', 'archived', 'card_approved', 'card_started', 'checks_flaky', 'budget_hit', 'not_branch', 'setup', 'checks_done', 'gate_batch', 'slot_wait', 'review_done', 'asked', 'sent_back')),
  at INTEGER NOT NULL,
  value INTEGER,
  board_id TEXT,
  card_id TEXT,
  oide_version TEXT,
  checks_list TEXT,
  landing TEXT,
  gate_batch TEXT
);
INSERT INTO flow_events_v18 (id, agent_id, project_id, kind, at, value, board_id, card_id, oide_version, checks_list, landing, gate_batch)
  SELECT id, agent_id, project_id, kind, at, value, board_id, card_id, oide_version, checks_list, landing, gate_batch FROM flow_events;
DROP TABLE flow_events;
ALTER TABLE flow_events_v18 RENAME TO flow_events;
CREATE INDEX flow_events_agent ON flow_events(agent_id, at);
CREATE INDEX flow_events_at ON flow_events(at);
CREATE INDEX flow_events_board ON flow_events(board_id) WHERE board_id IS NOT NULL;
`,
  },
  {
    version: 19,
    name: 'flow events: why a card waited for dispatch',
    // A `card_approved` event of a card Autopilot started keeps how long it waited on each reason from approval to
    // start (`FlowDispatch` as JSON: reasons and milliseconds; no names or paths). NULL for cards started by hand and
    // for older rows. Local, never sent.
    up: `
ALTER TABLE flow_events ADD COLUMN dispatch TEXT;
`,
  },
  {
    version: 20,
    name: 'vault',
    // The Vault (ADR 0068). `vault_header` is one row of readable JSON: how to make the keys, and the vault key wrapped
    // by them. Every other row is a random id or a sequence number and one encrypted blob, bound to its table and id:
    // names, notes, hosts, projects, agents, kinds and times are only inside the blobs.
    up: `
CREATE TABLE vault_header (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data TEXT NOT NULL
);
CREATE TABLE vault_entries (
  id TEXT PRIMARY KEY,
  data BLOB NOT NULL
);
CREATE TABLE vault_grants (
  id TEXT PRIMARY KEY,
  data BLOB NOT NULL
);
CREATE TABLE vault_log (
  seq INTEGER PRIMARY KEY,
  data BLOB NOT NULL
);
`,
  },
  {
    version: 21,
    name: 'push devices',
    // Browsers that get notifications from the web server (ADR 0069): the address of the browser's push service and the
    // device's public keys. Local, never sent to the page or the logs. `last_success_at`: the service last took a message.
    up: `
CREATE TABLE push_devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_success_at INTEGER
);
`,
  },
  {
    version: 22,
    name: 'vault requests',
    // An agent's requests to the Vault that nobody has answered yet, kept over a restart (ADR 0068). As the Vault's other
    // tables: a random id and one encrypted blob.
    up: `
CREATE TABLE vault_requests (
  id TEXT PRIMARY KEY,
  data BLOB NOT NULL
);
`,
  },
  {
    version: 23,
    name: 'vault alerts of a push device',
    // Whether the device is told that the Vault is locked and that an agent asks for access: on unless a person turns it off.
    up: `ALTER TABLE push_devices ADD COLUMN vault_alerts INTEGER NOT NULL DEFAULT 1;`,
  },
  {
    version: 24,
    name: 'vault system entries',
    // What oIDE keeps in the Vault for itself, such as the keys of custom models (ADR 0068). Not in `vault_entries`, so
    // nothing that agents can reach reads it. The id is not random: it says what the row is for (`model:<id>`), also
    // while the Vault is locked. The name and the value are only inside the blob.
    up: `
CREATE TABLE vault_system (
  id TEXT PRIMARY KEY,
  data BLOB NOT NULL
);
`,
  },
  {
    version: 25,
    name: 'held messages',
    // Messages that wait for an agent to start (in the queue, paused), kept over a restart: a JSON array, oldest first.
    // Not a column of `agents`: attached images make it large, and every summary save would write it again.
    up: `
CREATE TABLE held_messages (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  data TEXT NOT NULL
);
`,
  },
  {
    version: 26,
    name: 'a home of its own for the orchestrator',
    // It was filed under one of the person's projects, and went with it. Its agents (archived ones too: the thread is all
    // of theirs) move to a reserved row no project list shows (`ProjectsRepo.orchestratorHome`, which fills in the path).
    // Also a version an older oIDE refuses to open: it would list the row, and removing it there would delete the thread.
    up: `
INSERT INTO projects (id, name, path, path_key, trusted, created_at)
  SELECT 'oide-orchestrator', 'Orchestrator', '', 'oide:orchestrator', 0, CAST(strftime('%s', 'now') AS INTEGER) * 1000
  WHERE EXISTS (SELECT 1 FROM agents WHERE (CASE WHEN json_valid(spec) THEN json_extract(spec, '$.kind') END) = 'orchestrator');
UPDATE agents SET
    project_id = 'oide-orchestrator',
    spec = json_set(spec, '$.projectId', 'oide-orchestrator'),
    summary = CASE WHEN json_valid(summary) THEN json_set(summary, '$.projectId', 'oide-orchestrator') ELSE summary END
  WHERE (CASE WHEN json_valid(spec) THEN json_extract(spec, '$.kind') END) = 'orchestrator';
UPDATE flow_events SET project_id = 'oide-orchestrator'
  WHERE agent_id IN (SELECT id FROM agents WHERE project_id = 'oide-orchestrator');
`,
  },
  {
    version: 27,
    name: 'goal attachments',
    // What was attached to the goal of an agent that has not started, kept until the goal is sent. `data`: a JSON array.
    // `picked`: a JSON array of the path keys oIDE may copy into the agent's folder, because the person picked those files.
    // Not in `agents`, for the reason above.
    up: `
CREATE TABLE goal_attachments (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  picked TEXT NOT NULL
);
`,
  },
];
