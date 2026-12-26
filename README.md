# Google Drive Plugin for Larry Agent (`gdrive`)

Browse, search, upload, download, export, and manage your Google Drive files directly inside Larry Agent's Third Pane, with a full suite of Google Drive MCP tools for the agent.

## Features

- **Google Drive Third Pane (`aux_pane`)**: Material 3 Light & Dark themes, zh/en i18n, responsive narrow/wide navigation, list & grid views, breadcrumbs, real-time search & type filters, multi-select batch actions, inspector & comments drawer, share & permissions dialog, drag-and-drop auto-upload (Resumable Upload), OS lazy file-promise drag-out to Desktop/Finder/Explorer (macOS `NSFilePromiseProvider` & Windows `IDataObject`/`IStream`), drag-to-Composer context attachment (`ui/register-drag-context`), and streaming local downloads/Google Workspace exports.
- **Desktop OAuth 2.0 PKCE Loopback Sign-In**: Zero bundled secrets. Supports importing Google Cloud Desktop `credentials.json`, entering Client ID/Secret (or `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` env vars), multi-account switching, automatic refresh token renewal, and direct Access Token sign-in. Credentials are stored atomically with mode `0600` in `${PLUGIN_DATA}/auth.json`.
- **Zero Runtime Dependencies**: Pure Node.js `>= 20` ESM stdio MCP server using built-in `fetch`.

## Build & Verify

```bash
npm run check
npm test
npm run pack
npm run smoke:zip
LARRY_AGENT_REPO=/path/to/LarryAgent npm run verify:archive
```

## Install in Larry Agent

- **Local Dev Link**: Larry Agent → Tools & Plugins → Plugins → Install → Link Local Folder (Dev) → select your local checkout folder.
- **Archive Install**: Run `npm run pack` and install `dist/gdrive-0.1.0.zip`.

## Interactive Prototype

Open `demos/gdrive-plugin/index.html` directly in any browser to preview the Third Pane UI offline.
