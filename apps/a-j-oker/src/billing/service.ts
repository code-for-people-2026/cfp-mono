import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import Database from "libsql";
import type { Payload } from "payload";
import {
  createOrderSchema,
  donateCreditsSchema,
  redeemCodeSchema,
  type BillingStatus,
  type CreditLedgerKind,
  type PublicPoolStatus,
  type RechargeOrder,
} from "@cfp/a-j-oker-contracts";
import { AppError } from "../domain/contracts";
import { quotaDatabasePath } from "../cms/daily-quota";
import {
  chinaDay,
  chinaDayBoundsUtc,
  CREDIT_PRICING,
  FREE_LIMITS,
  paymentProvidersConfiguration,
  publicDailyBaseCredits,
  RECHARGE_PACKAGES,
} from "./config";
import { createPaymentInstruction } from "./payment-gateway";

export type CreditReservation = {
  source: "personal" | "public_pool";
  reserved: number;
  day: string;
};

async function withBillingTransaction<T>(
  payload: Payload,
  work: (db: Database.Database) => T,
): Promise<T> {
  const filename = quotaDatabasePath(payload);
  const deadline = Date.now() + 5_000;
  for (let attempt = 0; ; attempt++) {
    let database: Database.Database | undefined;
    try {
      database = new Database(filename);
      const db = database;
      return db.transaction(() => work(db)).immediate();
    } catch (error) {
      if (database?.inTransaction) {
        throw new AppError(503, "额度账本服务繁忙，请稍后重试");
      }
      if (error instanceof AppError) throw error;
      let busy = false;
      for (let cause = error; cause instanceof Error; cause = cause.cause) {
        if ("code" in cause && cause.code === "SQLITE_BUSY") busy = true;
      }
      const remaining = deadline - Date.now();
      if (!busy || remaining <= 0) {
        throw new AppError(503, "暂时无法读取或更新额度账本，请稍后重试");
      }
      await setTimeout(Math.min(25 * 2 ** attempt, 250, remaining));
    } finally {
      database?.close();
    }
  }
}

function ensurePoolRow(db: Database.Database, day: string, baseCredits: number) {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO public_credit_pools (day, base_credits, donated_credits, used_credits, created_at, updated_at)
    VALUES (?, ?, 0, 0, ?, ?)
    ON CONFLICT(day) DO NOTHING
  `).run(day, baseCredits, now, now);
  return db
    .prepare(
      `SELECT day, base_credits, donated_credits, used_credits FROM public_credit_pools WHERE day = ?`,
    )
    .get(day) as {
    day: string;
    base_credits: number;
    donated_credits: number;
    used_credits: number;
  };
}

function ensureCreditAccount(db: Database.Database, owner: string) {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO credit_accounts (owner, balance, total_recharged, total_donated, total_spent, created_at, updated_at)
    VALUES (?, 0, 0, 0, 0, ?, ?)
    ON CONFLICT(owner) DO NOTHING
  `).run(owner, now, now);
  return db
    .prepare(
      `SELECT owner, balance, total_recharged, total_donated, total_spent FROM credit_accounts WHERE owner = ?`,
    )
    .get(owner) as {
    owner: string;
    balance: number;
    total_recharged: number;
    total_donated: number;
    total_spent: number;
  };
}

function insertLedger(
  db: Database.Database,
  entry: {
    owner: string;
    kind: CreditLedgerKind;
    source: "personal" | "public_pool";
    delta: number;
    balanceAfter: number;
    reference?: string;
    note?: string;
  },
) {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO credit_ledger (owner, kind, source, delta, balance_after, reference, note, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    entry.owner,
    entry.kind,
    entry.source,
    entry.delta,
    entry.balanceAfter,
    entry.reference ?? null,
    entry.note ?? null,
    now,
    now,
  );
}

function toPublicPoolStatus(row: {
  day: string;
  base_credits: number;
  donated_credits: number;
  used_credits: number;
}): PublicPoolStatus {
  const baseCredits = Number(row.base_credits || 0);
  const donatedCredits = Number(row.donated_credits || 0);
  const totalCredits = baseCredits + donatedCredits;
  const usedCredits = Number(row.used_credits || 0);
  return {
    day: row.day,
    baseCredits,
    donatedCredits,
    totalCredits,
    usedCredits,
    remainingCredits: Math.max(0, totalCredits - usedCredits),
    pricing: { ...CREDIT_PRICING },
    freeLimits: { ...FREE_LIMITS },
  };
}

