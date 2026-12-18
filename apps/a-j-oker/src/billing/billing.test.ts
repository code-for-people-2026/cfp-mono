import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "libsql";
import type { Payload } from "payload";
import { afterEach, describe, expect, it } from "vitest";
import {
  chinaDay,
  chinaDayBoundsUtc,
  CREDIT_PRICING,
  estimateChatCredits,
  FREE_LIMITS,
} from "./config";
import { createPaymentInstruction } from "./payment-gateway";
import {
  donateToPublicPool,
  getBillingStatus,
  getPublicPoolStatus,
  redeemCreditCode,
  reserveUsageCredits,
  settleUsageCredits,
} from "./service";

const tempDirs: string[] = [];

function createTestBillingPayload(dailyBaseCredits = 100): {
  payload: Payload;
  dbPath: string;
} {
  process.env.HELLO_PUBLIC_DAILY_CREDITS = String(dailyBaseCredits);
  const dir = mkdtempSync(path.join(tmpdir(), "aj-billing-test-"));
  tempDirs.push(dir);
  const dbPath = path.join(dir, "billing.db");
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE credit_accounts (
      id integer PRIMARY KEY NOT NULL,
      owner text NOT NULL UNIQUE,
      balance numeric DEFAULT 0 NOT NULL,
      total_recharged numeric DEFAULT 0 NOT NULL,
      total_donated numeric DEFAULT 0 NOT NULL,
      total_spent numeric DEFAULT 0 NOT NULL,
      updated_at text NOT NULL,
      created_at text NOT NULL
    );
    CREATE TABLE credit_ledger (
      id integer PRIMARY KEY NOT NULL,
      owner text NOT NULL,
      kind text NOT NULL,
      source text NOT NULL,
      delta numeric NOT NULL,
      balance_after numeric NOT NULL,
      reference text,
      note text,
      updated_at text NOT NULL,
      created_at text NOT NULL
    );
    CREATE TABLE public_credit_pools (
      id integer PRIMARY KEY NOT NULL,
      day text NOT NULL UNIQUE,
      base_credits numeric NOT NULL,
      donated_credits numeric DEFAULT 0 NOT NULL,
      used_credits numeric DEFAULT 0 NOT NULL,
      updated_at text NOT NULL,
      created_at text NOT NULL
    );
    CREATE TABLE recharge_orders (
      id integer PRIMARY KEY NOT NULL,
      order_no text NOT NULL UNIQUE,
      owner text NOT NULL,
      package_id text NOT NULL,
      amount_fen numeric NOT NULL,
      credits numeric NOT NULL,
      provider text NOT NULL,
      status text NOT NULL,
      provider_trade_no text,
      paid_at text,
      expires_at text,
      updated_at text NOT NULL,
      created_at text NOT NULL
    );
    CREATE TABLE redemption_codes (
      id integer PRIMARY KEY NOT NULL,
      code text NOT NULL UNIQUE,
      credits numeric NOT NULL,
      status text NOT NULL,
      redeemed_by text,
      redeemed_at text,
      expires_at text,
      note text,
      updated_at text NOT NULL,
      created_at text NOT NULL
    );
  `);
  db.close();
  const payload = {
    db: { clientConfig: { url: `file:${dbPath}` } },
  } as unknown as Payload;
  return { payload, dbPath };
}

afterEach(() => {
  delete process.env.HELLO_PUBLIC_DAILY_CREDITS;
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("billing pricing, public pool, redemption, donation & free limits", () => {
  it("computes token-based credits and China day bounds", () => {
    expect(estimateChatCredits(100, 100)).toBe(CREDIT_PRICING.chatMin);
    expect(estimateChatCredits(1000, 1000)).toBe(6);
    const day = chinaDay(new Date("2026-12-10T16:30:00.000Z"));
    expect(day).toBe("2026-12-11");
    const bounds = chinaDayBoundsUtc(day);
    expect(bounds.start).toBe("2026-12-10T16:00:00.000Z");
    expect(bounds.end).toBe("2026-12-11T16:00:00.000Z");
  });

  it("rejects unconfigured payment gateways and provides manual instructions", () => {
    expect(() =>
      createPaymentInstruction({
        orderNo: "AJ123",
        amountFen: 1000,
        credits: 1000,
        packageName: "轻享包",
        provider: "wechat_pay",
      }),
    ).toThrow(/微信支付/);

    const manual = createPaymentInstruction({
      orderNo: "AJ123",
      amountFen: 1000,
      credits: 1000,
      packageName: "轻享包",
      provider: "manual",
    });
    expect(manual.instructions).toContain("AJ123");
  });

  it("enforces free user 5/day compaction cap and public pool exhaustion", async () => {
    const { payload } = createTestBillingPayload(100);
    const freeOwner = "free-user-1";

    for (let i = 0; i < FREE_LIMITS.dailyCompactions; i++) {
      const res = await reserveUsageCredits(payload, freeOwner, {
        kind: "usage_compact",
        credits: CREDIT_PRICING.compact,
        reference: `compact:${i}`,
      });
      expect(res.source).toBe("public_pool");
    }

    await expect(
      reserveUsageCredits(payload, freeOwner, {
        kind: "usage_compact",
        credits: CREDIT_PRICING.compact,
        reference: "compact:6th",
      }),
    ).rejects.toThrow(/每日最多压缩上下文 5 次/);

    const pool = await getPublicPoolStatus(payload);
    expect(pool.usedCredits).toBe(FREE_LIMITS.dailyCompactions * CREDIT_PRICING.compact);
    expect(pool.remainingCredits).toBe(100 - FREE_LIMITS.dailyCompactions * CREDIT_PRICING.compact);
  });

  it("redeems credit codes, bills personal balance with settlement refund, and donates to public pool", async () => {
    const { payload, dbPath } = createTestBillingPayload(50);
    const paidOwner = "paid-user-1";
    const now = new Date().toISOString();
    const db = new Database(dbPath);
    db.prepare(
      `INSERT INTO redemption_codes (code, credits, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)`,
    ).run("AJ-GIFT-200", 200, now, now);
    db.close();

    const afterRedeem = await redeemCreditCode(payload, paidOwner, {
      code: "aj-gift-200",
    });
    expect(afterRedeem.tier).toBe("paid");
    expect(afterRedeem.balance).toBe(200);
    expect(afterRedeem.totalRecharged).toBe(200);

    // Duplicate redemption must fail
    await expect(
      redeemCreditCode(payload, paidOwner, { code: "AJ-GIFT-200" }),
    ).rejects.toThrow(/无效或已被使用/);

    // Paid user reserves 10, settles to 3 -> 7 refunded back to personal balance
    const reservation = await reserveUsageCredits(payload, paidOwner, {
      kind: "usage_chat",
      credits: 10,
      minPersonalCredits: 2,
      reference: "turn:1",
    });
    expect(reservation.source).toBe("personal");
    await settleUsageCredits(payload, paidOwner, reservation, 3, "turn:1");

    const afterChat = await getBillingStatus(payload, paidOwner);
    expect(afterChat.balance).toBe(197);
    expect(afterChat.totalSpent).toBe(3);

    // Paid user donates 50 credits to today's public pool
    const afterDonate = await donateToPublicPool(payload, paidOwner, {
      amount: 50,
      note: "给大家加点油",
    });
    expect(afterDonate.balance).toBe(147);
    expect(afterDonate.totalDonated).toBe(50);
    expect(afterDonate.publicPool.donatedCredits).toBe(50);
    expect(afterDonate.publicPool.totalCredits).toBe(100);
    expect(afterDonate.publicPool.remainingCredits).toBe(100);

    // Public pool reserve 10, settle to 2 -> net pool usage 2 and refund ledger recorded
    const freeOwner = "user-free-refund";
    const poolReservation = await reserveUsageCredits(payload, freeOwner, {
      kind: "usage_chat",
      credits: 10,
      minPersonalCredits: 2,
      reference: "turn:pool-1",
    });
    expect(poolReservation.source).toBe("public_pool");
    await settleUsageCredits(payload, freeOwner, poolReservation, 2, "turn:pool-1");

    const freeStatus = await getBillingStatus(payload, freeOwner);
    expect(freeStatus.publicPool.usedCredits).toBe(2);
    expect(freeStatus.recentLedger.some((row) => row.source === "public_pool" && row.delta === -10)).toBe(true);
    expect(freeStatus.recentLedger.some((row) => row.source === "public_pool" && row.delta === 8 && row.kind === "refund")).toBe(true);
  });
});
