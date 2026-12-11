"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const multer = require("multer");
const rateLimit = require("express-rate-limit").rateLimit;
const { database, dataDirectory } = require("./db");
const SQLiteSessionStore = require("./session-store");

const app = express();
const port = Number(process.env.PORT || 3000);
const uploadDirectory = path.join(dataDirectory, "audio");
const maxUploadBytes = 20 * 1024 * 1024;
const audioTypes = {
  ".mp3": { mime: "audio/mpeg", accepted: new Set(["audio/mpeg", "audio/mp3", "audio/x-mpeg"]) },
  ".wav": { mime: "audio/wav", accepted: new Set(["audio/wav", "audio/x-wav", "audio/wave"]) },
  ".ogg": { mime: "audio/ogg", accepted: new Set(["audio/ogg", "application/ogg", "audio/vorbis"]) },
  ".m4a": { mime: "audio/mp4", accepted: new Set(["audio/mp4", "audio/x-m4a", "video/mp4"]) }
};

if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
  throw new Error("Set SESSION_SECRET to a random value of at least 32 characters.");
}

if (process.env.NODE_ENV === "production" && process.env.TRUST_PROXY) {
  app.set("trust proxy", Number(process.env.TRUST_PROXY));
}

fs.mkdirSync(uploadDirectory, { recursive: true, mode: 0o700 });

app.disable("x-powered-by");
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("X-Frame-Options", "DENY");
  next();
});
app.use(express.json({ limit: "8kb" }));
app.use(session({
  name: "voice_owner_session",
  secret: process.env.SESSION_SECRET,
  store: new SQLiteSessionStore(),
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    maxAge: 8 * 60 * 60 * 1000
  }
}));

const asyncRoute = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

const requireOwner = (req, res, next) => {
  if (!req.session.ownerId) return res.status(401).json({ error: "Owner sign-in required." });
  next();
};

const sameOrigin = (req, res, next) => {
  const origin = req.get("origin");
  if (!origin) return res.status(403).json({ error: "A same-origin request is required." });
  try {
    const requestOrigin = new URL(`${req.protocol}://${req.get("host")}`).origin;
    if (new URL(origin).origin !== requestOrigin) {
      return res.status(403).json({ error: "A same-origin request is required." });
    }
  } catch {
    return res.status(403).json({ error: "A same-origin request is required." });
  }
  next();
};

const requireCsrf = (req, res, next) => {
  const token = req.get("x-csrf-token");
  const expected = req.session.csrfToken;
  if (typeof token !== "string" || typeof expected !== "string") {
    return res.status(403).json({ error: "The security token is missing or expired. Refresh and try again." });
  }
  const provided = Buffer.from(token);
  const stored = Buffer.from(expected);
  if (provided.length !== stored.length || !crypto.timingSafeEqual(provided, stored)) {
    return res.status(403).json({ error: "The security token is invalid. Refresh and try again." });
  }
  next();
};

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many sign-in attempts. Please wait and try again." }
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxUploadBytes, files: 1, fields: 0 },
  fileFilter: (req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    const type = audioTypes[extension];
    if (!type || !type.accepted.has(file.mimetype.toLowerCase())) {
      callback(new Error("Choose an MP3, WAV, OGG, or M4A audio file."));
      return;
    }
    callback(null, true);
  }
});

const isValidAudio = (extension, buffer) => {
  if (extension === ".mp3") {
    if (buffer.length >= 3 && buffer.toString("ascii", 0, 3) === "ID3") return true;
    return buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0 && (buffer[1] & 0x06) !== 0;
  }
  if (extension === ".wav") {
    return buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WAVE";
  }
  if (extension === ".ogg") return buffer.length >= 4 && buffer.toString("ascii", 0, 4) === "OggS";
  if (extension === ".m4a") {
    return buffer.length >= 12 && buffer.toString("ascii", 4, 8) === "ftyp";
  }
  return false;
};

const audioDirectory = (storageName) => {
  if (path.basename(storageName) !== storageName) throw new Error("Invalid stored audio path.");
  return path.join(uploadDirectory, storageName);
};