export async function getPublicPoolStatus(payload: Payload): Promise<PublicPoolStatus> {
  const day = chinaDay();
  const baseCredits = publicDailyBaseCredits();
  return withBillingTransaction(payload, (db) => {
    const row = ensurePoolRow(db, day, baseCredits);
    return toPublicPoolStatus(row);
  });
}

export async function getAccountTier(
  payload: Payload,
  owner: string,
): Promise<{ tier: "free" | "paid"; balance: number }> {
  return withBillingTransaction(payload, (db) => {
    const account = ensureCreditAccount(db, owner);
    const balance = Number(account.balance || 0);
    return { tier: balance > 0 ? "paid" : "free", balance };
  });
}

export async function getFreeCompactionsUsedToday(
  payload: Payload,
  owner: string,
): Promise<number> {
  const day = chinaDay();
  const { start, end } = chinaDayBoundsUtc(day);
  return withBillingTransaction(payload, (db) => {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS total FROM credit_ledger
         WHERE owner = ? AND kind = 'usage_compact' AND source = 'public_pool'
           AND created_at >= ? AND created_at < ?`,
      )
      .get(owner, start, end) as { total: number };
    return Number(row?.total || 0);
  });
}

export async function getBillingStatus(
  payload: Payload,
  owner: string,
): Promise<BillingStatus> {
  const day = chinaDay();
  const { start, end } = chinaDayBoundsUtc(day);
  const baseCredits = publicDailyBaseCredits();

  return withBillingTransaction(payload, (db) => {
    const pool = ensurePoolRow(db, day, baseCredits);
    const account = ensureCreditAccount(db, owner);
    const compactRow = db
      .prepare(
        `SELECT COUNT(*) AS total FROM credit_ledger
         WHERE owner = ? AND kind = 'usage_compact' AND source = 'public_pool'
           AND created_at >= ? AND created_at < ?`,
      )
      .get(owner, start, end) as { total: number };

    const ledgerRows = db
      .prepare(
        `SELECT id, kind, source, delta, balance_after, reference, note, created_at
         FROM credit_ledger WHERE owner = ? ORDER BY id DESC LIMIT 20`,
      )
      .all(owner) as Array<{
      id: number;
      kind: CreditLedgerKind;
      source: "personal" | "public_pool";
      delta: number;
      balance_after: number;
      reference: string | null;
      note: string | null;
      created_at: string;
    }>;

    const orderRows = db
      .prepare(
        `SELECT order_no, package_id, amount_fen, credits, provider, status, paid_at, expires_at, created_at
         FROM recharge_orders WHERE owner = ? ORDER BY id DESC LIMIT 10`,
      )
      .all(owner) as Array<{
      order_no: string;
      package_id: string;
      amount_fen: number;
      credits: number;
      provider: "manual" | "redemption" | "wechat_pay" | "alipay";
      status: "pending" | "paid" | "cancelled" | "expired";
      paid_at: string | null;
      expires_at: string | null;
      created_at: string;
    }>;

    const balance = Number(account.balance || 0);
    return {
      tier: balance > 0 ? "paid" : "free",
      balance,
      totalRecharged: Number(account.total_recharged || 0),
      totalDonated: Number(account.total_donated || 0),
      totalSpent: Number(account.total_spent || 0),
      freeCompactionsUsedToday: Number(compactRow?.total || 0),
      freeCompactionsLimitToday: FREE_LIMITS.dailyCompactions,
      publicPool: toPublicPoolStatus(pool),
      packages: RECHARGE_PACKAGES,
      paymentProviders: paymentProvidersConfiguration(),
      recentLedger: ledgerRows.map((row) => ({
        id: Number(row.id),
        kind: row.kind,
        source: row.source,
        delta: Number(row.delta),
        balanceAfter: Number(row.balance_after),
        reference: row.reference,
        note: row.note,
        createdAt: row.created_at,
      })),
      recentOrders: orderRows.map((row) => ({
        orderNo: row.order_no,
        packageId: row.package_id,
        amountFen: Number(row.amount_fen),
        credits: Number(row.credits),
        provider: row.provider,
        status: row.status,
        paidAt: row.paid_at,
        expiresAt: row.expires_at,
        createdAt: row.created_at,
      })),
    };
  });
}

export async function reserveUsageCredits(
  payload: Payload,
  owner: string,
  params: {
    kind: "usage_chat" | "usage_compact" | "usage_image";
    credits: number;
    minPersonalCredits?: number;
    reference: string;
    note?: string;
  },
): Promise<CreditReservation> {
  const day = chinaDay();
  const { start, end } = chinaDayBoundsUtc(day);
  const baseCredits = publicDailyBaseCredits();
  const minPersonal = params.minPersonalCredits ?? params.credits;

  return withBillingTransaction(payload, (db) => {
    const account = ensureCreditAccount(db, owner);
    const balance = Number(account.balance || 0);
    const now = new Date().toISOString();

    if (balance >= minPersonal) {
      const reserved = Math.min(balance, params.credits);
      const nextBalance = balance - reserved;
      db.prepare(`
        UPDATE credit_accounts
        SET balance = ?, total_spent = total_spent + ?, updated_at = ?
        WHERE owner = ?
      `).run(nextBalance, reserved, now, owner);
      insertLedger(db, {
        owner,
        kind: params.kind,
        source: "personal",
        delta: -reserved,
        balanceAfter: nextBalance,
        reference: params.reference,
        note: params.note || "个人额度预扣",
      });
      return { source: "personal", reserved, day };
    }

    if (params.kind === "usage_compact") {
      const used = db
        .prepare(
          `SELECT COUNT(*) AS total FROM credit_ledger
           WHERE owner = ? AND kind = 'usage_compact' AND source = 'public_pool'
             AND created_at >= ? AND created_at < ?`,
        )
        .get(owner, start, end) as { total: number };
      if (Number(used?.total || 0) >= FREE_LIMITS.dailyCompactions) {
        throw new AppError(
          429,
          `免费用户每日最多压缩上下文 ${FREE_LIMITS.dailyCompactions} 次，今日次数已用完；充值个人额度后可按量继续使用`,
        );
      }
    }

    const pool = ensurePoolRow(db, day, baseCredits);
    const totalPool = Number(pool.base_credits) + Number(pool.donated_credits);
    const usedPool = Number(pool.used_credits);
    if (usedPool + params.credits > totalPool) {
      throw new AppError(
        429,
        "今日全站公共额度已用完，明日 0 点恢复；充值个人额度后可立即继续使用",
      );
    }

    db.prepare(`
      UPDATE public_credit_pools
      SET used_credits = used_credits + ?, updated_at = ?
      WHERE day = ?
    `).run(params.credits, now, day);

    insertLedger(db, {
      owner,
      kind: params.kind,
      source: "public_pool",
      delta: -params.credits,
      balanceAfter: balance,
      reference: params.reference,
      note: params.note || "全站公共额度池扣除",
    });

    return { source: "public_pool", reserved: params.credits, day };
  });
}

export async function settleUsageCredits(
  payload: Payload,
  owner: string,
  reservation: CreditReservation,
  actualCredits: number,
  reference: string,
  note?: string,
) {
  const actual = Math.max(0, Math.round(actualCredits));
  const diff = reservation.reserved - actual;
  if (diff === 0) return;

  await withBillingTransaction(payload, (db) => {
    const now = new Date().toISOString();
    const account = ensureCreditAccount(db, owner);
    const balance = Number(account.balance || 0);

    if (reservation.source === "personal") {
      if (diff > 0) {
        const nextBalance = balance + diff;
        db.prepare(`
          UPDATE credit_accounts
          SET balance = ?, total_spent = MAX(0, total_spent - ?), updated_at = ?
          WHERE owner = ?
        `).run(nextBalance, diff, now, owner);
        insertLedger(db, {
          owner,
          kind: "refund",
          source: "personal",
          delta: diff,
          balanceAfter: nextBalance,
          reference,
          note: note || "按实际用量退回多余预扣",
        });
      } else {
        const extra = Math.min(balance, -diff);
        if (extra > 0) {
          const nextBalance = balance - extra;
          db.prepare(`
            UPDATE credit_accounts
            SET balance = ?, total_spent = total_spent + ?, updated_at = ?
            WHERE owner = ?
          `).run(nextBalance, extra, now, owner);
          insertLedger(db, {
            owner,
            kind: "usage_chat",
            source: "personal",
            delta: -extra,
            balanceAfter: nextBalance,
            reference,
            note: note || "按实际用量补扣",
          });
        }
      }
      return;
    }

    const currentBalance = Number(ensureCreditAccount(db, owner).balance);
    if (diff > 0) {
      db.prepare(`
        UPDATE public_credit_pools
        SET used_credits = MAX(0, used_credits - ?), updated_at = ?
        WHERE day = ?
      `).run(diff, now, reservation.day);
      insertLedger(db, {
        owner,
        kind: "refund",
        source: "public_pool",
        delta: diff,
        balanceAfter: currentBalance,
        reference,
        note: note || "按实际用量退回公共池预扣",
      });
    } else {
      const extra = -diff;
      db.prepare(`
        UPDATE public_credit_pools
        SET used_credits = MIN(base_credits + donated_credits, used_credits + ?), updated_at = ?
        WHERE day = ?
      `).run(extra, now, reservation.day);
      insertLedger(db, {
        owner,
        kind: "usage_chat",
        source: "public_pool",
        delta: -extra,
        balanceAfter: currentBalance,
        reference,
        note: note || "按实际用量补扣公共池",
      });
    }
  });
}

export async function donateToPublicPool(
  payload: Payload,
  owner: string,
  body: unknown,
): Promise<BillingStatus> {
  const input = donateCreditsSchema.parse(body);
  const day = chinaDay();
  const baseCredits = publicDailyBaseCredits();

  await withBillingTransaction(payload, (db) => {
    const account = ensureCreditAccount(db, owner);
    const balance = Number(account.balance || 0);
    if (balance < input.amount) {
      throw new AppError(409, "个人付费额度不足，无法完成捐赠");
    }
    const nextBalance = balance - input.amount;
    const now = new Date().toISOString();
    ensurePoolRow(db, day, baseCredits);

    db.prepare(`
      UPDATE credit_accounts
      SET balance = ?, total_donated = total_donated + ?, updated_at = ?
      WHERE owner = ?
    `).run(nextBalance, input.amount, now, owner);

    db.prepare(`
      UPDATE public_credit_pools
      SET donated_credits = donated_credits + ?, updated_at = ?
      WHERE day = ?
    `).run(input.amount, now, day);

    insertLedger(db, {
      owner,
      kind: "donation_out",
      source: "personal",
      delta: -input.amount,
      balanceAfter: nextBalance,
      reference: `donate:${randomUUID()}`,
      note: input.note || `捐赠 ${input.amount} 点至 ${day} 全站公共额度池`,
    });
  });

  return getBillingStatus(payload, owner);
}

export async function createRechargeOrder(
  payload: Payload,
  owner: string,
  body: unknown,
): Promise<RechargeOrder> {
  const input = createOrderSchema.parse(body);
  const pkg = RECHARGE_PACKAGES.find((item) => item.id === input.packageId);
  if (!pkg) throw new AppError(400, "充值套餐不存在");

  const orderNo = `AJ${chinaDay().replaceAll("-", "")}${randomBytes(5).toString("hex").toUpperCase()}`;
  const instruction = createPaymentInstruction({
    orderNo,
    amountFen: pkg.amountFen,
    credits: pkg.credits,
    packageName: pkg.name,
    provider: input.provider,
  });

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 30 * 60_000).toISOString();
  const row = await payload.create({
    collection: "recharge-orders",
    overrideAccess: true,
    data: {
      orderNo,
      owner,
      packageId: pkg.id,
      amountFen: pkg.amountFen,
      credits: pkg.credits,
      provider: input.provider,
      status: "pending",
      expiresAt,
    },
  });

  return {
    orderNo: row.orderNo,
    packageId: row.packageId,
    amountFen: Number(row.amountFen),
    credits: Number(row.credits),
    provider: row.provider,
    status: row.status,
    paymentUrl: instruction.paymentUrl ?? null,
    qrCode: instruction.qrCode ?? null,
    instructions: instruction.instructions,
    createdAt: row.createdAt,
    paidAt: row.paidAt ?? null,
    expiresAt: row.expiresAt ?? null,
  };
}

export async function confirmRechargeOrder(
  payload: Payload,
  orderNo: string,
  providerTradeNo?: string,
) {
  return withBillingTransaction(payload, (db) => {
    const order = db
      .prepare(
        `SELECT id, order_no, owner, credits, status FROM recharge_orders WHERE order_no = ?`,
      )
      .get(orderNo) as
      | {
          id: number;
          order_no: string;
          owner: string;
          credits: number;
          status: string;
        }
      | undefined;
    if (!order) throw new AppError(404, "充值订单不存在");
    if (order.status === "paid") return { orderNo: order.order_no, alreadyPaid: true };
    if (order.status !== "pending") throw new AppError(409, "该订单已关闭，无法确认入账");

    const now = new Date().toISOString();
    const updated = db
      .prepare(
        `UPDATE recharge_orders SET status = 'paid', provider_trade_no = ?, paid_at = ?, updated_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .run(providerTradeNo ?? null, now, now, order.id);
    if (updated.changes !== 1) throw new AppError(409, "订单状态已变化，请刷新确认");

    const account = ensureCreditAccount(db, order.owner);
    const credits = Number(order.credits);
    const nextBalance = Number(account.balance) + credits;
    db.prepare(`
      UPDATE credit_accounts
      SET balance = ?, total_recharged = total_recharged + ?, updated_at = ?
      WHERE owner = ?
    `).run(nextBalance, credits, now, order.owner);

    insertLedger(db, {
      owner: order.owner,
      kind: "recharge",
      source: "personal",
      delta: credits,
      balanceAfter: nextBalance,
      reference: `order:${order.order_no}`,
      note: `充值订单 ${order.order_no} 到账`,
    });

    return { orderNo: order.order_no, credits, balance: nextBalance };
  });
}

