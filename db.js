"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");

const dataDirectory = path.resolve(process.env.DATA_DIR || path.join(__dirname, "data"));
fs.mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });

const database = new Database(path.join(dataDirectory, "voice-introduction.sqlite"));
database.pragma("journal_mode = WAL");
database.pragma("foreign_keys = ON");
database.exec(`
  CREATE TABLE IF NOT EXISTS owners (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS voice_audio (
    id TEXT PRIMARY KEY,
    storage_name TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    byte_size INTEGER NOT NULL CHECK (byte_size > 0),
    status TEXT NOT NULL CHECK (status IN ('draft', 'published')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    published_at TEXT
  );

  CREATE UNIQUE INDEX IF NOT EXISTS one_published_voice_audio
    ON voice_audio(status) WHERE status = 'published';
`);

module.exports = { database, dataDirectory };