const audioMetadata = (record) => ({
  id: record.id,
  originalName: record.original_name,
  mimeType: record.mime_type,
  size: record.byte_size,
  status: record.status,
  createdAt: record.created_at,
  publishedAt: record.published_at,
  audioUrl: record.status === "published" ? `/api/voice-introduction/audio/${record.id}` : null,
  previewUrl: `/api/admin/audio/${record.id}/preview`
});

const streamAudio = async (req, res, record) => {
  const filePath = audioDirectory(record.storage_name);
  const stat = await fs.promises.stat(filePath);
  const range = req.get("range");
  let start = 0;
  let end = stat.size - 1;
  let statusCode = 200;

  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2])) {
      res.setHeader("Content-Range", `bytes */${stat.size}`);
      return res.status(416).end();
    }
    if (!match[1]) {
      const suffixLength = Number(match[2]);
      start = Math.max(0, stat.size - suffixLength);
    } else {
      start = Number(match[1]);
      if (match[2]) end = Math.min(Number(match[2]), end);
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= stat.size) {
      res.setHeader("Content-Range", `bytes */${stat.size}`);
      return res.status(416).end();
    }
    statusCode = 206;
    res.setHeader("Content-Range", `bytes ${start}-${end}/${stat.size}`);
  }

  res.status(statusCode);
  res.setHeader("Content-Type", record.mime_type);
  res.setHeader("Content-Length", end - start + 1);
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", record.status === "published" ? "public, max-age=3600" : "private, no-store");
  res.setHeader("Content-Disposition", 'inline; filename="voice-introduction-audio"');
  if (req.method === "HEAD") return res.end();
  const stream = fs.createReadStream(filePath, { start, end });
  stream.on("error", (error) => res.destroy(error));
  stream.pipe(res);
};

app.get("/", (req, res) => {
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/owner", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.sendFile(path.join(__dirname, "index.html"));
});

for (const publicDirectory of ["assets", "images"]) {
  const directoryPath = path.join(__dirname, publicDirectory);
  if (fs.existsSync(directoryPath)) {
    app.use(`/${publicDirectory}`, express.static(directoryPath, {
      dotfiles: "deny",
      index: false,
      maxAge: process.env.NODE_ENV === "production" ? "1d" : 0
    }));
  }
}

app.get("/api/voice-introduction", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const record = database.prepare("SELECT id FROM voice_audio WHERE status = 'published'").get();
  res.json({ audioUrl: record ? `/api/voice-introduction/audio/${record.id}` : null });
});

const getAudioById = database.prepare("SELECT * FROM voice_audio WHERE id = ?");
app.get("/api/voice-introduction/audio/:id", asyncRoute(async (req, res) => {
  const record = getAudioById.get(req.params.id);
  if (!record || record.status !== "published") return res.status(404).json({ error: "Audio not found." });
  await streamAudio(req, res, record);
}));

app.head("/api/voice-introduction/audio/:id", asyncRoute(async (req, res) => {
  const record = getAudioById.get(req.params.id);
  if (!record || record.status !== "published") return res.status(404).end();
  await streamAudio(req, res, record);
}));

app.post("/api/admin/login", sameOrigin, loginLimiter, asyncRoute(async (req, res) => {
  const username = typeof req.body.username === "string" ? req.body.username.trim() : "";
  const password = typeof req.body.password === "string" ? req.body.password : "";
  if (!username || !password || username.length > 120 || password.length > 1024) {
    return res.status(400).json({ error: "Enter a valid username and password." });
  }
  const owner = database.prepare("SELECT id, username, password_hash FROM owners WHERE username = ?").get(username);
  const passwordMatches = owner
    ? await bcrypt.compare(password, owner.password_hash)
    : await bcrypt.compare(password, "$2a$12$R9h/cIPz0gi.URNNX3kh2uLO3gZVw3x/r0cZx5tAXKu7zJZc8lyeK");
  if (!owner || !passwordMatches) return res.status(401).json({ error: "The username or password is incorrect." });

  await new Promise((resolve, reject) => {
    req.session.regenerate((error) => error ? reject(error) : resolve());
  });
  req.session.ownerId = owner.id;
  req.session.username = owner.username;
  await new Promise((resolve, reject) => req.session.save((error) => error ? reject(error) : resolve()));
  res.json({ authenticated: true, username: owner.username });
}));

app.get("/api/admin/session", requireOwner, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ authenticated: true, username: req.session.username });
});

