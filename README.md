# Practiq

Shared WhatsApp desk for a CA firm. One inbox for every client, a record of which staff member replied, and the official WhatsApp Business Cloud API when you are ready to leave mock mode.

Phase 1 is the desk itself: workspaces with admin and staff roles, client records, message history, text replies, and approved templates. Scheduled reminders, file bytes, tasks, Excel mapping, and Tally are stubs in `src/lib/phase2/` and listed under Settings.

This is an independent practice tool. It is not Vyapar TaxOne and it does not use unofficial WhatsApp libraries.

## Run it locally

You need Node.js 22 and PostgreSQL 16 (Supabase works the same way once you have a connection string).

```bash
cp .env.example .env
# edit DATABASE_URL if your local Postgres user is not practiq/practiq
npm install
npx prisma migrate dev
npm run db:seed
npm run dev
```

Open [http://127.0.0.1:4317](http://127.0.0.1:4317). After login you land on **GST Billing** — the full [Easy Tally](https://easytally.in) app embedded at `/gst-billing` (same UI and features as `new tally design /Free-GST-Billing-Software/`).

### Easy Tally (GST billing) embedded

The billing UI is the upstream Vite app, built into `public/easy-tally/`. Data is stored as JSON via the Easy Tally Express server (not Practiq Postgres yet).

```bash
# Sync from design folder (when you update the reference app)
npm run easy-tally:sync

# Build static assets for Next to serve
npm run easy-tally:build

# JSON API (run in a second terminal while developing)
npm run easy-tally:api
```

Set `EASY_TALLY_API_URL` if the API is not on `http://127.0.0.1:47371`. Next proxies browser calls from `/easy-tally-api/*` to that server.

Production: run `easy-tally:build` before packaging the release, include `public/easy-tally/` in the deploy tarball, and run `npm run easy-tally:api` (or `scripts/deploy/taxone-easy-tally-api.service`) beside the main `taxone` service.

Seeded firm **Sharma & Associates**. These passwords are in the repo on purpose so the demo starts without a signup email. Do not use them on a public server.

| Person | Role | Email | Password |
| --- | --- | --- | --- |
| Ananya Shah | Super admin | ananya@sharma-associates.example | desk-admin |
| Rohan Iyer | Staff | rohan@sharma-associates.example | desk-staff |

Create another firm from the register page if you want an empty workspace. New firms start with no clients and no templates.

`WHATSAPP_MODE=mock` is the default. Sending a reply, a template, or “Simulate reply” / “Simulate Excel” only writes Postgres. The inbox polls every few seconds, so a second browser signed in as Rohan sees Ananya’s reply without a refresh.

Check the project:

```bash
npm test
npm run lint
npm run typecheck
npm run build
```

## What the desk does

- Sign in to a workspace as admin or staff. Admins can add staff from Settings.
- Shared inbox: client list, search, unread and waiting filters, full thread, reply box.
- Every outbound message stores the staff member who sent it.
- Clients: name, WhatsApp number, optional GSTIN, notes. Create, edit, delete.
- Approved template catalog. Mock mode stores the rendered body. Live mode calls the Cloud API with that template name, language, and body parameters.
- Incoming webhook stores text and media metadata (id, mime type, filename, sha256). The file bytes are not downloaded.
- Free-form replies in live mode are refused when the client has not written in the last 24 hours. Templates are still allowed. That matches WhatsApp’s customer-care window.

## WhatsApp Cloud API

Use the official Cloud API only. Practiq posts to `https://graph.facebook.com/{version}/{phone-number-id}/messages` and accepts Meta’s webhook. It does not speak the WhatsApp Web protocol.

1. Create an app at [developers.facebook.com](https://developers.facebook.com/) and add the WhatsApp product.
2. In WhatsApp → API setup, copy the **Phone number ID** into `WHATSAPP_PHONE_NUMBER_ID` and the temporary token into `WHATSAPP_TOKEN`. A temporary token dies in about 24 hours. For anything you leave running, create a System User token in Business Manager with `whatsapp_business_messaging` and `whatsapp_business_management`.
3. Copy the **WhatsApp Business Account ID** into `WHATSAPP_BUSINESS_ACCOUNT_ID`.
4. In App settings → Basic, copy the **App secret** into `WHATSAPP_APP_SECRET`.
5. Choose a long random `WHATSAPP_VERIFY_TOKEN`. You type the same value into Meta and into `.env`.
6. Deploy the app somewhere Meta can reach over HTTPS (see below). Set the callback URL to `https://YOUR_DOMAIN/api/webhooks/whatsapp` and subscribe to the **messages** field.
7. Create templates in WhatsApp Manager whose names and languages match the rows in Settings. The seed uses `document_request`, `gst_filing_reminder`, `docs_received`, `tally_posted_hinglish`, and `tally_posted_english`, language `en`. The two Tally templates need a document header. Until those exist and are approved, live template sends will fail. The text you see in Practiq is the local preview; Meta sends the approved translation.
8. Set `WHATSAPP_MODE=live` and `WHATSAPP_WORKSPACE_SLUG` to the firm that owns the number (`sharma-associates` for the seed).
9. Put the public origin in `APP_URL`.

Meta must hit a public HTTPS URL. On a laptop, `cloudflared tunnel --url http://127.0.0.1:4317` gives you one without opening a port. Point the webhook at that host.

A local unsigned POST works only while `WHATSAPP_APP_SECRET` is empty and mode is mock:

```bash
curl -s -X POST http://127.0.0.1:4317/api/webhooks/whatsapp \
  -H 'content-type: application/json' \
  -d '{"object":"whatsapp_business_account","entry":[{"changes":[{"value":{"contacts":[{"wa_id":"919820011223","profile":{"name":"Nikhil Mehta"}}],"messages":[{"from":"919820011223","id":"wamid.local.1","timestamp":"1764000000","type":"text","text":{"body":"Register is on the way."}}]}}]}]}'
```

Verify the handshake:

```bash
curl -s "http://127.0.0.1:4317/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=practiq-verify-token&hub.challenge=12345"
```

That prints `12345`. In live mode a webhook POST without a valid `X-Hub-Signature-256` is rejected.

WhatsApp bills conversations separately from hosting. Check Meta’s current pricing before you message real clients. Mock mode never calls Meta.

## Deploy on a student budget

Keep the UI and the API in this one Next.js app. Splitting them means the session cookie has to cross origins. Two setups stay inside free tiers:

**Vercel + Supabase (least to operate).**

- Create a free Supabase project. In Project Settings → Database, copy the URI.
- `DATABASE_URL`: the pooler URI (port 6543) with `?pgbouncer=true&connection_limit=1`.
- `DIRECT_URL`: the direct URI (port 5432). Prisma uses it for migrations. Locally, set both to the same URL.
- Push this repo to GitHub and import it on Vercel’s hobby plan. Set every variable from `.env.example`. `SESSION_SECRET` should be a long random string. `WHATSAPP_MODE=mock` until the webhook is verified.
- Run `npx prisma migrate deploy` once against `DIRECT_URL` (Vercel does not run migrations for you). Never run `db:seed` against a live database: it only loads demo data with `ALLOW_DEMO_SEED=1` and refuses when `NODE_ENV=production`.
- Callback URL: `https://<your-app>.vercel.app/api/webhooks/whatsapp`.

**AWS (production today).**

- Public desk: [https://test.metalink.vision](https://test.metalink.vision) (`APP_URL` on the server).
- EC2 hosts the Next.js app at `/var/www/taxone` (systemd `taxone`), Postgres in Docker `taxone-postgres`, nginx in front on 443.
- WhatsApp callback: `https://test.metalink.vision/api/webhooks/whatsapp`.
- Deploy from your Mac: build (`npm run build`), pack `.next` + `public` + `package*.json` + `prisma` + `next.config.ts`, copy to the server, `prisma migrate deploy`, `systemctl restart taxone`. Use a staging dir on disk (`~/taxone-staging`), not `/tmp` — the instance tmpfs is small.

**Render (Blueprint in this repo).**

- Push `render.yaml` to GitHub. In [Render Blueprints](https://dashboard.render.com/blueprints), connect `https://github.com/sp48844895-cmd/Taxone-chat-clone` (or your fork).
- The blueprint creates a Postgres database and a Node web service. Migrations run on each deploy via `npm run db:deploy`.
- After the first deploy, set `APP_URL` to `https://<service-name>.onrender.com` in the service environment.
- Health check: `/api/health`. Optional `REDIS_URL` (Render Key Value or any Redis) speeds up per-phone WhatsApp queueing; without it the app uses an in-process fallback.
- Switch `WHATSAPP_MODE` to `live` only after Meta webhook verification against `APP_URL/api/webhooks/whatsapp`.

**One small VPS, if you would rather not use Vercel.**

- Oracle Cloud’s always-free ARM shape, or the cheapest Hetzner box, is enough.
- Install Node 22, PostgreSQL, and Caddy. Caddy gets you HTTPS, which Meta requires.
- `npm ci && npx prisma migrate deploy && npm run build && npm start`.
- Point the domain at the box and use that origin as `APP_URL` and the webhook.

Do not put the Postgres password or the WhatsApp token in the repo. `.env` is gitignored. `.env.example` is the list of names.

## Tally connector

Tally Prime and ERP 9 stay on the firm's Windows PC. Practiq never opens port 9000 to the internet. A small Node program on that PC logs into Practiq with a workspace token, polls for jobs, and posts Tally's XML API on `http://127.0.0.1:9000`.

Install on the Tally PC:

1. Install Node.js 22.
2. In Tally, turn on the HTTP/XML server (TallyPrime: Exchange → Data Synchronization, or the classic "Tally is acting as" HTTP server on port 9000). Leave the company you want to post into open, or allow Tally to load companies on request.
3. Copy the `connector/` folder onto that PC.
4. In Practiq, as an admin, open Settings → Tally connector → Create token. Copy the `prq_…` value once.
5. Copy `connector/connector.env.example` to `connector/connector.env` and set `PRACTIQ_URL`, `PRACTIQ_TOKEN`, and `TALLY_URL`.
6. Double-click `practiq-connector.cmd`, or run `node index.mjs` inside `connector/`.

In the Tally screen, refresh companies, link the client, fetch ledgers, paste workbook rows, review the suggested ledgers, and push. The connector creates missing ledgers under Sundry Debtors, Sundry Creditors, Sales Accounts, or Purchase Accounts, then creates the sales or purchase voucher. Each voucher row shows queued, pushed, or the Tally error.

Try it without Tally by running the mock server:

```bash
node connector/mock-tally.mjs
```

Point `TALLY_URL` at `http://127.0.0.1:9000`. The mock already contains "Sharma & Associates Books" and "Oasis Foods Books".

Staff only see clients an admin assigns to them. Rohan is assigned to Mehta Traders, Oasis Foods, and Kapoor Textiles. A WhatsApp number that is not on a client gets a fixed "not registered" reply. That reply contains no names, GSTINs, or voucher data, and the incoming text is not stored.

What real Tally still needs before you trust a posting:

- A licensed Tally Prime or ERP 9 company, with the HTTP server actually answering on port 9000. The mock matches the XML shape we send; a live company can add extra tags or refuse a voucher for GST, inventory, or cost-centre reasons this slice does not model.
- The company open in Tally, and voucher types named Sales and Purchase.
- No inventory lines, GST ledgers, or bill-wise allocations yet. Amounts are a single party ledger and a single sales or purchase ledger.
- Workbook bytes are still not downloaded from WhatsApp. Paste the rows. Automatic Excel parsing is still the later mapping step.
- The connector is a Node script with a `.cmd` launcher, not a signed Windows installer.

### Pull from Tally into Taxone

The same connector also reads the books back. Taxone queues a `PULL_BOOKS` job for every linked Tally company every `TALLY_PULL_MINUTES` (default 10, `0` turns it off), and **Sync now** on the Tally screen queues one straight away.

- Read: company details, groups, ledgers with opening and closing balance and party GSTIN / address / state, stock items with closing quantity, rate and value, and vouchers with their ledger and item lines.
- Only Export requests go to Tally during a pull. Nothing is written.
- Masters are read in full each time. Vouchers are read month by month on a full pull (Sync now, and once a day), otherwise only vouchers whose Tally ALTERID is above the last one stored.
- Rows are keyed by Tally GUID, so a second pull updates them. A full pull drops vouchers and masters that were deleted in Tally.
- Pulled vouchers live in their own table and are never pushed back. A voucher Taxone pushed is marked "sent from Taxone" when it comes back.
- Before a push, the connector looks the voucher up in Tally by type, number and date, so a retried job does not post a second copy.
- If Tally is closed the job fails with a clear message on the Tally screen and the next pull tries again.

On WhatsApp a linked client can ask `tally Ramesh ka balance`, `tally outstanding`, `tally kitna lena hai`, `tally cash`, `tally bank` or `tally stock cement`. Only messages with the word "tally" are read this way.

## Automatic Tally posting

After a bank statement, sales or purchase bill, or party list is extracted, Practiq posts it without a second click. Each client chooses **Post automatically** or **Hold every row for review**. Automatic is the default. A row posts only when its confidence is at least the client's threshold (default 0.80). A clear keyword match or a specific bank rule clears that bar. A mock-AI guess such as `Bill #`, or a narration parked in Suspense, stays on the review grid.

Before the voucher is sent, the connector creates anything the company does not already have:

- the company link, matched from the cached company list or created under the client name
- party ledgers under Sundry Debtors or Sundry Creditors, with GSTIN and state when the row has a GSTIN
- CGST, SGST, and IGST under Duties & Taxes
- sales, purchase, and bank ledgers under the matching groups
- stock items and units when a bill has a quantity
- the voucher type (Sales, Purchase, Payment, Receipt, Contra)

A retry does not create a second voucher. Sales and purchase rows are matched on invoice number, date, party, and amount. Bank lines are matched on date, narration, and the debit or credit. Tally's own "already exists" reply is treated as success and is not logged again.

Every master and voucher the connector actually creates is stored with the delete details. The Tally screen lists them and can queue an undo.

When the connector reports that a bill or statement was posted, Practiq replies on WhatsApp to that client's saved number only. The reply has two parts: a PDF of the voucher (firm name, books, invoice number, date, party, GSTIN, line, taxes, and total) and a summary of what changed. The same summary is the message in the Practiq thread, with the PDF attached. The client's panel chooses the language. Hinglish is the default.

```
✅ Aapka bill Tally me add ho gaya!
Invoice No: INV-102 | Date: 27-11-2026
Party: Mehta Traders
GSTIN: 27AABCM1234R1ZV
Taxable: ₹10,000 | CGST: ₹900 | SGST: ₹900 | Total: ₹11,800
Voucher type: Sales
Naye ledger banaye: Mehta Traders (Sundry Debtors)
Skip (duplicate): koi nahi
Review me rakha: INV-104 (70%)
```

English uses the same lines: "Your bill has been added in Tally.", "New ledgers", "Skipped duplicates", and "Held for review".

Inside the 24-hour customer-care window the summary is a normal document message and the PDF is the attachment. Outside that window WhatsApp only accepts an approved template, so Practiq sends one of these instead, with the PDF as the document header. Create both in WhatsApp Manager as Utility templates, language English, header type Document:

`tally_posted_hinglish`

```
Aapka bill Tally me add ho gaya.
Invoice No: {{1}}
Date: {{2}}
Party: {{3}}
Amount: {{4}}
Details: {{5}}
```

`tally_posted_english`

```
Your bill has been added in Tally.
Invoice No: {{1}}
Date: {{2}}
Party: {{3}}
Amount: {{4}}
Details: {{5}}
```

`{{1}}` is the invoice number, `{{2}}` the date, `{{3}}` the party, `{{4}}` the total, and `{{5}}` the voucher type plus any new masters, skipped duplicates, and rows held for review. The thread still shows the full summary. A connector retry does not send a second message for the same voucher.

## WhatsApp number

The test number is +1 555-629-5695, phone number id `1544956465360407`, business account `1107839908959373`, app `1747464203148563`. Super admin opens WhatsApp settings to store the access token and app secret encrypted. Saved values override the environment. The webhook is `/webhooks/whatsapp`. Signature check runs only when an app secret is set. Mock mode stays available.

Only admin-approved numbers get a reply. Everyone else is listed under Approvals with the message text and no automatic answer. Approve can send a 48-hour set-password email when the client has an email. Block or an expiry date stops both WhatsApp replies and the client portal.

Approved clients can ask for sales, purchases, outstanding, bank, or GST for a period and receive a short summary plus Excel and PDF of their own rows. A pasted bill is parsed, missing fields are asked one at a time, and Haan/Nahi confirms before Tally unless that client turns confirmation off. An abandoned question stays in Books as details pending.

Books lists mirrored vouchers with filters and CSV/Excel export. The voucher page retries or undoes. If the connector is offline the job stays queued and is retried up to three times when the connector polls again.

Parties belong to one client. GSTIN, phone, and email are checked, and a duplicate asks to update, create a flagged copy, or cancel. The same choice applies when a super admin adds a client with a repeated phone, GSTIN, or email.

## Bank statements

Upload a PDF, Excel, or CSV on the Statements screen, or let a client send one on WhatsApp. Practiq detects HDFC, SBI, ICICI, Axis, and Kotak layouts and pulls the date, narration, debit, credit, and balance. Mock AI (no API key) suggests a ledger and whether the line is a payment, receipt, or contra. If you correct a ledger, the next statement for that client reuses it when the narration repeats. Confident lines post as payment, receipt, or contra vouchers. The rest wait on the review grid.

`AI_MODE=mock` is the default. A scanned PDF has no text layer; mock OCR reads it when the file name names the bank (`hdfc-scanned.pdf`). A digital PDF, spreadsheet, or CSV is read from the file itself. WhatsApp still stores only the file name, so a recognised statement name uses the matching sample layout until the file bytes are stored.

## Excel registers

Any `.xlsx`, `.xls`, or `.csv` that is not a bank statement is treated as a register or a bill. Practiq picks the sheet and header row that contain the most invoice, party, date, GSTIN, taxable, CGST, SGST, IGST, total, HSN, quantity, and unit headings, including headers that sit under a merged title. Indian dates (`04/10/2026`, `09-10-2026`, `02.10.2026`, Excel date cells) and Indian amounts (`1,18,000.50`) are normalised. Odd headings such as `Bill #` or `GSTN` are filled in by mock AI and stay in review at the default threshold. Keyword-mapped purchase and sales bills post on their own, with GST lines and, when a quantity is present, a stock item. When you correct a column, that header template is remembered for the same client. A party list creates ledgers instead of vouchers.

A WhatsApp file named like `sales-register-oct-2026.xlsx` uses the built-in sample, because the chat only keeps the file name. Upload the real workbook when you have it.

## Later phases

| Piece | Where it will go |
| --- | --- |
| Scheduled reminders with BullMQ and Redis | `src/lib/phase2/reminders.ts` |
| Download media into S3 or R2 | `src/lib/phase2/documents.ts` |
| Tasks created from a message | `src/lib/phase2/tasks.ts` |
| AI column mapping for sale and purchase Excel files | `src/lib/phase2/excel-mapping.ts` |

Settings still lists those. Tally posting itself is the connector described above.
