# Personal Voice Introduction

The public portfolio and owner management interface are contained in `index.html`, with a small same-origin Node.js service providing persistent audio and owner management. The public page only gets the currently published audio URL and playback access. Management APIs require a server-side owner session and a CSRF token.

## Requirements

- Node.js 20 or newer
- HTTPS in production
- A persistent, writable directory for SQLite databases and uploaded audio

## Local setup

From the project directory, install dependencies:

```powershell
npm install
```

Set a session secret and the initial owner credentials in the server environment. Use a unique random secret of at least 32 characters and a password of at least 12 characters. Do not put credentials in the website or commit them.

```powershell
$random = [Security.Cryptography.RandomNumberGenerator]::Create()
$secretBytes = New-Object byte[] 48
$random.GetBytes($secretBytes)
$env:SESSION_SECRET = [Convert]::ToBase64String($secretBytes)
$random.Dispose()
$env:OWNER_USERNAME = "mubtasim"
$ownerPassword = Read-Host "Set the owner password" -AsSecureString
$env:OWNER_PASSWORD = [System.Net.NetworkCredential]::new("", $ownerPassword).Password
npm run create-owner
Remove-Item Env:OWNER_PASSWORD, Env:OWNER_USERNAME
npm start
```

The setup command hashes the password with bcrypt (cost 12) before saving the owner record. The plaintext password is not saved. Open `http://localhost:3000/` for the public site and `http://localhost:3000/owner` to manage the introduction. On Windows, set `DATA_DIR` to a persistent local directory if you do not want the default `data` directory.

## Storage and database

`DATA_DIR` defaults to `./data`. It contains:

- `voice-introduction.sqlite`: owner hashes and draft/published audio metadata.
- `sessions.sqlite`: server-side owner sessions.
- `audio/`: private uploaded files, named with generated UUIDs.

The SQLite record is the source of truth for the published audio URL. Draft files are only available to authenticated owners; the public audio endpoint only serves the published record. The server validates allowed extensions, declared MIME type, file signatures, and a 20 MiB maximum. Uploaded files are not placed in the public static directory.

## Static-site / production deployment

Deploy this Node service alongside the portfolio and route the site's origin to it (or use a same-origin reverse proxy). The service serves `index.html`, `/owner`, and files under the existing `assets/` and `images/` folders if present. It deliberately does not expose the project directory as a static file tree.

Example production environment:

```text
NODE_ENV=production
PORT=3000
SESSION_SECRET=<unique random secret, at least 32 characters>
DATA_DIR=/persistent/portfolio-data
TRUST_PROXY=1
```

1. Mount a persistent volume at `DATA_DIR`; both the audio directory and both SQLite databases must survive deploys and restarts. Back up this directory securely.
2. Terminate TLS at the hosting platform or reverse proxy. Set `TRUST_PROXY` only to the number of trusted proxy hops when TLS terminates upstream; production cookies are secure-only.
3. Configure the environment variables through the hosting platform's secret manager. Never bake the owner password or session secret into the image, repository, or frontend.
4. Install production dependencies, run `npm run create-owner` once with `OWNER_USERNAME` and `OWNER_PASSWORD` set, then start with `npm start`.
5. Keep the owner URL private/unlinked. The owner page itself only provides a sign-in form until the API verifies the server-side session. All changes and private draft previews are independently checked server-side.

For static hosting that cannot run Node, keep the page on the static host and deploy the API on a server that can persist its data. Configure a same-origin reverse proxy for `/api/` and `/owner` to the Node service. Do not enable wildcard CORS or expose the storage directory. This implementation intentionally does not emulate uploads or authentication in browser storage.

## Owner workflow

1. Visit `/owner` over HTTPS and sign in.
2. Select MP3, WAV, OGG, or M4A up to 20 MiB; preview it in the browser.
3. Save it as a draft. It remains private to the owner.
4. Preview the saved item and choose **Publish**. Publishing switches the public player to it; the previously published item becomes a private draft.
5. Delete drafts or the current published item as needed. Deleting the published item leaves the public player empty.

## API overview

| Endpoint | Access | Purpose |
| --- | --- | --- |
| `GET /api/voice-introduction` | Public | Returns the published audio URL or `null` |
| `GET /api/voice-introduction/audio/:id` | Public | Streams published audio with byte-range support |
| `POST /api/admin/login` | Public, rate-limited | Verifies owner credentials and creates a session |
| `GET /api/admin/session` | Owner session | Checks current owner session |
| `GET /api/admin/csrf` | Owner session | Issues a per-session mutation token |
| `GET /api/admin/audio` | Owner session | Lists saved drafts and published audio |
| `GET /api/admin/audio/:id/preview` | Owner session | Streams any saved item for owner preview |
| `POST /api/admin/audio` | Owner session + CSRF | Saves a validated audio file as a draft |
| `POST /api/admin/audio/:id/publish` | Owner session + CSRF | Publishes the selected draft |
| `DELETE /api/admin/audio/:id` | Owner session + CSRF | Deletes the selected recording |
| `POST /api/admin/logout` | Owner session + CSRF | Destroys the session |

## Verification

### Visitor checks

- Open `/` in a private browser window. The footer has the introduction player, but no upload, replace, delete, or owner dashboard controls.
- Before a file is published, the player reports that the introduction is not available.
- After publishing, play, seek, duration, volume, and reload behavior work without signing in.
- Requesting `/api/admin/audio` or `/api/admin/session` without a session returns `401`; an unpublished draft audio URL returns `404`.

### Owner checks

- Open `/owner`, sign in, and verify an incorrect password is rejected.
- Upload and preview each supported format. Verify a non-audio file, mismatched audio signature, empty file, and a file over 20 MiB are rejected.
- Save a draft and confirm it is not publicly available. Publish it and confirm the public player switches to it.
- Replace it by saving and publishing another file; the old file should be a draft and can be previewed or deleted by the owner.
- Verify publish/delete requests without a session or valid CSRF token are rejected.
- Restart the service and reload both pages; the published audio and owner records should remain available when `DATA_DIR` is persistent.
