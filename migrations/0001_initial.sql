-- Initial schema. D1 is SQLite: JSON is stored as TEXT, booleans as INTEGER (0/1),
-- timestamps as ISO 8601 TEXT in UTC.

CREATE TABLE processes (
  codigo_proceso              TEXT PRIMARY KEY,
  codigo_unidad_compra        INTEGER,
  unidad_compra               TEXT,
  modalidad                   TEXT,
  tipo_excepcion              TEXT,
  titulo                      TEXT,
  descripcion                 TEXT,
  estado_proceso              TEXT,
  objeto_proceso              TEXT,
  subobjeto_proceso           TEXT,
  divisa                      TEXT,
  monto_estimado              REAL,
  fecha_publicacion           TEXT,
  fecha_enmienda              TEXT,
  fecha_fin_recepcion_ofertas TEXT,
  fecha_apertura_ofertas      TEXT,
  fecha_estimada_adjudicacion TEXT,
  dirigido_mipymes            INTEGER,
  dirigido_mipymes_mujeres    INTEGER,
  proceso_lotificado          INTEGER,
  url                         TEXT,
  regimen_legal               TEXT,            -- derived from fecha_publicacion
  raw                         TEXT NOT NULL,   -- source item as JSON
  synced_at                   TEXT NOT NULL,
  items_synced_at             TEXT,
  created_at                  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX ix_processes_publicacion ON processes (fecha_publicacion);
CREATE INDEX ix_processes_deadline    ON processes (fecha_fin_recepcion_ofertas);
CREATE INDEX ix_processes_estado      ON processes (estado_proceso);
CREATE INDEX ix_processes_unidad      ON processes (codigo_unidad_compra);
CREATE INDEX ix_processes_items_sync  ON processes (items_synced_at);

CREATE TABLE process_items (
  id                       INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo_proceso           TEXT NOT NULL REFERENCES processes (codigo_proceso) ON DELETE CASCADE,
  familia_unspsc           TEXT,
  clase_unspsc             TEXT,
  subclase_unspsc          TEXT,
  descripcion_articulo     TEXT,
  descripcion_usuario      TEXT,
  cantidad                 REAL,
  unidad_medida            TEXT,
  precio_unitario_estimado REAL,
  precio_total_estimado    REAL,
  raw                      TEXT NOT NULL
);
CREATE INDEX ix_process_items_proceso  ON process_items (codigo_proceso);
CREATE INDEX ix_process_items_familia  ON process_items (familia_unspsc);
CREATE INDEX ix_process_items_subclase ON process_items (subclase_unspsc);

CREATE TABLE process_documents (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo_proceso      TEXT NOT NULL REFERENCES processes (codigo_proceso) ON DELETE CASCADE,
  dgcp_document_id    INTEGER,                 -- DocumentId from url_documento
  nombre_documento    TEXT,
  tipo_documento      TEXT,
  fecha_carga_archivo TEXT,
  url_documento       TEXT,
  source              TEXT NOT NULL DEFAULT 'dgcp',   -- dgcp | upload
  role                TEXT,                    -- pliego | ficha_tecnica | formulario | enmienda | otro
  storage_key         TEXT,                    -- R2 key of the cached file
  sha256              TEXT,
  page_count          INTEGER,
  parse_status        TEXT NOT NULL DEFAULT 'pending',
  needs_ocr           INTEGER NOT NULL DEFAULT 0,
  pages_key           TEXT,                    -- R2 key of the per-page text JSON
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (codigo_proceso, dgcp_document_id)
);
CREATE INDEX ix_process_documents_proceso ON process_documents (codigo_proceso);

CREATE TABLE contracts (
  codigo_contrato      TEXT PRIMARY KEY,
  codigo_proceso       TEXT,                   -- no FK: history predates our process sync
  rpe                  INTEGER,
  razon_social         TEXT,
  codigo_unidad_compra INTEGER,
  unidad_compra        TEXT,
  estado_contrato      TEXT,
  fecha_adjudicacion   TEXT,
  divisa               TEXT,
  valor_contratado     REAL,
  plazo_pago_factura   TEXT,
  raw                  TEXT NOT NULL
);
CREATE INDEX ix_contracts_proceso ON contracts (codigo_proceso);
CREATE INDEX ix_contracts_rpe     ON contracts (rpe);
CREATE INDEX ix_contracts_fecha   ON contracts (fecha_adjudicacion);

CREATE TABLE contract_items (
  id                      INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo_contrato         TEXT,
  codigo_proceso          TEXT,
  familia                 TEXT,
  clase                   TEXT,
  subclase                TEXT,
  descripcion_articulo    TEXT,
  descripcion_usuario     TEXT,
  unidad_medida           TEXT,
  cantidad                REAL,
  precio_unitario         REAL,                -- excludes ITBIS
  itbis                   REAL,
  costo_total             REAL,
  fecha_creacion_contrato TEXT
);
CREATE INDEX ix_contract_items_contrato  ON contract_items (codigo_contrato);
CREATE INDEX ix_contract_items_benchmark ON contract_items (subclase, unidad_medida, fecha_creacion_contrato);

CREATE TABLE companies (
  id                 TEXT PRIMARY KEY,         -- uuid
  rnc                TEXT NOT NULL UNIQUE,
  rpe                INTEGER UNIQUE,
  razon_social       TEXT NOT NULL,
  estado_rpe         TEXT,
  es_mipyme          INTEGER,
  certificacion_micm INTEGER,
  micm_expires_on    TEXT,
  provee             TEXT,                     -- JSON array: Bienes, Servicios, Obras
  experience_notes   TEXT,
  rpe_snapshot       TEXT,                     -- trimmed /proveedores row, no contact data
  rpe_synced_at      TEXT,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE company_rubros (
  company_id  TEXT NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  unspsc_code TEXT NOT NULL,
  level       TEXT NOT NULL,                   -- familia | clase | subclase
  source      TEXT NOT NULL,                   -- rpe | manual
  PRIMARY KEY (company_id, unspsc_code)
);

CREATE TABLE company_documents (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id  TEXT NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  doc_type    TEXT NOT NULL,                   -- dgii | tss | registro_mercantil | rpe | micm | otro
  issued_on   TEXT,
  expires_on  TEXT,
  storage_key TEXT,
  notes       TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (company_id, doc_type)
);
CREATE INDEX ix_company_documents_expiry ON company_documents (expires_on);

CREATE TABLE bid_audits (
  id               TEXT PRIMARY KEY,           -- uuid
  company_id       TEXT NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  codigo_proceso   TEXT NOT NULL REFERENCES processes (codigo_proceso),
  status           TEXT NOT NULL DEFAULT 'queued', -- queued | parsing | auditing | done | needs_review | failed
  verdict          TEXT,
  fit_score        INTEGER,
  audit_result     TEXT,                       -- AuditResult JSON
  clarifications   TEXT,                       -- ClarificationDraft JSON
  price_benchmark  TEXT,                       -- PriceBenchmarkRow[] JSON
  vault_snapshot   TEXT,                       -- vault as it was at audit time
  document_ids     TEXT,                       -- JSON array of process_documents.id
  citations_total  INTEGER,
  citations_failed INTEGER,
  model            TEXT,
  prompt_version   TEXT,
  input_tokens     INTEGER,
  output_tokens    INTEGER,
  error            TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  completed_at     TEXT
);
CREATE INDEX ix_bid_audits_company ON bid_audits (company_id);
CREATE INDEX ix_bid_audits_proceso ON bid_audits (codigo_proceso);

CREATE TABLE sync_runs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint      TEXT NOT NULL,
  params        TEXT,
  requests_used INTEGER NOT NULL DEFAULT 0,
  rows_upserted INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL,                 -- running | ok | partial | failed
  error         TEXT,
  started_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  finished_at   TEXT
);
