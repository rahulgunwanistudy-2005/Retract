/**
 * Forge SQL schema. Each migration is one idempotent statement, run in order by
 * `ensureSchema()` (src/forge/wiring.ts) before the first query in each runtime.
 *
 * Rules from the platform: no foreign keys, no AUTO_INCREMENT (ids are BINARY(16) UUIDs or natural
 * keys), every query path has an index, one statement per query.
 */
export const MIGRATIONS: ReadonlyArray<readonly [name: string, ddl: string]> = [
  [
    'v001_kb_page',
    `CREATE TABLE IF NOT EXISTS kb_page (
      page_id VARCHAR(32) NOT NULL PRIMARY KEY,
      space_id VARCHAR(32) NOT NULL,
      space_key VARCHAR(255) NOT NULL,
      title VARCHAR(512) NOT NULL,
      monitored BOOLEAN NOT NULL DEFAULT TRUE,
      latest_version INT NOT NULL DEFAULT 0,
      last_ingested_version INT NOT NULL DEFAULT 0,
      web_url VARCHAR(1024) NULL,
      updated_at DATETIME(3) NOT NULL,
      INDEX idx_page_space (space_key, updated_at)
    )`,
  ],
  [
    'v002_page_snapshot',
    `CREATE TABLE IF NOT EXISTS page_snapshot (
      page_id VARCHAR(32) NOT NULL,
      version INT NOT NULL,
      author_id VARCHAR(128) NULL,
      created_at DATETIME(3) NOT NULL,
      message VARCHAR(512) NULL,
      body_hash CHAR(8) NOT NULL,
      blocks_json MEDIUMTEXT NOT NULL,
      PRIMARY KEY (page_id, version)
    )`,
  ],
  [
    'v003_claim_change',
    `CREATE TABLE IF NOT EXISTS claim_change (
      id BINARY(16) NOT NULL PRIMARY KEY,
      page_id VARCHAR(32) NOT NULL,
      from_version INT NOT NULL,
      to_version INT NOT NULL,
      block_path VARCHAR(255) NOT NULL,
      old_sentence TEXT NOT NULL,
      new_sentence TEXT NULL,
      subject VARCHAR(255) NOT NULL,
      attribute VARCHAR(255) NOT NULL,
      subject_terms_json TEXT NOT NULL,
      old_value_key VARCHAR(255) NULL,
      old_value_raw VARCHAR(255) NULL,
      new_value_key VARCHAR(255) NULL,
      new_value_raw VARCHAR(255) NULL,
      value_kind VARCHAR(32) NOT NULL,
      extractor ENUM('rule','llm','rule+llm') NOT NULL,
      confidence FLOAT NOT NULL,
      suggestion ENUM('correction','change','unsure') NOT NULL DEFAULT 'unsure',
      suggestion_reason TEXT NULL,
      suggestion_signals VARCHAR(512) NULL,
      wrong_since_version INT NULL,
      wrong_since_at DATETIME(3) NULL,
      wrong_since_author VARCHAR(128) NULL,
      wrong_since_sentence TEXT NULL,
      status ENUM('pending','correction','change','ignored') NOT NULL DEFAULT 'pending',
      classified_by VARCHAR(128) NULL,
      classified_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uq_claim (page_id, to_version, block_path, old_value_key, value_kind),
      INDEX idx_claim_page_status (page_id, status)
    )`,
  ],
  [
    'v004_retraction',
    `CREATE TABLE IF NOT EXISTS retraction (
      id BINARY(16) NOT NULL PRIMARY KEY,
      claim_change_id BINARY(16) NOT NULL,
      page_id VARCHAR(32) NOT NULL,
      wrong_since_version INT NOT NULL,
      wrong_since_at DATETIME(3) NOT NULL,
      corrected_at DATETIME(3) NOT NULL,
      state ENUM('scanning','ready','remediating','closed') NOT NULL,
      n_exact INT NOT NULL DEFAULT 0,
      n_probable INT NOT NULL DEFAULT 0,
      n_possible INT NOT NULL DEFAULT 0,
      n_sent INT NOT NULL DEFAULT 0,
      n_candidates INT NOT NULL DEFAULT 0,
      created_by VARCHAR(128) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uq_retraction_claim (claim_change_id),
      INDEX idx_retraction_state (state, created_at),
      INDEX idx_retraction_page (page_id)
    )`,
  ],
  [
    'v005_comment_doc',
    `CREATE TABLE IF NOT EXISTS comment_doc (
      comment_id VARCHAR(32) NOT NULL PRIMARY KEY,
      issue_id VARCHAR(32) NOT NULL,
      issue_key VARCHAR(64) NOT NULL,
      project_id VARCHAR(32) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      author_id VARCHAR(128) NULL,
      author_kind ENUM('agent','customer','app','automation','unknown') NOT NULL,
      is_public BOOLEAN NOT NULL,
      snippet_json TEXT NULL,
      term_count INT NOT NULL,
      body_hash CHAR(8) NOT NULL,
      indexed_at DATETIME(3) NOT NULL,
      INDEX idx_comment_project (project_id, created_at),
      INDEX idx_comment_issue (issue_key),
      INDEX idx_comment_indexed (indexed_at),
      INDEX idx_comment_created (created_at)
    )`,
  ],
  [
    'v006_comment_link',
    `CREATE TABLE IF NOT EXISTS comment_link (
      comment_id VARCHAR(32) NOT NULL,
      page_id VARCHAR(32) NOT NULL,
      link_kind ENUM('confluence','help_center','short','smart_link') NOT NULL,
      created_at DATETIME(3) NOT NULL,
      PRIMARY KEY (comment_id, page_id),
      INDEX idx_link_page (page_id, created_at)
    )`,
  ],
  [
    'v007_comment_value',
    `CREATE TABLE IF NOT EXISTS comment_value (
      comment_id VARCHAR(32) NOT NULL,
      value_key VARCHAR(255) NOT NULL,
      value_kind VARCHAR(32) NOT NULL,
      raw VARCHAR(255) NOT NULL,
      char_offset INT NOT NULL,
      created_at DATETIME(3) NOT NULL,
      PRIMARY KEY (comment_id, value_key, char_offset),
      INDEX idx_value_key (value_key, created_at)
    )`,
  ],
  [
    'v008_comment_term',
    `CREATE TABLE IF NOT EXISTS comment_term (
      term VARCHAR(64) NOT NULL,
      comment_id VARCHAR(32) NOT NULL,
      tf SMALLINT NOT NULL,
      created_at DATETIME(3) NOT NULL,
      PRIMARY KEY (term, comment_id),
      INDEX idx_term_comment (comment_id),
      INDEX idx_term_time (term, created_at)
    )`,
  ],
  [
    'v009_term_stat',
    `CREATE TABLE IF NOT EXISTS term_stat (
      term VARCHAR(64) NOT NULL PRIMARY KEY,
      df INT NOT NULL
    )`,
  ],
  [
    'v010_corpus_stat',
    `CREATE TABLE IF NOT EXISTS corpus_stat (
      id TINYINT NOT NULL PRIMARY KEY,
      doc_count INT NOT NULL,
      total_terms BIGINT NOT NULL
    )`,
  ],
  [
    'v011_exposure',
    `CREATE TABLE IF NOT EXISTS exposure (
      id BINARY(16) NOT NULL PRIMARY KEY,
      retraction_id BINARY(16) NOT NULL,
      issue_key VARCHAR(64) NOT NULL,
      comment_id VARCHAR(32) NOT NULL,
      told_at DATETIME(3) NOT NULL,
      tier ENUM('exact','probable','possible') NOT NULL,
      score FLOAT NOT NULL,
      reasons VARCHAR(255) NOT NULL,
      features_json TEXT NOT NULL,
      evidence_json TEXT NULL,
      state ENUM('held','drafted','approved','sending','sent','dismissed','failed') NOT NULL,
      draft TEXT NULL,
      draft_source ENUM('template','llm','human') NULL,
      decided_by VARCHAR(128) NULL,
      decided_at DATETIME(3) NULL,
      dismiss_reason VARCHAR(512) NULL,
      sent_comment_id VARCHAR(32) NULL,
      idempotency_key CHAR(32) NOT NULL,
      error VARCHAR(1024) NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uq_exposure_idem (idempotency_key),
      INDEX idx_exposure_retraction (retraction_id, tier, state),
      INDEX idx_exposure_issue (issue_key)
    )`,
  ],
  [
    'v012_job',
    `CREATE TABLE IF NOT EXISTS job (
      id BINARY(16) NOT NULL PRIMARY KEY,
      kind VARCHAR(32) NOT NULL,
      target VARCHAR(255) NOT NULL,
      state ENUM('queued','running','done','failed','cancelled') NOT NULL,
      cursor_json TEXT NULL,
      done INT NOT NULL DEFAULT 0,
      total INT NULL,
      error VARCHAR(1024) NULL,
      started_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      INDEX idx_job_kind (kind, state, updated_at)
    )`,
  ],
  [
    'v013_audit_event',
    `CREATE TABLE IF NOT EXISTS audit_event (
      id BINARY(16) NOT NULL PRIMARY KEY,
      at DATETIME(3) NOT NULL,
      actor_id VARCHAR(128) NOT NULL,
      action VARCHAR(64) NOT NULL,
      target_type VARCHAR(32) NOT NULL,
      target_id VARCHAR(64) NOT NULL,
      detail_json TEXT NULL,
      INDEX idx_audit_at (at),
      INDEX idx_audit_target (target_type, target_id)
    )`,
  ],
  [
    'v014_eval_label',
    `CREATE TABLE IF NOT EXISTS eval_label (
      comment_id VARCHAR(32) NOT NULL PRIMARY KEY,
      scenario_id VARCHAR(16) NOT NULL,
      label_refunds VARCHAR(16) NULL,
      label_plan_users VARCHAR(16) NULL,
      note VARCHAR(255) NOT NULL
    )`,
  ],
  [
    // Candidate generation excludes corrections Retract posted itself by this column.
    'v015_exposure_sent_index',
    'CREATE INDEX IF NOT EXISTS idx_exposure_sent ON exposure (sent_comment_id)',
  ],
];

/** Tables dropped by the test harness; production drops the whole per-install database on uninstall. */
export const TABLES = ['kb_page', 'page_snapshot', 'claim_change', 'retraction', 'comment_doc', 'comment_link', 'comment_value', 'comment_term', 'term_stat', 'corpus_stat', 'exposure', 'job', 'audit_event', 'eval_label'];
