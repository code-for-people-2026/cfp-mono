import { z } from "zod";

export const authProviderSchema = z.enum([
  "wechat_oa",
  "wechat_unionid",
  "wechat_miniapp",
  "phone",
]);
export type AuthProvider = z.infer<typeof authProviderSchema>;

export const boundIdentitySchema = z.object({
  provider: authProviderSchema,
  displayHint: z.string().nullable(),
  verifiedAt: z.string().nullable(),
});
export type BoundIdentity = z.infer<typeof boundIdentitySchema>;

export const accountBindingsSchema = z.object({
  loggedIn: z.boolean(),
  identities: z.array(boundIdentitySchema),
  maskedPhone: z.string().nullable(),
  wechatBound: z.boolean(),
  phoneBound: z.boolean(),
  canUnbind: z.boolean(),
});
export type AccountBindings = z.infer<typeof accountBindingsSchema>;

export const webAuthConfigSchema = z.object({
  wechatOa: z.boolean(),
  wechatOaDemo: z.boolean(),
  sms: z.boolean(),
  smsDemo: z.boolean(),
  oaName: z.string().optional(),
  icpNumber: z.string().optional(),
  filingNumber: z.string().optional(),
});
export type WebAuthConfig = z.infer<typeof webAuthConfigSchema>;

export const phoneNumberSchema = z
  .string()
  .trim()
  .regex(/^1[3-9]\d{9}$/, "请输入有效的 11 位中国大陆手机号");

export const smsSendSchema = z
  .object({
    phone: phoneNumberSchema,
    purpose: z.enum(["login", "bind"]).default("login"),
  })
  .strict();

export const smsSendResultSchema = z.object({
  sent: z.literal(true),
  cooldownSeconds: z.number().int().positive(),
  expiresInSeconds: z.number().int().positive(),
  demoCode: z.string().optional(),
});
export type SmsSendResult = z.infer<typeof smsSendResultSchema>;

export const smsVerifySchema = z
  .object({
    phone: phoneNumberSchema,
    code: z.string().trim().regex(/^\d{6}$/, "请输入 6 位数字验证码"),
    consent: z.literal(true).optional(),
    noticeVersion: z.string().max(100).optional(),
    nickname: z.string().trim().max(24).optional(),
    avatarBase64: z.string().optional(),
  })
  .strict();

export const webLoginResultSchema = z.object({
  owner: z.string().min(1),
  expiresAt: z.string(),
  history: z.enum(["kept", "restored", "new"]),
  provider: authProviderSchema,
});
export type WebLoginResult = z.infer<typeof webLoginResultSchema>;

export const wechatQrCreateResultSchema = z.object({
  ticket: z.string().min(1),
  qrUrl: z.string().min(1),
  expiresAt: z.string(),
  pollIntervalMs: z.number().int().positive(),
  demoMode: z.boolean().optional(),
});
export type WechatQrCreateResult = z.infer<typeof wechatQrCreateResultSchema>;

export const wechatQrStatusResultSchema = z.object({
  status: z.enum(["pending", "confirmed", "consumed", "expired"]),
});
export type WechatQrStatusResult = z.infer<typeof wechatQrStatusResultSchema>;
