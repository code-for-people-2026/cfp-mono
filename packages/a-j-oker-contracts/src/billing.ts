import { z } from "zod";

export const publicPoolSchema = z.object({
  day: z.string(),
  baseCredits: z.number().int().nonnegative(),
  donatedCredits: z.number().int().nonnegative(),
  totalCredits: z.number().int().nonnegative(),
  usedCredits: z.number().int().nonnegative(),
  remainingCredits: z.number().int().nonnegative(),
  pricing: z.object({
    chatMin: z.number().int().positive(),
    chatReserve: z.number().int().positive(),
    compact: z.number().int().positive(),
    image: z.number().int().positive(),
  }),
  freeLimits: z.object({
    maxConcurrentChats: z.number().int().positive(),
    dailyCompactions: z.number().int().positive(),
  }),
});
export type PublicPoolStatus = z.infer<typeof publicPoolSchema>;

export const rechargePackageSchema = z.object({
  id: z.string(),
  name: z.string(),
  amountFen: z.number().int().positive(),
  credits: z.number().int().positive(),
  description: z.string(),
});
export type RechargePackage = z.infer<typeof rechargePackageSchema>;

export const creditLedgerKindSchema = z.enum([
  "recharge",
  "redemption",
  "usage_chat",
  "usage_compact",
  "usage_image",
  "donation_out",
  "refund",
]);
export type CreditLedgerKind = z.infer<typeof creditLedgerKindSchema>;

export const creditLedgerItemSchema = z.object({
  id: z.number().int().positive(),
  kind: creditLedgerKindSchema,
  source: z.enum(["personal", "public_pool"]),
  delta: z.number().int(),
  balanceAfter: z.number().int().nonnegative(),
  reference: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
  createdAt: z.string(),
});
export type CreditLedgerItem = z.infer<typeof creditLedgerItemSchema>;

export const paymentProviderSchema = z.enum([
  "manual",
  "redemption",
  "wechat_pay",
  "alipay",
]);
export type PaymentProvider = z.infer<typeof paymentProviderSchema>;

export const rechargeOrderSchema = z.object({
  orderNo: z.string(),
  packageId: z.string(),
  amountFen: z.number().int().positive(),
  credits: z.number().int().positive(),
  provider: paymentProviderSchema,
  status: z.enum(["pending", "paid", "cancelled", "expired"]),
  paymentUrl: z.string().nullable().optional(),
  qrCode: z.string().nullable().optional(),
  instructions: z.string().nullable().optional(),
  createdAt: z.string(),
  paidAt: z.string().nullable().optional(),
  expiresAt: z.string().nullable().optional(),
});
export type RechargeOrder = z.infer<typeof rechargeOrderSchema>;

export const billingStatusSchema = z.object({
  tier: z.enum(["free", "paid"]),
  balance: z.number().int().nonnegative(),
  totalRecharged: z.number().int().nonnegative(),
  totalDonated: z.number().int().nonnegative(),
  totalSpent: z.number().int().nonnegative(),
  freeCompactionsUsedToday: z.number().int().nonnegative(),
  freeCompactionsLimitToday: z.number().int().positive(),
  publicPool: publicPoolSchema,
  packages: z.array(rechargePackageSchema),
  paymentProviders: z.object({
    wechatPay: z.boolean(),
    alipay: z.boolean(),
    redemption: z.boolean(),
    manual: z.boolean(),
  }),
  recentLedger: z.array(creditLedgerItemSchema),
  recentOrders: z.array(rechargeOrderSchema),
});
export type BillingStatus = z.infer<typeof billingStatusSchema>;

export const donateCreditsSchema = z
  .object({
    amount: z.number().int().positive().max(1_000_000),
    note: z.string().trim().max(100).optional(),
  })
  .strict();

export const createOrderSchema = z
  .object({
    packageId: z.string().trim().min(1).max(64),
    provider: z.enum(["manual", "wechat_pay", "alipay"]).default("manual"),
  })
  .strict();

export const redeemCodeSchema = z
  .object({
    code: z.string().trim().min(4).max(64),
  })
  .strict();
