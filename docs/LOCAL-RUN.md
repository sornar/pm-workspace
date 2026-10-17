# Run locally on Windows

Verified on 14 September 2026 with Node.js 24.16.0 and npm 11.13.0:

- 77 unit/backend/localization tests passed, including the Gantt date calculations.
- TypeScript check and final production build passed.
- Fifteen Playwright tests passed on isolated port 3100 with separate test data. Google UI tests use simulated GIS responses; live Google authentication is not verified.
- npm installation audit reported zero vulnerabilities with Next.js 16.3.5.
- Built server returned HTTP 200 for `/` and `{ "ok": true, "mode": "demo" }`
  for `/api/health`.

The setup session started the built app in a hidden background process (PID
7128). Its logs are `.data/local-server.log` and `.data/local-server-error.log`.
Stop that process before starting another server on port 3000. It does not
automatically restart after Windows reboots.

From PowerShell:

```powershell
Set-Location D:\Workspace\pm-workspace
npm run dev
```

Open http://localhost:3000 and select a demo account. Stop the server with Ctrl+C.

The local `.env.local` explicitly selects `APP_MODE=demo`. Demo records persist in
`.data/demo.json`; Google sign-in and Google Sheets are not connected.

To run the compiled application instead:

```powershell
npm run build
npm start
```

Node.js 22.16 through 24 is supported. Dependencies are pinned in
`package-lock.json`. On a new checkout, install them with `npm ci`. If the shell
forces npm offline, use `npm ci --offline=false` with network access.

For a production-like Google-mode run, use the server-only settings documented in
[ARCHITECTURE.md](ARCHITECTURE.md), including both Supabase PostgreSQL connections,
verified TLS, the Google client ID and the existing legacy-named workspace scope.
Do not share credentials or commit `.env.local`. The old Google-Sheets setup guide
is retained only in `archive/2026-09-12-initial-delivery/`.

The mobile fix positions `.table-scroll` so its absolutely positioned
screen-reader label stays within the scrolling container. The config loader
accepts an environment key/value map without depending on Next.js's global
`NODE_ENV` type augmentation. The mobile test uses an exact Thai close-button
name to avoid matching the open-button label.

After browser testing, malformed generated files under `.next/dev` caused one
build attempt to fail. Clearing that generated development cache and rebuilding
resolved the error; no application data or source was removed.












