# Verification of v0.2.2

## Automated coverage

- 43 Node tests, including collector pagination/projects/429, schedule/date rules, diagnostics redaction, SHA-256 validation, old snapshots and export.
- ZIP64: CRC32 known vector, incremental CRC, empty entries/archive, classic EOCD fields for old p7zip, UTF-8 and surrogate boundaries, duplicate/unsafe names, bounded writes and backpressure, missing revisions, read/write/directory/close failures, pre-start/mid-write/directory cancellation and cleanup.
- Boundary tests use synthetic starting offsets around 4 GiB and inspect 64-bit sizes/offsets/counts (including values above 2^53). They do not allocate or write a real 4 GiB file. A 96 MiB stream to a counting sink verifies removal of the 80 MiB cap without retaining the payload.
- 4 Chromium extension scenarios: real Manifest V3/service worker/content script load; popup/navigation/themes/settings persistence; diagnostics; project/general collector with routed local API fixtures; deduplication and local integrity check; log report; partial export; 429/no retries; automatic export-tab opening; direct save-click activation; duplicate titles; cancel/retry; disk error; cross-tab lock; missing revisions; unavailable save API.
- Browser export tests replace only the save-picker function with a test handle, then use the real browser OPFS createWritable/write/close/abort implementation. They verify user activation at the call and that failed/cancelled exports retain the previous file and local snapshots. This does not validate a native OS save dialog or an actual external-drive write.
- Independent 7-Zip and Python zipfile test both an 8 MiB streamed ZIP64 fixture and an archive produced by the browser. Linux CI additionally runs unzip -t on both. Checks include CRC, Unicode names, file contents, manifest counts, partial status and unique folders.
- Release CI gates publication on all Linux checks and a Windows job that builds/tests, compiles NSIS, installs silently and compares every installed extension file hash and version to the tested build. EXE and ZIP checksums are published together. A silent installation is not a manual installer wizard/browser enrollment test.

## Reproduce

Use Node.js 22+, Python 3, and unzip on Linux:

```sh
npm ci
npm run check
npm run build
npm test
npx playwright install --with-deps chromium
npm run test:browser
npm run test:archives
```

Playwright clears test-results before a run; archive fixtures must be generated afterwards. Reports/screenshots/fixtures are CI artifacts, not user data.

## Not claimed

No actual 100 GB (or actual 4 GiB) export, native Brave picker, real external-drive failure, power-loss recovery, manual installer wizard or complete authenticated ChatGPT account integration has been tested. Tests route ChatGPT responses locally; no private account is accessed. Browser API support, quota, available disk/temporary space, filesystem limits and memory for the largest revision/snapshot reference array remain practical constraints. The vault stays schema v1.

Manual acceptance: update the existing extension in its original folder/profile; export a known snapshot through the native picker; test it with current 7-Zip; compare manifest.exported and JSON/Markdown counts; cancel once and retry; keep this prerelease separate from the only copy of valuable data.
