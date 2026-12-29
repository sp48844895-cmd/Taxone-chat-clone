# Before the next deploy

Nothing on this branch (`phase0-safety`) has been deployed. Work through this list first.

## Must do, or something will break

1. **Meta app secret.** Inbound WhatsApp is now refused unless the app secret is set (WhatsApp settings on the desk, or `WHATSAPP_APP_SECRET`). Confirm it is set on the server before deploying.
2. **`SESSION_SECRET`.** Portal links no longer fall back to a built-in secret. It must be set (it already has to be for sign-in).
3. **`APP_URL`.** Set it to the public address (for example `https://test.metalink.vision`). The cross-site check and the links in mail use it.
4. **Database migrations.** `npx prisma migrate deploy` applies eight new migrations. All are additive: new tables, new columns, one new enum value. Take the usual database backup first (the deploy script does).
5. **Ledger backfill.** After migrating, run `npm run ledger:backfill` once and read the output. It posts every existing voucher to the new ledger and lists, per client, any voucher whose figures do not add up. Those are not lost; they are listed for someone to correct.

## Behaviour your users will notice

- A staff entry of Rs 50,000 or more now waits for the owner's approval instead of being refused.
- "Add party" on WhatsApp now shows a card and waits for "haan".
- A bank statement or register sent on WhatsApp is no longer posted by itself; it waits for review on the desk.
- Deleting a posted voucher on the desk now cancels it with a reversal entry; both stay visible.
- Stock value in reports will drop to its true figure where sales had been inflating it.
- P&L now includes opening and closing stock. The balance sheet no longer forces itself to balance; if opening balances do not tie it says so.
- Mistyped GSTINs (wrong check digit) are refused.

## Decide before switching these on

- **Tally:** install the connector on the Windows PC, link a company, and start in REVIEW mode on a copy of the company. AUTO mode sends every new entry to Tally.
- **Reminders:** get a WhatsApp template named `payment_reminder` approved (four variables: party, business, amount, bills). Tick "Agreed to reminders" only for customers who agreed.
- **Credits:** leave enforcement off until prices are decided.
- **Scheduled jobs:** nightly backup (`scripts/deploy/taxone-backup.timer`, needs `BACKUP_S3_URI` in `/etc/taxone-backup.env`) and the weekly collections routine (a timer calling `POST /api/cron/collections` with `CRON_SECRET`). Neither is installed.

## Still open

- Run the live AI eval once: `EVAL_DATABASE_URL=<local test db> npm run eval:chunk -- --chunk C07 --mode live`. The AI prompt gained a few lines; the earlier baseline was 77 of 93 with no unconfirmed writes.
- Find out which webhook address Meta is calling (`/api/webhooks/whatsapp` or `/webhooks/whatsapp`) and remove the other.
- Decide on Easy Tally removal, Razorpay and pricing, and the `xlsx` package (see `docs/PROGRESS.md`).
