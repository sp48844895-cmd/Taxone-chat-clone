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

## Phase 1 · Real ledger — done

Design decision
- `VoucherDraft` stays the voucher header and `Client` stays the "company" (one set of books). The ledger was added underneath rather than replacing them, so every existing flow keeps working. New tables: `AccountGroup`, `Account`, `EntryLine`, `FinancialYear`, `VoucherSeries`, `BillAllocation`.

Built
- Standard chart of accounts (Tally group names) created per client on first use.
- Every voucher and cash-book entry is posted as debit/credit lines in whole paise. Lines saved with the voucher are used when they balance; otherwise they are rebuilt from the header. A voucher whose figures disagree is listed as unposted with the reason, never forced in.
- Self-healing: a voucher changed by any code path is re-posted before the next report reads it (`ensureLedgerCurrent`).
- Reports from the ledger: cash, bank, party balances, receivables, payables, party ledger balance, P&L (with opening/closing stock), balance sheet (no capital plug; a difference is shown), trial balance. API: `GET /api/ledger`.
- A cash bill that also has its own receipt voucher counts the cash once.
- Voucher numbers from `VoucherSeries`; a number can no longer be issued twice.
- Desk "delete" on a posted voucher now cancels it with a reversal voucher; only never-posted drafts are deleted. Reversals cancel every posted line, tax included.
- Party rename follows through to vouchers, saved lines and the ledger account.
- Engine: invoices with several GST rates and round-off (`buildInvoiceEntry`); `placeOfSupply` (GSTIN first, "unknown" instead of assuming intra-state); GSTIN check digit enforced in WhatsApp flows.
- `npm run ledger:backfill` posts all existing data and prints, per client, whether the books tie and which vouchers were not posted.

Verified
- 299 unit tests; 9 database tests (`npm run test:db`, needs `TEST_DATABASE_URL`) asserting debits = credits after every operation, trial balance and balance sheet tie, P&L profit equals the balance sheet's, undo and desk-cancel restore balances, numbering under concurrency.
- All 27 migrations apply to an empty database. Production build passes.

