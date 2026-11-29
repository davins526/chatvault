# Privacy / Конфиденциальность

ChatVault v0.2 works locally in the user's browser profile.

- New backup collection accesses ChatGPT only when an authorized ChatGPT tab is available. Session tokens are read in memory; they are not persisted by the extension, exported or transmitted to the developer.
- Conversation graphs and snapshots are stored in the extension origin's IndexedDB (`chatvault-local`, schema v1).
- Manual ZIP64 export reads only this local database. It makes no ChatGPT or developer-server requests. A direct click in a dedicated extension tab opens the browser save picker; the archive is streamed to the selected file.
- ZIP directory metadata and names are stored in a separate temporary IndexedDB database, deleted after success/error/cancellation or at the next export after a crash. No conversation payloads are stored in that temporary database.
- No analytics, ads, cloud storage, telemetry or developer-controlled server is used.
- Archives and stored conversations are not encrypted. Removing the extension or deleting browser-profile data may delete snapshots. Export and verify ZIP files first.
- Permissions: `storage` (preferences/state), `alarms` (scheduling), `tabs` (locate ChatGPT and open export), `scripting` (connect the collector), narrowly scoped ChatGPT host permissions. The former `downloads` and `offscreen` permissions are removed.
- The legacy `autoDownload` preference now only opens an export tab. It does not write files or show a save dialog without a click.

ChatVault is independent and not affiliated with OpenAI.
