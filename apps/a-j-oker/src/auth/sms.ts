import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import type { Payload } from "payload";
import { smsSendSchema, smsVerifySchema, type SmsSendResult, type WebLoginResult } from "@cfp/a-j-oker-contracts";
import { AppError, type Owner } from "../domain/contracts";
import { reserveDailyQuota } from "../cms/daily-quota";
import { ageNotice } from "../age/policy";
import { mintCredential } from "../server/auth";
import { rateLimitLogin } from "../server/login-limits";
import { bindIdentityToOwner, resolveOrCreateAccount } from "./accounts";
import { authHmac, maskPhone, smsConfigured, smsDemoEnabled, webCookieHeader } from "./config";

const SMS_COOLDOWN_SECONDS = 60;
const SMS_TTL_SECONDS = 300;
const SMS_MAX_ATTEMPTS = 5;

function percentEncode(value: string) {
  return encodeURIComponent(value)
    .replace(/!/g, "%21")
    .replace(/'/g, "%27")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29")
    .replace(/\*/g, "%2A");
}

async function sendAliyunSms(params: {
  phone: string;
  code: string;
  accessKeyId: string;
  accessKeySecret: string;
  signName: string;
  templateCode: string;
}) {
  const query: Record<string, string> = {
    AccessKeyId: params.accessKeyId,
    Action: "SendSms",
    Format: "JSON",
    PhoneNumbers: params.phone,
    RegionId: process.env.HELLO_SMS_REGION || "cn-hangzhou",
    SignName: params.signName,
    SignatureMethod: "HMAC-SHA1",
    SignatureNonce: randomUUID(),
    SignatureVersion: "1.0",
    TemplateCode: params.templateCode,
    TemplateParam: JSON.stringify({ code: params.code }),
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    Version: "2017-05-25",
  };
  const canonical = Object.keys(query)
    .sort()
    .map((key) => `${percentEncode(key)}=${percentEncode(query[key])}`)
    .join("&");
  const stringToSign = `POST&${percentEncode("/")}&${percentEncode(canonical)}`;
  const signature = createHmac("sha1", `${params.accessKeySecret}&`)
    .update(stringToSign)
    .digest("base64");
  const body = new URLSearchParams({ ...query, Signature: signature }).toString();

  const endpoint = process.env.HELLO_SMS_ENDPOINT || "https://dysmsapi.aliyuncs.com/";
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(10_000),
    redirect: "error",
    cache: "no-store",
  });
  if (!response.ok) {
    throw new AppError(502, "短信发送服务暂时不可用，请稍后重试");
  }
  const data = (await response.json()) as { Code?: string; Message?: string };
  if (data.Code !== "OK") {
    throw new AppError(502, "短信验证码未能发出，请稍后重试");
  }
}

type SmsSender = (phone: string, code: string) => Promise<void>;

const defaultSmsSender: SmsSender = async (phone, code) => {
  await sendAliyunSms({
    phone,
    code,
    accessKeyId: process.env.HELLO_SMS_ACCESS_KEY_ID!.trim(),
    accessKeySecret: process.env.HELLO_SMS_ACCESS_KEY_SECRET!.trim(),
    signName: process.env.HELLO_SMS_SIGN_NAME!.trim(),
    templateCode: process.env.HELLO_SMS_TEMPLATE_CODE!.trim(),
  });
};

export async function sendSmsVerification(
  payload: Payload,
  request: Request,
  body: unknown,
  currentOwner?: Owner,
  sender: SmsSender = defaultSmsSender,
): Promise<SmsSendResult> {
  rateLimitLogin(request, "sms-send");
  const input = smsSendSchema.parse(body);
  if (input.purpose === "bind" && (!currentOwner || currentOwner.auth !== "web")) {
    throw new AppError(403, "请先登录后再绑定手机号");
  }
  const realMode = smsConfigured();
  const demoMode = !realMode && smsDemoEnabled();
  if (!realMode && !demoMode) {
    throw new AppError(503, "短信验证码服务尚未配置，请联系运营方");
  }

  const phoneHash = authHmac(payload.secret, "sms-phone", input.phone);
  const challengeKey = `sms:${input.purpose}:${phoneHash}`;
  const existing = (
    await payload.find({
      collection: "auth-challenges",
      overrideAccess: true,
      limit: 1,
      where: { challengeKey: { equals: challengeKey } },
    })
  ).docs[0];

  if (existing && existing.status === "pending") {
    const sentAt = Date.parse(existing.updatedAt || existing.createdAt);
    if (Number.isFinite(sentAt) && Date.now() - sentAt < SMS_COOLDOWN_SECONDS * 1000) {
      throw new AppError(429, "验证码发送过于频繁，请 60 秒后再试");
    }
  }

  await reserveDailyQuota(payload, {
    namespace: "sms",
    counters: [
      { key: `phone:${phoneHash}`, limit: 10 },
      { key: "global", limit: 2000 },
    ],
    exhaustedMessage: "今日短信验证码发送次数已达上限，请明日再试",
    unavailableMessage: "暂时无法校验短信发送额度，请稍后重试",
  });

  const code = String(randomInt(100_000, 1_000_000));
  const secretHash = authHmac(payload.secret, `sms-code:${challengeKey}`, code);
  const expiresAt = new Date(Date.now() + SMS_TTL_SECONDS * 1000).toISOString();

  if (existing) {
    await payload.update({
      collection: "auth-challenges",
      id: existing.id,
      overrideAccess: true,
      data: {
        secretHash,
        owner: currentOwner?.id || null,
        status: "pending",
        attempts: 0,
        expiresAt,
        payload: { maskedPhone: maskPhone(input.phone) },
      },
    });
  } else {
    await payload.create({
      collection: "auth-challenges",
      overrideAccess: true,
      data: {
        kind: input.purpose === "bind" ? "sms_bind" : "sms_login",
        challengeKey,
        secretHash,
        owner: currentOwner?.id || null,
        status: "pending",
        attempts: 0,
        expiresAt,
        payload: { maskedPhone: maskPhone(input.phone) },
      },
    });
  }

  if (realMode) {
    await sender(input.phone, code);
  }

  return {
    sent: true,
    cooldownSeconds: SMS_COOLDOWN_SECONDS,
    expiresInSeconds: SMS_TTL_SECONDS,
    ...(demoMode ? { demoCode: code } : {}),
  };
}

