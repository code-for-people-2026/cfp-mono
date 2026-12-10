import { AppError } from "../domain/contracts";
import { paymentProvidersConfiguration } from "./config";

export type PaymentOrderInput = {
  orderNo: string;
  amountFen: number;
  credits: number;
  packageName: string;
  provider: "manual" | "wechat_pay" | "alipay";
};

export type PaymentInstruction = {
  paymentUrl?: string | null;
  qrCode?: string | null;
  instructions: string;
};

export function createPaymentInstruction(
  input: PaymentOrderInput,
): PaymentInstruction {
  const providers = paymentProvidersConfiguration();

  if (input.provider === "wechat_pay") {
    if (!providers.wechatPay) {
      throw new AppError(
        503,
        "微信支付商户号尚未完成配置，当前请先使用「兑换码核销」或「人工确认订单」完成充值",
      );
    }
    return {
      instructions: `订单 ${input.orderNo} 已创建（¥${(input.amountFen / 100).toFixed(2)} / ${input.credits} 点），请使用微信完成支付。`,
    };
  }

  if (input.provider === "alipay") {
    if (!providers.alipay) {
      throw new AppError(
        503,
        "支付宝商户尚未完成配置，当前请先使用「兑换码核销」或「人工确认订单」完成充值",
      );
    }
    return {
      instructions: `订单 ${input.orderNo} 已创建（¥${(input.amountFen / 100).toFixed(2)} / ${input.credits} 点），请使用支付宝完成支付。`,
    };
  }

  return {
    instructions: `订单号 ${input.orderNo}（${input.packageName} · ¥${(input.amountFen / 100).toFixed(2)} / ${input.credits} 额度点）已登记。商户支付通道审核通过前，请联系运营人员核对订单号入账，或直接使用管理员发放的兑换码即时入账。`,
  };
}
