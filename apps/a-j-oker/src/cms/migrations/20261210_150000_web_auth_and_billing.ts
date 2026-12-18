import { type MigrateUpArgs, sql } from "@payloadcms/db-sqlite";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.run(sql`CREATE TABLE IF NOT EXISTS accounts (
    id integer PRIMARY KEY NOT NULL,
    owner text NOT NULL,
    masked_phone text,
    notice_version text,
    consented_at text,
    profile text,
    updated_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    created_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
  )`);
  await db.run(sql`CREATE UNIQUE INDEX IF NOT EXISTS accounts_owner_idx ON accounts (owner)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS accounts_updated_at_idx ON accounts (updated_at)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS accounts_created_at_idx ON accounts (created_at)`);

  await db.run(sql`CREATE TABLE IF NOT EXISTS auth_identities (
    id integer PRIMARY KEY NOT NULL,
    owner text NOT NULL,
    provider text NOT NULL,
    subject_hash text NOT NULL,
    display_hint text,
    verified_at text,
    updated_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    created_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
  )`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS auth_identities_owner_idx ON auth_identities (owner)`);
  await db.run(sql`CREATE UNIQUE INDEX IF NOT EXISTS auth_identities_subject_hash_idx ON auth_identities (subject_hash)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS auth_identities_updated_at_idx ON auth_identities (updated_at)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS auth_identities_created_at_idx ON auth_identities (created_at)`);

  await db.run(sql`CREATE TABLE IF NOT EXISTS auth_challenges (
    id integer PRIMARY KEY NOT NULL,
    kind text NOT NULL,
    challenge_key text NOT NULL,
    secret_hash text,
    owner text,
    status text DEFAULT 'pending' NOT NULL,
    attempts numeric DEFAULT 0,
    payload text,
    expires_at text NOT NULL,
    updated_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    created_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
  )`);
  await db.run(sql`CREATE UNIQUE INDEX IF NOT EXISTS auth_challenges_challenge_key_idx ON auth_challenges (challenge_key)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS auth_challenges_owner_idx ON auth_challenges (owner)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS auth_challenges_updated_at_idx ON auth_challenges (updated_at)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS auth_challenges_created_at_idx ON auth_challenges (created_at)`);

  await db.run(sql`CREATE TABLE IF NOT EXISTS credit_accounts (
    id integer PRIMARY KEY NOT NULL,
    owner text NOT NULL,
    balance numeric DEFAULT 0 NOT NULL,
    total_recharged numeric DEFAULT 0 NOT NULL,
    total_donated numeric DEFAULT 0 NOT NULL,
    total_spent numeric DEFAULT 0 NOT NULL,
    updated_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    created_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
  )`);
  await db.run(sql`CREATE UNIQUE INDEX IF NOT EXISTS credit_accounts_owner_idx ON credit_accounts (owner)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS credit_accounts_updated_at_idx ON credit_accounts (updated_at)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS credit_accounts_created_at_idx ON credit_accounts (created_at)`);

  await db.run(sql`CREATE TABLE IF NOT EXISTS credit_ledger (
    id integer PRIMARY KEY NOT NULL,
    owner text NOT NULL,
    kind text NOT NULL,
    source text NOT NULL,
    delta numeric NOT NULL,
    balance_after numeric NOT NULL,
    reference text,
    note text,
    updated_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    created_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
  )`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS credit_ledger_owner_idx ON credit_ledger (owner)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS credit_ledger_reference_idx ON credit_ledger (reference)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS credit_ledger_updated_at_idx ON credit_ledger (updated_at)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS credit_ledger_created_at_idx ON credit_ledger (created_at)`);

  await db.run(sql`CREATE TABLE IF NOT EXISTS public_credit_pools (
    id integer PRIMARY KEY NOT NULL,
    day text NOT NULL,
    base_credits numeric NOT NULL,
    donated_credits numeric DEFAULT 0 NOT NULL,
    used_credits numeric DEFAULT 0 NOT NULL,
    updated_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    created_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
  )`);
  await db.run(sql`CREATE UNIQUE INDEX IF NOT EXISTS public_credit_pools_day_idx ON public_credit_pools (day)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS public_credit_pools_updated_at_idx ON public_credit_pools (updated_at)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS public_credit_pools_created_at_idx ON public_credit_pools (created_at)`);

  await db.run(sql`CREATE TABLE IF NOT EXISTS recharge_orders (
    id integer PRIMARY KEY NOT NULL,
    order_no text NOT NULL,
    owner text NOT NULL,
    package_id text NOT NULL,
    amount_fen numeric NOT NULL,
    credits numeric NOT NULL,
    provider text NOT NULL,
    status text DEFAULT 'pending' NOT NULL,
    provider_trade_no text,
    paid_at text,
    expires_at text,
    updated_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    created_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
  )`);
  await db.run(sql`CREATE UNIQUE INDEX IF NOT EXISTS recharge_orders_order_no_idx ON recharge_orders (order_no)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS recharge_orders_owner_idx ON recharge_orders (owner)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS recharge_orders_updated_at_idx ON recharge_orders (updated_at)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS recharge_orders_created_at_idx ON recharge_orders (created_at)`);

  await db.run(sql`CREATE TABLE IF NOT EXISTS redemption_codes (
    id integer PRIMARY KEY NOT NULL,
    code text NOT NULL,
    credits numeric NOT NULL,
    status text DEFAULT 'active' NOT NULL,
    redeemed_by text,
    redeemed_at text,
    expires_at text,
    note text,
    updated_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    created_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
  )`);
  await db.run(sql`CREATE UNIQUE INDEX IF NOT EXISTS redemption_codes_code_idx ON redemption_codes (code)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS redemption_codes_updated_at_idx ON redemption_codes (updated_at)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS redemption_codes_created_at_idx ON redemption_codes (created_at)`);

  await db.run(sql`CREATE TABLE IF NOT EXISTS wechat_oa_tokens (
    id integer PRIMARY KEY NOT NULL,
    app_id text NOT NULL,
    access_token text NOT NULL,
    expires_at text NOT NULL,
    updated_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
    created_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
  )`);
  await db.run(sql`CREATE UNIQUE INDEX IF NOT EXISTS wechat_oa_tokens_app_id_idx ON wechat_oa_tokens (app_id)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS wechat_oa_tokens_updated_at_idx ON wechat_oa_tokens (updated_at)`);
  await db.run(sql`CREATE INDEX IF NOT EXISTS wechat_oa_tokens_created_at_idx ON wechat_oa_tokens (created_at)`);

  // Backfill existing wechat_identities into accounts + auth_identities idempotently.
  await db.run(sql`
    INSERT OR IGNORE INTO accounts (owner, notice_version, consented_at, profile, updated_at, created_at)
    SELECT owner, notice_version, consented_at, profile, updated_at, created_at FROM wechat_identities
  `);
  await db.run(sql`
    INSERT OR IGNORE INTO auth_identities (owner, provider, subject_hash, verified_at, updated_at, created_at)
    SELECT owner, 'wechat_miniapp', 'legacy:' || key, consented_at, updated_at, created_at FROM wechat_identities
  `);
}

export async function down(): Promise<void> {
  throw new Error("账号、额度账本与充值订单记录不可自动丢弃；请先备份并按财务与隐私规程处理。");
}
