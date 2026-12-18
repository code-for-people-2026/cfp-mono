import type { RechargePackage } from "@cfp/a-j-oker-contracts";
import { AppError } from "../domain/contracts";

export const CREDIT_PRICING = {
  chatMin: 2,
  chatReserve: 10,
  compact: 5,
  image: 20,
} as const;

export const FREE_LIMITS = {
  maxConcurrentChats: 1,
  dailyCompactions: 5,
} as const;

export const RECHARGE_PACKAGES: RechargePackage[] = [
  {
    id: "starter",
    name: "轻享包",
    amountFen: 1000,
    credits: 1000,
    description: "10 元 = 1,000 点，解锁个人额度与多对话并发",
  },
  {
    id: "standard",
    name: "常聊包",
    amountFen: 3000,
    credits: 3300,
    description: "30 元 = 3,300 点（加赠 10%），余量可捐给公共额度池",
  },
  {
    id: "supporter",
    name: "互助支持包",
    amountFen: 10000,
    credits: 12000,
    description: "100 元 = 12,000 点（加赠 20%），适合长期使用与公益捐赠",
  },
];

export function chinaDay(now = new Date()): string {
  return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function chinaDayBoundsUtc(day: string): { start: string; end: string } {
  const startMs = Date.parse(`${day}T00:00:00.000+08:00`);
  const endMs = startMs + 24 * 60 * 60 * 1000;
  return {
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
  };
}

export function publicDailyBaseCredits(): number {
  const raw = process.env.HELLO_PUBLIC_DAILY_CREDITS ?? "10000";
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value)) {
    throw new AppError(503, "全站每日公共额度配置无效，请联系管理员");
  }
  return value;
}

export function estimateChatCredits(inputTokens: number, outputTokens: number): number {
  const weighted = Math.max(0, inputTokens) + Math.max(0, outputTokens) * 2;
  return Math.max(CREDIT_PRICING.chatMin, Math.ceil(weighted / 500));
}

export function paymentProvidersConfiguration() {
  return {
    wechatPay: Boolean(
      process.env.HELLO_WECHAT_PAY_MCH_ID?.trim() &&
        process.env.HELLO_WECHAT_PAY_API_V3_KEY?.trim(),
    ),
    alipay: Boolean(
      process.env.HELLO_ALIPAY_APP_ID?.trim() &&
        process.env.HELLO_ALIPAY_PRIVATE_KEY?.trim(),
    ),
    redemption: true,
    manual: true,
  };
}
