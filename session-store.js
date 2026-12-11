"use strict";

const path = require("node:path");
const session = require("express-session");
const Database = require("better-sqlite3");
const { dataDirectory } = require("./db");

class SQLiteSessionStore extends session.Store {
  constructor() {
    super();
    this.database = new Database(path.join(dataDirectory, "sessions.sqlite"));
    this.database.pragma("journal_mode = WAL");
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        session_data TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
    `);
    this.getStatement = this.database.prepare("SELECT session_data, expires_at FROM sessions WHERE session_id = ?");
    this.setStatement = this.database.prepare(`
      INSERT INTO sessions (session_id, session_data, expires_at) VALUES (?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET session_data = excluded.session_data, expires_at = excluded.expires_at
    `);
    this.deleteStatement = this.database.prepare("DELETE FROM sessions WHERE session_id = ?");
    this.expireStatement = this.database.prepare("DELETE FROM sessions WHERE expires_at <= ?");
    this.touchStatement = this.database.prepare("UPDATE sessions SET expires_at = ? WHERE session_id = ?");
    this.cleanupTimer = setInterval(() => {
      try {
        this.expireStatement.run(Date.now());
      } catch (error) {
        console.error("Could not remove expired sessions:", error);
      }
    }, 15 * 60 * 1000);
    this.cleanupTimer.unref();
  }

  get(sessionId, callback) {
    try {
      const row = this.getStatement.get(sessionId);
      if (!row) return callback(null, null);
      if (row.expires_at <= Date.now()) {
        this.deleteStatement.run(sessionId);
        return callback(null, null);
      }
      callback(null, JSON.parse(row.session_data));
    } catch (error) {
      callback(error);
    }
  }

  set(sessionId, sessionData, callback) {
    try {
      const cookie = sessionData.cookie || {};
      const maxAge = Number(cookie.originalMaxAge || cookie.maxAge) || 8 * 60 * 60 * 1000;
      const expiresAt = cookie.expires ? new Date(cookie.expires).getTime() : Date.now() + maxAge;
      this.setStatement.run(sessionId, JSON.stringify(sessionData), expiresAt);
      if (callback) callback(null);
    } catch (error) {
      if (callback) callback(error);
    }
  }

  touch(sessionId, sessionData, callback) {
    try {
      const cookie = sessionData.cookie || {};
      const maxAge = Number(cookie.originalMaxAge || cookie.maxAge) || 8 * 60 * 60 * 1000;
      const expiresAt = cookie.expires ? new Date(cookie.expires).getTime() : Date.now() + maxAge;
      this.touchStatement.run(expiresAt, sessionId);
      if (callback) callback(null);
    } catch (error) {
      if (callback) callback(error);
    }
  }

  destroy(sessionId, callback) {
    try {
      this.deleteStatement.run(sessionId);
      if (callback) callback(null);
    } catch (error) {
      if (callback) callback(error);
    }
  }

  close() {
    clearInterval(this.cleanupTimer);
    this.database.close();
  }
}

module.exports = SQLiteSessionStore;
