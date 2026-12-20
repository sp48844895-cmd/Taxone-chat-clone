# Taxone eval (dry run)

Dataset: dataset/tally_bot_tests_all.jsonl (built from the chunked test file with build-dataset.py).
The source .txt only has messages, so expected intent, behaviour and must_not rules were labelled per chunk by build-dataset.py.

Safety: the runner refuses NODE_ENV=production, refuses a database that is not local, and refuses a
database whose name does not contain "eval" or "test". It forces WHATSAPP_MODE=mock and reads replies
from collectReplies, so nothing is sent on WhatsApp. Each run uses its own workspace in the test
database and deletes it afterwards. Tally jobs are counted and reported. Reports mask phone, GSTIN,
PAN, bank account and IFSC.

Run (EVAL_DATABASE_URL must point at a local test database with migrations applied):

    EVAL_DATABASE_URL=postgresql://USER@127.0.0.1:5432/taxone_eval npm run eval:chunk -- --chunk C07 --mode live
    EVAL_DATABASE_URL=... npm run eval:blockers -- --mode live
    EVAL_DATABASE_URL=... npm run eval -- --mode live            # all chunks

Flags: --chunk C07[,C11]  --blockers  --concurrency 5  --mode live|mock  --limit N  --dataset PATH  --out DIR

Live mode needs ANTHROPIC_API_KEY in the environment. Use Node 20: on Node 24 the AI usage wrapper
fails with "Cannot read private member #state".