app.get("/api/admin/csrf", requireOwner, (req, res) => {
  if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString("hex");
  res.setHeader("Cache-Control", "no-store");
  res.json({ token: req.session.csrfToken });
});

app.get("/api/admin/audio", requireOwner, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const records = database.prepare("SELECT * FROM voice_audio ORDER BY created_at DESC, rowid DESC").all();
  res.json({ audio: records.map(audioMetadata) });
});

app.get("/api/admin/audio/:id/preview", requireOwner, asyncRoute(async (req, res) => {
  const record = getAudioById.get(req.params.id);
  if (!record) return res.status(404).json({ error: "Audio not found." });
  await streamAudio(req, res, record);
}));

app.post("/api/admin/audio", requireOwner, requireCsrf, upload.single("audio"), asyncRoute(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Choose an audio file to upload." });
  const extension = path.extname(req.file.originalname).toLowerCase();
  if (!isValidAudio(extension, req.file.buffer)) {
    return res.status(415).json({ error: "The file contents do not match a supported audio format." });
  }

  const id = crypto.randomUUID();
  const storageName = `${id}${extension}`;
  const originalName = path.basename(req.file.originalname).replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 180) || `voice-introduction${extension}`;
  const filePath = audioDirectory(storageName);
  await fs.promises.writeFile(filePath, req.file.buffer, { flag: "wx", mode: 0o600 });
  try {
    database.prepare(`
      INSERT INTO voice_audio (id, storage_name, original_name, mime_type, byte_size, status)
      VALUES (?, ?, ?, ?, ?, 'draft')
    `).run(id, storageName, originalName, audioTypes[extension].mime, req.file.size);
  } catch (error) {
    await fs.promises.unlink(filePath).catch((cleanupError) => console.error("Could not remove unreferenced upload:", cleanupError));
    throw error;
  }
  res.status(201).json({ audio: audioMetadata(getAudioById.get(id)), message: "Voice note saved as a draft. Publish it when ready." });
}));

app.post("/api/admin/audio/:id/publish", requireOwner, requireCsrf, asyncRoute(async (req, res) => {
  const record = getAudioById.get(req.params.id);
  if (!record) return res.status(404).json({ error: "Audio not found." });
  try {
    await fs.promises.access(audioDirectory(record.storage_name), fs.constants.R_OK);
  } catch {
    return res.status(409).json({ error: "The saved audio file is missing from persistent storage." });
  }
  const publish = database.transaction((id) => {
    database.prepare("UPDATE voice_audio SET status = 'draft', published_at = NULL WHERE status = 'published'").run();
    database.prepare("UPDATE voice_audio SET status = 'published', published_at = CURRENT_TIMESTAMP WHERE id = ?").run(id);
  });
  publish(record.id);
  res.json({ audio: audioMetadata(getAudioById.get(record.id)), message: "Voice introduction published." });
}));

app.delete("/api/admin/audio/:id", requireOwner, requireCsrf, asyncRoute(async (req, res) => {
  const record = getAudioById.get(req.params.id);
  if (!record) return res.status(404).json({ error: "Audio not found." });
  await fs.promises.unlink(audioDirectory(record.storage_name));
  database.prepare("DELETE FROM voice_audio WHERE id = ?").run(record.id);
  res.json({ message: "Voice note deleted." });
}));

app.post("/api/admin/logout", requireOwner, requireCsrf, (req, res, next) => {
  req.session.destroy((error) => {
    if (error) return next(error);
    res.clearCookie("voice_owner_session", {
      httpOnly: true,
      sameSite: "strict",
      secure: process.env.NODE_ENV === "production"
    });
    res.json({ authenticated: false });
  });
});

app.use((req, res) => res.status(404).json({ error: "Not found." }));

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof multer.MulterError) {
    const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    return res.status(status).json({
      error: error.code === "LIMIT_FILE_SIZE"
        ? "The audio file exceeds the 20 MB limit."
        : "The uploaded file could not be accepted."
    });
  }
  if (error.message === "Choose an MP3, WAV, OGG, or M4A audio file.") {
    return res.status(415).json({ error: error.message });
  }
  console.error("Request failed:", error);
  res.status(500).json({ error: "The request could not be completed. Please try again." });
});

app.listen(port, () => {
  console.log(`Portfolio listening on port ${port}`);
});