export async function redeemCreditCode(
  payload: Payload,
  owner: string,
  body: unknown,
): Promise<BillingStatus> {
  const input = redeemCodeSchema.parse(body);
  const code = input.code.trim().toUpperCase();

  await withBillingTransaction(payload, (db) => {
    const now = new Date().toISOString();
    const row = db
      .prepare(
        `SELECT id, code, credits, status, expires_at FROM redemption_codes WHERE UPPER(code) = ?`,
      )
      .get(code) as
      | {
          id: number;
          code: string;
          credits: number;
          status: string;
          expires_at: string | null;
        }
      | undefined;
    if (!row || row.status !== "active") {
      throw new AppError(404, "兑换码无效或已被使用");
    }
    if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) {
      throw new AppError(410, "该兑换码已过期");
    }

    const claimed = db
      .prepare(
        `UPDATE redemption_codes
         SET status = 'redeemed', redeemed_by = ?, redeemed_at = ?, updated_at = ?
         WHERE id = ? AND status = 'active'`,
      )
      .run(owner, now, now, row.id);
    if (claimed.changes !== 1) {
      throw new AppError(409, "兑换码已被使用，请勿重复提交");
    }

    const credits = Number(row.credits);
    const orderNo = `RD${chinaDay().replaceAll("-", "")}${randomBytes(5).toString("hex").toUpperCase()}`;
    db.prepare(`
      INSERT INTO recharge_orders (order_no, owner, package_id, amount_fen, credits, provider, status, paid_at, created_at, updated_at)
      VALUES (?, ?, 'redemption', 1, ?, 'redemption', 'paid', ?, ?, ?)
    `).run(orderNo, owner, credits, now, now, now);

    const account = ensureCreditAccount(db, owner);
    const nextBalance = Number(account.balance) + credits;
    db.prepare(`
      UPDATE credit_accounts
      SET balance = ?, total_recharged = total_recharged + ?, updated_at = ?
      WHERE owner = ?
    `).run(nextBalance, credits, now, owner);

    insertLedger(db, {
      owner,
      kind: "redemption",
      source: "personal",
      delta: credits,
      balanceAfter: nextBalance,
      reference: `redeem:${row.code}`,
      note: `兑换码 ${row.code} 核销入账`,
    });
  });

  return getBillingStatus(payload, owner);
}
