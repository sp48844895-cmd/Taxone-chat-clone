-- Payment mode is only Cash, UPI or Bank. Older entries saved as Card (or anything else) become Bank.
UPDATE "MoneyEntry" SET "mode" = 'Bank' WHERE "mode" NOT IN ('Cash', 'UPI', 'Bank');

-- Income / expense drafts still waiting for confirmation keep their mode inside the JSON.
UPDATE "Intake"
SET "parsed" = jsonb_set("parsed"::jsonb, '{draft,mode}', '"Bank"'::jsonb)::json
WHERE "parsed"::jsonb ->> 'money' = 'true'
  AND "parsed"::jsonb -> 'draft' ->> 'mode' IS NOT NULL
  AND "parsed"::jsonb -> 'draft' ->> 'mode' NOT IN ('Cash', 'UPI', 'Bank');
