# Build progress: WhatsApp accounting platform

Branch: `phase0-safety` (cut from `tally-sync`). Nothing here has been deployed.

## Phase 0 · Make it safe and clean — done

Fixed
- Easy Tally proxy: real session and staff role required; server-machine routes (control panel, backups, backup folder, update check) never forwarded; export/import admin only.
- Portal invites cannot reset the password of an account the inviting firm does not own. Forgot-password resolves the client from the account. One-time links hidden in the mail log once mail delivery is configured.
- Unsigned WhatsApp webhooks refused except in mock mode on a developer machine.
- Inbound simulator off while WhatsApp is live, and for portal logins.
- Portal (CLIENT) logins are read-only on every write route.
- WhatsApp bank statements and registers are read from the real file. Sample rows removed. Scanned PDFs are refused until OCR exists (phase 5).
- Undo no longer leaves cash short.
- Deploy: release no longer packs or overwrites Easy Tally data; `npm ci` runs when the lockfile changes; `easy-tally:sync` no longer deletes data.
- Nightly backup job added (`scripts/deploy/backup-db.sh` plus systemd timer). Not installed on the server.
- CI: Postgres service, migrations applied to an empty database, production build.
- Removed dead files: `src/server/approvals.ts`, `src/lib/pdf/invoice.ts`.

Verified
- 290 unit tests pass, typecheck clean, lint has no errors, `next build` succeeds.
- Local server: Easy Tally proxy returns 401 for a junk session cookie.

Needs the owner before the next deploy
- Production must have the Meta app secret set, or inbound WhatsApp will be refused (this is the fix working).
- Meta may be pointed at either `/api/webhooks/whatsapp` or `/webhooks/whatsapp`. Both still work; remove the unused one once confirmed.
- Off-host backups need an S3 bucket: set `BACKUP_S3_URI` in `/etc/taxone-backup.env`, then enable `taxone-backup.timer`.

Left as is
- Three pre-existing lint findings in desk screens are reported as warnings.
- `Dockerfile` and `render.yaml` were not verified and are untouched.