Notes for the owner
- Migrations are additive (new tables, four new columns). After deploying, run `npm run ledger:backfill` once and read its report: on production data it will name any old voucher whose figures do not add up.
- My migration commands were first run against the local dev database by mistake (the project's `DIRECT_URL` took precedence). Effect: the already-committed `add_model_name_columns` migration and the two new additive ledger migrations were applied locally. No data was changed.
- The database has three `Message` columns (`quotedWaMessageId`, `refId`, `refKind`) that the Prisma schema does not list. Left alone; they were not created by this work.
- Sample GSTINs in the eval dataset have invalid check digits; eval scenarios that type a GSTIN will need real-format samples when the evals are re-run in phase 3.

Carried forward
- Asking the customer for the state when place of supply is unknown: the helper exists; the question is wired in phase 3 with the conversation engine.
- Desk screens for trial balance and ledger statements: API is ready; screens come with the native invoicing screens in phase 6.
- The cash-flow forecast in `src/server/metrics.ts` still reads saved lines directly.

## Phase 2 · Write intents and approvals — done

Built
- `WriteIntent` (with a short number, idempotency key, status, guard reasons, who asked, who decided), `IntentEvent` (audit trail) and `ApprovalPolicy` (limits per company). Additive migration.
- Three money guards, run as a dry run on every confirmed WhatsApp entry: amount at or above the staff limit, likely duplicate (same party, type and amount within N days, or same number), and an expense booked under a party's name.
- An entry held by a guard is no longer refused. It is parked, the sender is told it is waiting, and Owner/Accountant numbers get a WhatsApp card with Approve and Reject buttons. `approve 42`, `reject 42 <reason>` and `pending approvals` also work.
- On approval the entry is saved through the normal save path and the sender is told; on rejection nothing is saved and the sender gets the reason.
- Desk: "Entry approvals" screen with Waiting and History tabs, the guard reasons, approve/reject with a note, retry for a failed save, and the trail of each entry. Sidebar badge shows the waiting count. API: `/api/intents`.
- One permission list (`src/lib/permissions.ts`) for web and WhatsApp roles; the WhatsApp role checks now read from it.
- Team list no longer visible to portal logins.

Verified
- 305 unit tests. 13 database tests, four of them end to end through the WhatsApp flow: a staff entry over the limit waits and posts only after approval; two approvals sent at the same moment produce exactly one voucher; a rejected entry never posts and cannot be approved later; entries under the limit and the owner's own entries post at once; the limit is per company; a repeat entry by staff is held as a likely duplicate.
- Typecheck, lint (no errors), production build pass. Local server returns 401 for the new APIs without a session.

Behaviour change to know about
- Staff entries of ₹50,000 or more used to be refused with a message. They now wait for approval. The limit can be changed per company (API today; a settings control comes with the settings screens).

Carried forward to phase 3
- Team members on WhatsApp: today each phone number has its own client record, and books hang off that record, so a staff number writes to separate books from the owner's. Fixing that means separating "who is chatting" from "whose books", which belongs with the conversation-engine rework.
- Guards run on WhatsApp entries. Desk register and bank-statement imports are posted by firm users who can already approve, so they are not held.
- The Tally-linked states (claimed, submitted) exist on the intent but are unused until phase 4.

## Phase 3 · One conversation engine — done, with two items narrowed

Built
- One path for every message: (1) exact commands, (2) the AI turn when the AI is on, (3) rules. Plain commands (undo, add party, reminder, P&L, balance sheet, trial balance, GST summary, approvals, roles, team invites) go straight to the rules in every mode, so they behave the same with or without the AI and cost no model call.
- The AI turn now knows the financial reports, undo, add party and reminder for natural phrasing, and hands the commands to the same rule handlers. Before this, those features could not be reached at all when the AI was on.
- Removed the unused tool-calling router and its dispatcher (about 650 lines). Below the AI turn, understanding is rules only: no second model is asked.
- Adding a party now shows a card and waits for "haan", like every other entry. A mistyped GSTIN is refused instead of the party being saved without it. "Supplier add karo X" no longer leaks "karo" into the name.
- Financial reports respect the sender's role on both paths.
- Team members: a WhatsApp number's thread (its messages, drafts, replies) is now separate from the books it writes to. A team member's thread points at the company's books, so staff entries land in the owner's books while each person keeps their own draft. A thread that already has entries of its own is never re-pointed.
- Joining: the owner sends `invite staff` (or `invite accountant`) and gets an 8-digit, one-time, 24-hour code; the team member sends `join <code>` from their phone. Wrong codes are rate-limited per number and get no reply.
- The confirm card says when the party's state is unknown and how to set it, instead of silently assuming same-state GST.
- If a message cannot be queued, its id is released so WhatsApp's retry is processed rather than dropped as a duplicate.

Verified
- 305 unit tests, 20 database tests. The new ones drive the real chat flow: reports and commands with the AI off, with the AI on using a stand-in model (and asserting the model is not called for plain commands), staff role limits, a staff number joining by code, owner and staff drafts open at the same time without interfering, a staff entry over the limit approved into the company's books.
- The project's own eval, chunk C07, offline mode: unconfirmed writes went from 28 of 93 to 0. Pass rate 24 to 43 of 93; the rest are rule-parser gaps the AI mode covers, and 12 are dataset rows using sample GSTINs with invalid check digits.
- Typecheck, lint (no errors), production build.

Not done, and why
- Live-AI eval was not run. It needs the Anthropic key from `.env`, which I do not read, and it spends API credit. To run it: `EVAL_DATABASE_URL=<local test db> npm run eval:chunk -- --chunk C07 --mode live` (earlier baseline: 77 of 93, 0 unconfirmed writes). The AI prompt gained nine lines for the new reports and commands; this run is the check that nothing else shifted.
- The rule-based parser was kept, not removed. It is what runs when no AI key is set, and the end-to-end tests depend on it. The plan said to remove it; removing it would have taken away offline operation for no gain.
- `customer-flow.ts` was not split. It is still one 2,675-line file. New code went into its own modules (`conversation.ts`, `intents.ts`, `team-link.ts`, `inbound-router.ts`, `ledger/`). Splitting the rest safely needs the live eval as a safety net.
- The queue worker still runs inside the web process. Message handling already catches its own failures and tells the user; moving the worker out is a deployment change left for phase 8.

For the owner
- The AI model ids are fixed in code to `claude-haiku-4-5-20251001` and `claude-sonnet-4-6`. Newer models exist; `ANTHROPIC_MODEL` overrides the first choice. Changing the default should be done together with a live eval run.

## Phase 4 · Tally bridge — done in code; not yet run against a real Tally

Restored from git (commit before `6457a2a`), then adapted
- The Windows-side connector (`connector/`): reads and writes Tally over its XML port, polls this desk with a token, makes outgoing calls only.
- Server: job queue, claim and completion, pull of Tally's masters and vouchers into the mirror tables, undo of what a push created, connector tokens. Routes `/api/connector/*` and `/api/tally/*`.
- Desk: "Tally sync" module with connector tokens, company linking, push and pull status.

Changed from the old version
- A pushed voucher now carries the exact debit and credit lines our ledger holds, and the connector writes those lines as they are (refusing a voucher that does not balance). Practiq and Tally therefore agree line for line.
- All eight voucher types are supported; the old code handled five. Credit notes, debit notes and journals (including the reversal written by an undo) now reach Tally.
- Ledgers missing in Tally are created under the same group our chart uses.
- Entries saved for a company linked in AUTO mode are queued for Tally on the connector's next poll, with no button to press. Only entries made after linking are sent: linking never pushes old books into Tally. REVIEW mode companies are pushed only by hand.
- "In Tally" is tracked by the Tally voucher id, not by status, since entries saved in Practiq are already marked saved.

Verified
- 317 unit tests (Tally mapping, books and summary tests are back in the suite), 9 connector tests, 22 database tests.
- New end-to-end test: entries saved in Practiq are claimed by the real connector code, written to a mock Tally, and reported back; the ledgers land in the right Tally groups; a second and third poll post nothing twice; an entry made before linking is not sent; the same run pulls Tally's ledgers into the mirror; a REVIEW-mode company is not auto-pushed.
- Connector routes return 401 without a valid token (checked on the local server).

Not verified, and what it needs
- Nothing here has talked to a real TallyPrime or Tally.ERP 9. The mock Tally answers the way the earlier tests recorded; real Tally can differ by version and configuration. The first real run should be against a copy of a company, in REVIEW mode.
- Packaging as a Windows app was not done. The connector runs with Node 22 via `practiq-connector.cmd`. A single-file installer needs a Windows machine to build and test.

Design note
- Write intents (phase 2) decide whether an entry may be saved. Tally jobs carry a saved entry to Tally. The intent's "claimed" and "submitted" states stay unused: the job queue already tracks that and is tested.

## Phase 5 · Documents and bank statements — done

Built
- Bank statement lines are matched against the books before anything is offered for posting: same direction, same amount to the paisa, dated within three days, one book entry per line. A matched line is marked "already in the books as <number>" and cannot be posted again. A statement uploaded twice finds its earlier lines.
- A statement or register sent on WhatsApp is never posted by itself, whatever the auto setting. The sender gets a summary (lines read, already in books, waiting for review) and is told nothing was saved. Auto-posting stays available only for a digital file uploaded on the desk.
- Scanned statements (no text layer) are transcribed by the vision model when the AI is on. The model is told to copy, never calculate. Each line is then checked against the statement's own running balance, lines that break it are flagged with the expected figure, and a scanned statement always waits for review.
- Team members' files go to the company's books.
- The bill-photo reader had been failing on every call (it was handed the wrong function as its network call). Fixed and tested. It stays behind `BILL_VISION_FIRST=1` because the general document reader has been handling every photo and the fixed reader has never run on real ones.

Verified
- 322 unit tests, 24 database tests. New: a receipt recorded earlier is matched by the statement line and the bank balance counts it once; a re-upload matches every line; a WhatsApp statement in auto mode posts nothing; a file that cannot be downloaded imports nothing; equal deposits pair one for one; the balance check points at the misread line; the scan reader keeps only real transaction rows.

Not verified
- The scan reader and the bill-photo reader have been exercised with a stand-in model only. Their accuracy on real documents needs a live run with real samples.

## Phase 6 · GST returns and native invoicing — done; Easy Tally removal held for the owner

Built
- Native invoices: `createInvoice` and `POST /api/invoices`, with a desk screen ("New invoice (books)"). Sale or purchase, several GST rates on one invoice, round-off to the rupee, next number from the series or a typed one (duplicates refused), ledger posting through the same engine as WhatsApp, party created or completed, stock moved for lines that name a stock item (others are listed, not dropped), period lock respected. The invoice PDF opens from the result.
- Tax is never split on a guess: an invoice with GST is refused until the party's state (or GSTIN) and the business's own state are known.
- GST return working papers from the books (`/api/gst`, desk screen "GST from books"): GSTR-1 with B2B, B2C large, B2C small by state and rate, credit notes, HSN summary and document range; GSTR-3B with outward supplies, input credit as recorded, and set-off in the statutory order (IGST credit first, CGST never against SGST). Warnings list what must be fixed before filing: missing HSN, unknown party state, repeated invoice numbers, purchases without the supplier's GSTIN.
- Fixed: stock value reports subtracted sales that are already stored as negative movements, so reported stock rose with every sale. Corrected in the WhatsApp stock report and in the ledger's closing stock (P&L and balance sheet).

Verified
- 327 unit tests, 25 database tests. The invoice test checks hand-worked figures (taxable 1,999.49, CGST 114.95, SGST 114.96, round-off -0.40, total 2,229.00), the ledger tying, stock, numbering, duplicate refusal, the GSTR-1 buckets and the GSTR-3B set-off.
- Run for real: a second copy of the app on the test database, a registered admin, and every new API called over HTTP with that login: invoice refused before the business state is set, then saved; trial balance; GSTR-1 and 3B; approvals inbox; invoice PDF; 401 without a session. The invoice form was filled and saved in a headless browser and the GST screen loaded the month; screenshots checked.

Limits
- The GST output is working papers, shown as tables and a JSON download. It is not the portal's upload format and has not been validated against the GST offline tool.
- The desk's legacy stylesheet zeroes padding on every element and beats utility classes. New screens set button padding inline; older screens have the same tight buttons.

Held for the owner: removing Easy Tally
- Not removed. It still provides screens with no native replacement yet (dashboard, recurring invoices, receipts, its own reports and settings), and it holds its own data as JSON files on the server. Removing it now would take working screens away and orphan that data.
- What removal needs: (1) the owner's go-ahead, (2) an import of the Easy Tally JSON data into the ledger, (3) native recurring-invoice and receipt screens. Until then it stays locked down behind the phase 0 proxy checks.

## Phase 7 · Collections and reminders — done

Built
- Receivables by the age of each unpaid bill (0–30, 31–60, 61–90, 90+ days). The amount owed comes from the ledger; receipts settle the oldest bills first; anything the bill list cannot explain is shown as its own "On account" line.
- Payment reminders with four safeguards, because they go to people outside the business:
  1. The party must have agreed. Reminders are off for every party until someone ticks "Agreed to reminders".
  2. Nothing is sent without approval. "reminders" (WhatsApp) or "Prepare the list" (desk) only makes the list; "send reminders <n>" or the Send button sends it. Sending is one conditional update, so a double tap cannot send twice.
  3. A cooldown (7 days by default), a minimum age (7 days) and a minimum amount (Rs 100), per company.
  4. STOP. A party who replies stop, unsubscribe, band karo or similar is switched off for good and cannot be switched back on from the desk.
- Each party is checked again at the moment of sending: someone who paid, or said STOP, after the list was made is skipped.
- In live mode a reminder is sent as a WhatsApp template (default name `payment_reminder`), and sending is refused with a clear message until an approved template of that name exists. WhatsApp requires a template for messages to people who have not written in the last 24 hours.
- Desk "Collections" screen: the ageing table with totals, the agreed-to-reminders switch per customer, the prepared list, send and cancel, and recent reminders.
- A scheduled routine endpoint (`POST /api/cron/collections`, needs `CRON_SECRET`). It prepares the list and tells the owner on WhatsApp. It never sends a reminder by itself.

Verified
- 330 unit tests, 27 database tests. End to end: FIFO settlement into buckets, only agreed parties listed with reasons for the rest, listing sends nothing, two sends at once produce one reminder, cooldown, a STOP from the party's own number through the inbound router, refusal to re-enable after STOP, skip when paid between list and send, staff refused.
- Screen checked in a headless browser against the running test instance; the endpoints return 401 without a session or secret.

For the owner
- Create and get approved a WhatsApp template named `payment_reminder` with four variables: party name, your business name, amount, bill numbers. Until then reminders cannot be sent in live mode.
- The weekly routine needs a timer that calls the cron endpoint with `CRON_SECRET`. It is not installed.

## Phase 8 · Hardening and usage credits — done; payments and public API held for the owner

Built
- Rate limits: sign-in (10 tries in 10 minutes per address and per account), registration (5 an hour per address), portal password set and reset (8 in 15 minutes). The reply is 429 with a retry time.
- Cross-site request check: a request that changes something and names another website as its origin is refused. Webhooks, the Tally connector and the cron endpoint are exempt because they authenticate with their own signature or secret. When the public host cannot be known (no `APP_URL`, no forwarded host) the check stands down rather than break every form.
- Security headers on every response: no content sniffing, same-origin framing only, strict referrer policy, a permissions policy, and HSTS.
- Usage credits: every AI call is metered into the business's credit balance (one credit = Rs 0.10 of AI cost by default, `CREDIT_VALUE_INR`). The platform admin grants credits and can switch enforcement on per business (`/api/credits`). Enforcement is off by default, so nothing changes until it is switched on.
- With enforcement on and credits gone, no AI call is made for that business (refused at the one wrapper every model call passes through), the rule-based understanding takes over, and the user is told once a day. Entries and reports keep working.

Verified
- 332 unit tests, 28 database tests, 9 connector tests, lint with no errors, production build.
- On the running test instance: cross-site POST 403, same-site POST 201, script with no Origin 201, webhook reaches its own gate, GET unaffected, all five headers present, sign-in returns 429 from the 11th try, credits API 401 without a session and 403 for a firm admin trying to grant.
- Database test: usage lowers the balance, an overdrawn business is still served when not enforced, an enforced empty balance makes zero model calls while the entry is still saved by the rules, the notice goes out once, a top-up restores AI.

Not built, and why
- Online payments (Razorpay) and pricing plans. Credits are granted by hand. Taking money needs the owner's gateway account, prices and refund rules, and payment code should not ship untested against the real gateway.
- Public REST API and agent tools: deferred, as agreed in the plan.
- A separate queue worker process: still inside the web process.
- Content security policy: needs an allow-list worked out against the live site (embedded billing app, inline styles).
- Voice transcription and the knowledge-base lookup call their providers directly, so they are neither metered into credits nor stopped when credits run out.
- `xlsx@0.18.5` has known published vulnerabilities (prototype pollution, and a regular-expression denial of service). The fixed versions are distributed from the vendor's own site, not from npm. Changing where a dependency is installed from is the owner's call.
- Rate limits live in the web process's memory. They reset on restart and would need Redis if the app ever runs on more than one server.

## After the first deploy (2026-12-29)

- Deployed to `test.metalink.vision` and pushed as branch `phase0-safety`.
- Correction to phase 0: the server already had a nightly database backup with an off-server copy to S3 (`taxone-pg-backup.timer`), and it is succeeding. The backup script and timer added in phase 0 were redundant and have been removed.
- Meta calls `/api/webhooks/whatsapp` only (2,100+ calls in the last week of proxy logs, none to the other path). The unused `/webhooks/whatsapp` route has been removed.
- Added `POST /api/cron/ledger-health` (needs `CRON_SECRET`): posts every client's vouchers to the ledger and reports whether each set of books ties and which vouchers could not be posted. It is the backfill check for a server that only has the built app.
- Added the weekly collections timer unit (`scripts/deploy/taxone-collections.timer`, Mondays 10:00 India time).

## AI request traces and vector search upkeep (2026-12-30)

Built
- AI request traces. Every model call is saved with what was sent (instructions, context, the user's message) and what came back, in a new `AiTrace` table (additive migration). It is captured in the one wrapper every model call passes through (`aiFetch`), so no reader is missed. Calls made for the same incoming message share a turn id.
- The AI usage screen has a new "AI request traces" panel: recent calls, search by message or answer, filter by reader or failed only, and the full prompt and answer on opening a row. Admins see their own workspace; the platform admin sees all. API: `GET /api/ai-traces`.
- A failed call now keeps the model's own error text (for example an unknown model name), which the logs only showed as "HTTP 404".
- Never kept: API keys, and the contents of photos and PDFs sent to the model. Traces are deleted after 30 days (`AI_TRACE_DAYS`). `AI_TRACE=off` stops recording. Saving a trace never delays or fails the message.
- Vector search was already running on the server (Qdrant and the Voyage key were set). Added what was missing around it: `npm run rag:seed`, `POST /api/cron/rag-seed` (needs `CRON_SECRET`; loads the built-in entries and runs a test search, for a server that only has the built app), and the settings in `.env.example`.

Verified
- 336 unit tests, typecheck, lint with no errors. Against the local database: a call is saved and listed with the user's name, another workspace cannot list or open it.