async function consumeSmsChallenge(
  payload: Payload,
  purpose: "login" | "bind",
  phone: string,
  code: string,
  expectedOwner?: string,
) {
  const phoneHash = authHmac(payload.secret, "sms-phone", phone);
  const challengeKey = `sms:${purpose}:${phoneHash}`;
  const row = (
    await payload.find({
      collection: "auth-challenges",
      overrideAccess: true,
      limit: 1,
      where: { challengeKey: { equals: challengeKey } },
    })
  ).docs[0];

  if (
    !row ||
    row.status !== "pending" ||
    !row.secretHash ||
    Date.parse(row.expiresAt) <= Date.now()
  ) {
    throw new AppError(401, "验证码无效或已过期，请重新获取");
  }
  if (purpose === "bind" && (!expectedOwner || row.owner !== expectedOwner)) {
    throw new AppError(403, "绑定身份不匹配或登录已变化，请重新获取验证码");
  }
  const attempts = Number(row.attempts || 0);
  if (attempts >= SMS_MAX_ATTEMPTS) {
    await payload.update({
      collection: "auth-challenges",
      id: row.id,
      overrideAccess: true,
      data: { status: "expired" },
    });
    throw new AppError(429, "验证码错误次数过多，请重新获取");
  }

  const expected = Buffer.from(row.secretHash, "hex");
  const actual = Buffer.from(
    authHmac(payload.secret, `sms-code:${challengeKey}`, code),
    "hex",
  );
  const matched = expected.length === actual.length && timingSafeEqual(expected, actual);
  if (!matched) {
    await payload.update({
      collection: "auth-challenges",
      id: row.id,
      overrideAccess: true,
      data: {
        attempts: attempts + 1,
        ...(attempts + 1 >= SMS_MAX_ATTEMPTS ? { status: "expired" } : {}),
      },
    });
    throw new AppError(401, "验证码不正确，请重新输入");
  }

  await payload.update({
    collection: "auth-challenges",
    id: row.id,
    overrideAccess: true,
    data: { status: "consumed", attempts: attempts + 1 },
  });
}

export async function loginWithSms(
  payload: Payload,
  request: Request,
  body: unknown,
): Promise<{ result: WebLoginResult; cookie: string }> {
  rateLimitLogin(request, "sms-login");
  const input = smsVerifySchema.parse(body);
  if (!input.consent) {
    throw new AppError(400, "请先阅读并同意登录与使用说明");
  }
  if (input.noticeVersion && input.noticeVersion !== ageNotice().version) {
    throw new AppError(409, "登录与年龄说明已更新，请刷新页面重新阅读后登录");
  }

  await consumeSmsChallenge(payload, "login", input.phone, input.code);

  const account = await resolveOrCreateAccount(payload, {
    provider: "phone",
    subjectKey: input.phone,
    displayHint: maskPhone(input.phone),
    noticeVersion: input.noticeVersion || ageNotice().version,
    profileInput:
      input.nickname || input.avatarBase64
        ? { nickname: input.nickname, avatarBase64: input.avatarBase64 }
        : undefined,
  });

  const credential = await mintCredential(
    payload,
    "web",
    account.owner,
    account.subjectKeyHash,
  );
  return {
    result: {
      owner: credential.owner,
      expiresAt: credential.expiresAt,
      history: account.history,
      provider: "phone",
    },
    cookie: webCookieHeader(credential.token),
  };
}

export async function bindPhoneWithSms(
  payload: Payload,
  request: Request,
  owner: Owner,
  body: unknown,
) {
  if (owner.auth !== "web") {
    throw new AppError(403, "请先完成网页登录后再绑定手机号");
  }
  rateLimitLogin(request, "sms-bind");
  const input = smsVerifySchema.parse(body);
  await consumeSmsChallenge(payload, "bind", input.phone, input.code, owner.id);
  return bindIdentityToOwner(payload, owner.id, {
    provider: "phone",
    subjectKey: input.phone,
    displayHint: maskPhone(input.phone),
  });
}
