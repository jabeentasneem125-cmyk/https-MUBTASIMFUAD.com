"use strict";

const bcrypt = require("bcryptjs");
const { database } = require("../db");

const username = process.env.OWNER_USERNAME && process.env.OWNER_USERNAME.trim();
const password = process.env.OWNER_PASSWORD;

if (!username || username.length > 120 || !password || password.length < 12) {
  console.error("Set OWNER_USERNAME and an OWNER_PASSWORD of at least 12 characters in the server environment.");
  process.exitCode = 1;
} else {
  bcrypt.hash(password, 12).then((passwordHash) => {
    database.prepare(`
      INSERT INTO owners (username, password_hash)
      VALUES (?, ?)
      ON CONFLICT(username) DO UPDATE SET password_hash = excluded.password_hash
    `).run(username, passwordHash);
    console.log(`Owner credentials saved for "${username}". The password was stored as a bcrypt hash.`);
  }).catch((error) => {
    console.error("Could not save owner credentials:", error);
    process.exitCode = 1;
  }).finally(() => database.close());
}
