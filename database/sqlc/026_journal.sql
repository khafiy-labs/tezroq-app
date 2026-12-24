-- sqlc reads this file instead of migration 026. The views are tables here,
-- because sqlc cannot resolve the columns of a LATERAL VALUES list.
CREATE TABLE tezroq.disbursements (
 organization_id uuid NOT NULL, store_id uuid NOT NULL, branch_id uuid NOT NULL,
 id uuid NOT NULL, actor_id uuid NOT NULL, kind text NOT NULL, source text NOT NULL, reason text NOT NULL,
 payment_id uuid, reverse_id uuid, currency text NOT NULL, register text NOT NULL,
 amount_minor bigint NOT NULL, account text NOT NULL, created_at timestamptz NOT NULL
);
CREATE TABLE tezroq.journal_entries (
 organization_id uuid NOT NULL, store_id uuid NOT NULL, branch_id uuid NOT NULL, order_id uuid,
 actor_id uuid NOT NULL, created_at timestamptz NOT NULL, kind text NOT NULL, source_id uuid NOT NULL,
 currency text NOT NULL, amount_minor bigint NOT NULL, debit text NOT NULL, credit text NOT NULL
);
CREATE TABLE tezroq.journal_lines (
 organization_id uuid NOT NULL, store_id uuid NOT NULL, branch_id uuid NOT NULL, order_id uuid,
 actor_id uuid NOT NULL, created_at timestamptz NOT NULL, kind text NOT NULL, source_id uuid NOT NULL,
 currency text NOT NULL, account text NOT NULL, debit_minor bigint NOT NULL, credit_minor bigint NOT NULL
);
