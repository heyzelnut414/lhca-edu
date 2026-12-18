-- AegisFarm KR Cloudflare D1 Schema
CREATE TABLE IF NOT EXISTS cattle_stats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sido TEXT NOT NULL,
  sigun TEXT NOT NULL,
  hanwoo_farms INTEGER NOT NULL DEFAULT 0,
  hanwoo_heads INTEGER NOT NULL DEFAULT 0,
  beef_farms INTEGER NOT NULL DEFAULT 0,
  beef_heads INTEGER NOT NULL DEFAULT 0,
  total_farms INTEGER NOT NULL DEFAULT 0,
  total_heads INTEGER NOT NULL DEFAULT 0,
  base_ym TEXT NOT NULL DEFAULT '2025-12',
  source TEXT NOT NULL DEFAULT 'SEED',
  updated_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours')),
  UNIQUE(sido, sigun)
);

CREATE INDEX IF NOT EXISTS idx_cattle_sido ON cattle_stats(sido);
CREATE INDEX IF NOT EXISTS idx_cattle_sigun ON cattle_stats(sigun);

CREATE TABLE IF NOT EXISTS simulation_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  disease_type TEXT NOT NULL CHECK(disease_type IN ('FMD', 'LSD')),
  target_regions TEXT NOT NULL,
  outbreak_farms INTEGER NOT NULL DEFAULT 1,
  culled_heads INTEGER NOT NULL DEFAULT 0,
  vaccine_doses INTEGER NOT NULL DEFAULT 0,
  vial_count INTEGER NOT NULL DEFAULT 0,
  details_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours'))
);

CREATE TABLE IF NOT EXISTS ingestion_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ingest_type TEXT NOT NULL CHECK(ingest_type IN ('SEED', 'CSV', 'MAFRA', 'WEATHER')),
  source_detail TEXT NOT NULL,
  raw_rows INTEGER NOT NULL DEFAULT 0,
  applied_regions INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'SUCCESS',
  message TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours'))
);

CREATE TABLE IF NOT EXISTS weather_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sido TEXT NOT NULL,
  sigun TEXT NOT NULL,
  temp_c REAL,
  wind_kmh REAL,
  humidity INTEGER,
  pm10 REAL,
  pm25 REAL,
  risk_level TEXT,
  fetched_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours')),
  UNIQUE(sido, sigun)
);

CREATE TABLE IF NOT EXISTS disinfection_facilities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  addr TEXT NOT NULL,
  hours TEXT,
  phone TEXT,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours'))
);
