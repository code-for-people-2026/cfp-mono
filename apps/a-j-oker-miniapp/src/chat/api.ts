import {
  AJ_CATALOG_ID,
  AJ_PRESENTATION_CATALOG_HEADER,
  ajClientEvent,
  platformInputAllowed,
  PLATFORM_ONLY_NOTICE,
} from "@cfp/a-j-oker-contracts";
import { interactionStatusSchema } from "@cfp/a-j-oker-contracts";
import { safetyStatusSchema, safetyReceiptSchema } from "@cfp/a-j-oker-contracts";
import {
  userProfileSchema,
  ageStatusSchema,
  ageChallengeResultSchema,
  wechatLoginResultSchema,
  accountBindingsSchema,
  smsSendResultSchema,
  webLoginResultSchema,
  wechatQrCreateResultSchema,
  wechatQrStatusResultSchema,
  publicPoolSchema,
  billingStatusSchema,
  rechargeOrderSchema,
} from "@cfp/a-j-oker-contracts";
import type { AgeDeclaration } from "@cfp/a-j-oker-contracts";
import { labeledAiText } from "./ai-copy";
import { privacyPolicySchema, privacyStatusSchema, recoveryCodeSchema, recoveredIdentitySchema, logoutSchema, deletionSchema, type PrivacyStatus } from "@cfp/a-j-oker-contracts";
import Taro from "@tarojs/taro";
import {
  createRunReader,
  textResponseSchema,
  type RunProgress,
} from "@cfp/base-chat-protocol";
import type { Attachment, Input, Mode } from "./model";
import {
  settingsSchema,
  sessionsSchema,
  sessionSchema,
  historySchema,
  turnResultSchema,
  submissionResultSchema,
  memoryStatusSchema,
  adTicketSchema,
  completedSchema,
  credentialSchema,
  revokedSchema,
  identitySchema,
  uploadResultSchema,
  errorSchema,
  type Decoder,
} from "@cfp/a-j-oker-contracts";

function requirePlatform(mode: Mode, apiKey?: string) {
  if (!platformInputAllowed({ mode, apiKey: apiKey || undefined })) throw new Error(PLATFORM_ONLY_NOTICE);
}

const native = process.env.TARO_ENV === "weapp";
const origin = native ? HELLO_API_ORIGIN.replace(/\/$/, "") : "";
// 调试与远程环境有独立数据库，不能把本机设备凭证误发到另一个服务。
const storageKey = `hello-miniapp-identity:${origin}`;
const temporaryFilesKey = `hello-private-files:${origin}`;
function rememberTemporaryFile(file: string) {
  if (!native) return;
  const saved: unknown = Taro.getStorageSync(temporaryFilesKey);
  const files = Array.isArray(saved) ? saved.filter((value): value is string => typeof value === "string") : [];
  Taro.setStorageSync(temporaryFilesKey, [...new Set([...files, file])]);
}
let deviceToken = "";
let identityPromise: Promise<void> | undefined;
let activeDownloads = 0;
const waitingDownloads: (() => void)[] = [];
const nativeStreamByteLimit = 256_000;

function createNativeUtf8Stream(onText: (text: string) => void) {
  let needed = 0;
  let codePoint = 0;
  let minimumContinuation = 0x80;
  let maximumContinuation = 0xbf;
  let total = 0;

  function decodeCodePoint() {
    if (codePoint > 0xffff) {
      const remainder = codePoint - 0x10000;
      onText(
        String.fromCharCode(
          0xd800 + (remainder >> 10),
          0xdc00 + (remainder & 0x3ff),
        ),
      );
    } else {
      onText(String.fromCharCode(codePoint));
    }
  }

  return {
    push(chunk: ArrayBuffer) {
      const bytes = new Uint8Array(chunk);
      total += bytes.length;
      if (total > nativeStreamByteLimit)
        throw new Error("回复数据过大");
      for (const byte of bytes) {
        if (needed === 0) {
          if (byte < 0x80) {
            onText(String.fromCharCode(byte));
          } else if (byte >= 0xc2 && byte <= 0xdf) {
            needed = 1;
            codePoint = byte & 0x1f;
            minimumContinuation = 0x80;
            maximumContinuation = 0xbf;
          } else if (byte >= 0xe0 && byte <= 0xef) {
            needed = 2;
            codePoint = byte & 0x0f;
            if (byte === 0xe0) {
              minimumContinuation = 0xa0;
            } else if (byte === 0xed) {
              maximumContinuation = 0x9f;
            }
          } else if (byte >= 0xf0 && byte <= 0xf4) {
            needed = 3;
            codePoint = byte & 0x07;
            if (byte === 0xf0) minimumContinuation = 0x90;
            if (byte === 0xf4) maximumContinuation = 0x8f;
          } else {
            throw new Error("回复编码格式不正确，请稍后重试");
          }
        } else if (byte < minimumContinuation || byte > maximumContinuation) {
          throw new Error("回复编码格式不正确，请稍后重试");
        } else {
          codePoint = (codePoint << 6) | (byte & 0x3f);
          minimumContinuation = 0x80;
          maximumContinuation = 0xbf;
          if (--needed === 0) {
            decodeCodePoint();
          }
        }
      }
    },
    finish() {
      if (needed !== 0)
        throw new Error("回复传输中断，请刷新记录后重试");
    },
  };
}

export const IDENTITY_EXPIRED_MESSAGE =
  "设备凭证无效或已过期。旧聊天记录不会删除，但新身份无法访问旧记录。请确认后重新开始。";
export class IdentityExpiredError extends Error {
  constructor() {
    super(IDENTITY_EXPIRED_MESSAGE);
  }
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly retryable?: boolean,
    readonly definitive?: boolean,
  ) {
    super(message);
  }
}

function errorFromEnvelope(value: unknown, fallback: string) {
  const failure = errorSchema.safeParse(value, { jitless: native });
  return failure.success
    ? new ApiError(
        failure.data.error,
        failure.data.code,
        failure.data.retryable,
        failure.data.definitive,
      )
    : new ApiError(fallback);
}

async function request<T>(
  path: string,
  decoder: Decoder<T>,
  method: "GET" | "POST" = "GET",
  data?: unknown,
  dataType: "json" | "text" = "json",
): Promise<T> {
  const response = await Taro.request<unknown>({
    url: `${origin}/api/hello/${path}`,
    method,
    data,
    dataType,
    timeout: path === "ag-ui" || path === "image-resume" || path === "turn-retry" ? 240_000 : 90_000,
    header: {
      "Content-Type": "application/json",
      ...(path.startsWith("sessions/") || path === "image-resume"
        ? { [AJ_PRESENTATION_CATALOG_HEADER]: AJ_CATALOG_ID }
        : {}),
      ...(native && deviceToken && path !== "miniapp-identity"
        ? { Authorization: `Bearer ${deviceToken}` }
        : {}),
    },
  });
  if (response.statusCode < 200 || response.statusCode >= 300) {
    if (response.statusCode === 401 && !path.startsWith("auth/"))
      throw new IdentityExpiredError();
    throw errorFromEnvelope(response.data, "暂时连接不上，请稍后重试");
  }
  try {
    // 微信的 Function 构造器可能返回不可调用的对象，不能依赖 Zod 的动态编译探测。
    // 只关闭微信端的编译优化，仍完整校验成功响应、嵌套字段与错误响应。
    return decoder.parse(response.data, { jitless: native });
  } catch {
    throw new Error("服务返回的数据格式不符合约定，请稍后重试");
  }
}

// 只在用户确认影响后调用；普通重试保留原身份，不能静默跳过确认换发 Cookie。
export async function restartIdentity() {
  if (native) {
    const identity = await request(
      "miniapp-identity",
      credentialSchema,
      "POST",
    );
    Taro.setStorageSync(storageKey, identity.token);
    deviceToken = identity.token;
  } else {
    // 浏览器接收服务端的 HttpOnly Cookie，不把凭证写入脚本可读的存储。
    await request("identity", identitySchema, "POST");
  }
  identityPromise = Promise.resolve();
}

export function establishIdentity(): Promise<void> {
  if (identityPromise) return identityPromise;
  identityPromise = (async () => {
    if (!native) {
      await request("identity", identitySchema, "POST");
      return;
    }
    deviceToken = Taro.getStorageSync<string>(storageKey) || "";
    if (!deviceToken && origin === "http://127.0.0.1:3310") {
      // 兼容首版本机身份，避免升级后丢失原有聊天入口。
      deviceToken = Taro.getStorageSync<string>("hello-miniapp-identity") || "";
      if (deviceToken) Taro.setStorageSync(storageKey, deviceToken);
    }
    if (!deviceToken) {
      const identity = await request(
        "miniapp-identity",
        credentialSchema,
        "POST",
      );
      deviceToken = identity.token;
      Taro.setStorageSync(storageKey, deviceToken);
    }
  })().catch((error) => {
    identityPromise = undefined;
    throw error;
  });
  return identityPromise;
}
let loginRecovery: Promise<void> | undefined;
export async function getAge() {
  const attemptedToken = deviceToken;
  try { return await request("age", ageStatusSchema); }
  catch (error) {
    if (!native || !(error instanceof IdentityExpiredError)) throw error;
    // A guest can only open the login form. WeChat login restores the same
    // server account and its history; never delete or migrate data here.
    if (attemptedToken === deviceToken) {
      loginRecovery ??= restartIdentity().finally(() => { loginRecovery = undefined; });
      await loginRecovery;
    }
    return request("age", ageStatusSchema);
  }
}
export const beginAge = (body: { declaration: AgeDeclaration; noticeVersion: string; consent: true; correction?: boolean }) => request("age/challenge", ageChallengeResultSchema, "POST", body);
export const requestAgeReview = () => request("age/request-review", ageStatusSchema, "POST", {});
export const beginAgeReview = (body: { noticeVersion: string; consent: true }) => request("age/review-challenge", ageChallengeResultSchema, "POST", body);
export const submitAge = (body: { challenge: string; name: string; idCard: string }) => request("age/submit", ageStatusSchema, "POST", body);
export const cancelAge = () => request("age/cancel", ageStatusSchema, "POST", {});
export const getProfile = () => request("profile", userProfileSchema);
export const profileAvatarSource = () => privateImageSource("/api/hello/profile/avatar");
export async function loginWechat(migrateCurrent: boolean, noticeVersion: string, profile: { nickname?: string; avatarPath?: string } = {}) {
  if (!native) throw new Error("请在微信小程序中完成微信登录");
  if (typeof Taro.requirePrivacyAuthorize !== "function") throw new Error("请更新微信后再试，当前版本不支持所需隐私授权交互");
  await new Promise<void>((resolve, reject) => Taro.requirePrivacyAuthorize({ success: () => resolve(), fail: () => reject(new Error("已取消或拒绝微信隐私授权，可以阅读政策后再次尝试")) }));
  let avatarBase64: string | undefined;
  if (profile.avatarPath) {
    const compressed = await Taro.compressImage({ src: profile.avatarPath, quality: 80, compressedWidth: 256, compressedHeight: 256 });
    rememberTemporaryFile(profile.avatarPath); rememberTemporaryFile(compressed.tempFilePath);
    avatarBase64 = await new Promise<string>((resolve, reject) => Taro.getFileSystemManager().readFile({ filePath: compressed.tempFilePath, encoding: "base64", success: (result) => resolve(String(result.data)), fail: () => reject(new Error("头像读取失败，请重新选择")) }));
    if (avatarBase64.length > 4 * Math.ceil(128 * 1024 / 3)) throw new Error("头像有点大，请换一张再试");
  }
  const login = await Taro.login();
  if (!login.code) throw new Error("微信登录未完成，请重新点击登录");
  const result = await request("wechat-login", wechatLoginResultSchema, "POST", { code: login.code, consent: true, noticeVersion, migrateCurrent, nickname: profile.nickname?.trim() || undefined, avatarBase64 });
  await forgetIdentity();
  deviceToken = result.token; Taro.setStorageSync(storageKey, result.token);
  identityPromise = undefined;
  return result;
}
export const getSettings = () => request("config", settingsSchema);
export const getSessions = () => request("sessions", sessionsSchema);
export const newSession = () =>
  request("sessions", sessionSchema, "POST", {
    title: "新对话",
  });
export const getHistory = (id: number) =>
  request(`sessions/${id}`, historySchema);
export const getSubmission = (sessionId: number, requestId: string) =>
  request(
    `sessions/${sessionId}/requests/${requestId}`,
    submissionResultSchema,
  );
export const retryTurn = (turnId: number) =>
  request(
    "turn-retry",
    turnResultSchema,
    "POST",
    { turnId, mode: "platform" },
  );
export const getMemory = (id: number) =>
  request(`context/${id}`, memoryStatusSchema);
export const startAd = (sessionId: number) =>
  request("context/ad-start", adTicketSchema, "POST", { sessionId });
export const completeAd = (sessionId: number, rewardId: string) =>
  request("context/ad-complete", completedSchema, "POST", {
    sessionId,
    rewardId,
    completed: true,
  });
export const compactMemory = (
  sessionId: number,
  rewardId: string,
  mode: Mode,
  apiKey?: string,
) => {
  requirePlatform(mode, apiKey);
  return request("context/compact", memoryStatusSchema, "POST", {
    sessionId,
    rewardId,
    mode: "platform",
  });
};
export const compactPreview = (
  sessionId: number,
  requestId: string,
  revision: number,
  mode: Mode,
  apiKey?: string,
) => {
  requirePlatform(mode, apiKey);
  return request("context/preview-compact", memoryStatusSchema, "POST", {
    sessionId,
    requestId,
    revision,
    mode: "platform",
  });
};
export const compactUsage = (
  sessionId: number,
  requestId: string,
  revision: number,
) =>
  request("context/usage-compact", memoryStatusSchema, "POST", {
    sessionId,
    requestId,
    revision,
    mode: "platform",
  });
export function isWechatBrowser() {
  return (
    typeof navigator !== "undefined" &&
    /MicroMessenger/i.test(navigator.userAgent || "")
  );
}
export function startWechatOaLogin(mode: "login" | "bind" = "login") {
  if (typeof window === "undefined") return;
  window.location.href = `/api/hello/auth/wechat-oa/start?mode=${mode}`;
}
export const createWechatQr = (mode: "login" | "bind" = "login") =>
  request("auth/wechat-qr/create", wechatQrCreateResultSchema, "POST", { mode });
export const getWechatQrStatus = (ticket: string) =>
  request(
    `auth/wechat-qr/status?ticket=${encodeURIComponent(ticket)}`,
    wechatQrStatusResultSchema,
  );
export async function confirmDemoWechatQr(ticket: string) {
  await Taro.request({
    url: `${origin}/api/hello/auth/wechat-qr/demo-confirm?ticket=${encodeURIComponent(ticket)}`,
    method: "GET",
  });
}
export const exchangeWechatQr = (body: {
  ticket: string;
  noticeVersion?: string;
  nickname?: string;
  avatarBase64?: string;
}) => request("auth/wechat-qr/exchange", webLoginResultSchema, "POST", body);
export const sendSmsCode = (phone: string, purpose: "login" | "bind" = "login") =>
  request("auth/sms/send", smsSendResultSchema, "POST", { phone, purpose });
export const loginWithSms = (body: {
  phone: string;
  code: string;
  consent: true;
  noticeVersion?: string;
  nickname?: string;
}) => request("auth/sms/verify", webLoginResultSchema, "POST", body);
export const getAccountBindings = () =>
  request("auth/bindings", accountBindingsSchema);
export const bindPhoneWithSms = (phone: string, code: string) =>
  request("auth/bind-phone", accountBindingsSchema, "POST", { phone, code });
export const unbindAccount = (target: "phone" | "wechat") =>
  request("auth/unbind", accountBindingsSchema, "POST", { target });
export const getPublicPool = () =>
  request("billing/public-pool", publicPoolSchema);
export const getBillingStatus = () =>
  request("billing/status", billingStatusSchema);
export const donateCredits = (amount: number, note?: string) =>
  request("billing/donate", billingStatusSchema, "POST", {
    amount,
    ...(note?.trim() ? { note: note.trim() } : {}),
  });
export const createRechargeOrder = (
  packageId: string,
  provider: "manual" | "wechat_pay" | "alipay" = "manual",
) => request("billing/orders", rechargeOrderSchema, "POST", { packageId, provider });
export const redeemCreditCode = (code: string) =>
  request("billing/redeem", billingStatusSchema, "POST", { code });
export async function generate(
  sessionId: number,
  id: string,
  mode: Exclude<Mode, "external">,
  input: Input,
  apiKey?: string,
  onProgress?: (progress: RunProgress) => void,
) {
  requirePlatform(mode, apiKey);
  const body = {
    protocolVersion: "1.0",
    threadId: String(sessionId),
    runId: id,
    tools: [],
    context: [],
    messages: [{ id: `user_${id}`, role: "user", content: input.text }],
    forwardedProps: {
      mode,
      mediaIds: input.mediaIds,
      clientEvent: input.formResponse
        ? ajClientEvent({
            turnId: input.formResponse.turnId,
            artifactId: input.formResponse.artifactId,
            values: input.formResponse.values,
            requestId: id,
            presentation: input.formResponse.presentation,
          })
        : undefined,
      action: input.action,
      a2uiClientCapabilities: { supportedCatalogIds: [AJ_CATALOG_ID] },
    },
  };
  await consumeRun("ag-ui", body, id, onProgress);
  const { turn } = await getSubmission(sessionId, id);
  if (!turn || turn.status !== "completed")
    throw new Error("回复尚未确认保存，请稍后确认上次发送");
  return turn;
}
export function resumeImage(turnId: number, id: string, apiKey?: string, onProgress?: (progress: RunProgress) => void) {
  requirePlatform("platform", apiKey);
  return consumeRun("image-resume", { turnId, requestId: id, ...(apiKey ? { apiKey } : {}) }, id, onProgress);
}

function consumeNativeRun(
  path: "ag-ui" | "image-resume",
  body: unknown,
  reader: ReturnType<typeof createRunReader>,
) {
  return new Promise<void>((resolve, reject) => {
    let chunkListener:
      | ((result: { data: ArrayBuffer }) => void)
      | undefined;
    let settled = false;
    let receivedChunk = false;
    let requestTask: ReturnType<typeof Taro.request>;
    const decoder = createNativeUtf8Stream((text) => reader.push(text));

    const detach = () => {
      if (chunkListener && typeof requestTask.offChunkReceived === "function")
        requestTask.offChunkReceived(chunkListener);
    };
    const stop = () => {
      detach();
      if (typeof requestTask?.abort === "function") requestTask.abort();
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      stop();
      reject(error);
    };
    const succeed = () => {
      if (settled) return;
      settled = true;
      detach();
      resolve();
    };

    try {
      requestTask = Taro.request({
        url: `${origin}/api/hello/${path}`,
        method: "POST",
        data: body,
        dataType: "text",
        timeout: 240_000,
        enableChunked: true,
        header: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          ...(path === "image-resume"
            ? { [AJ_PRESENTATION_CATALOG_HEADER]: AJ_CATALOG_ID }
            : {}),
          ...(deviceToken ? { Authorization: `Bearer ${deviceToken}` } : {}),
        },
      });
      if (typeof requestTask.onChunkReceived === "function") {
        chunkListener = ({ data }) => {
          if (settled) return;
          if (data.byteLength > 0) receivedChunk = true;
          try {
            decoder.push(data);
          } catch (error) {
            fail(error);
          }
        };
        requestTask.onChunkReceived(chunkListener);
      }
    } catch (error) {
      fail(error);
      return;
    }

    void (async () => {
      try {
        const response = await requestTask;
        if (response.statusCode < 200 || response.statusCode >= 300) {
          if (response.statusCode === 401) {
            fail(new IdentityExpiredError());
            return;
          }
          fail(errorFromEnvelope(response.data, "暂时连接不上，请稍后重试"));
          return;
        }
        if (!receivedChunk) {
          try {
            reader.push(textResponseSchema.parse(response.data, { jitless: native }));
          } catch {
            fail(new Error("服务返回的数据格式不符合约定，请稍后重试"));
            return;
          }
        }
        try {
          decoder.finish();
        } catch (error) {
          fail(error);
          return;
        }
        try {
          reader.finish();
        } catch (error) {
          fail(error);
          return;
        }
        succeed();
      } catch (error) {
        fail(error);
      }
    })();
  });
}
async function consumeRun(path: "ag-ui" | "image-resume", body: unknown, id: string, onProgress?: (progress: RunProgress) => void) {
  const reader = createRunReader(id, onProgress, {
    catalogIds: [AJ_CATALOG_ID],
    initialStep: "阿 J 先生正在想一想…",
  });
  if (native) {
    await consumeNativeRun(path, body, reader);
  } else {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 240_000);
    try {
      const response = await fetch(`/api/hello/${path}`, {
        method: "POST",
        credentials: "same-origin",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          ...(path === "image-resume"
            ? { [AJ_PRESENTATION_CATALOG_HEADER]: AJ_CATALOG_ID }
            : {}),
        },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        if (response.status === 401) throw new IdentityExpiredError();
        throw errorFromEnvelope(
          await response.json(),
          "暂时连接不上，请稍后重试",
        );
      }
      if (!response.body) throw new Error("回复没有内容");
      const stream = response.body.getReader();
      const decoder = new TextDecoder();
      try {
        while (true) {
          const chunk = await stream.read();
          if (chunk.done) break;
          reader.push(decoder.decode(chunk.value, { stream: true }));
        }
        reader.push(decoder.decode());
      } finally {
        await stream.cancel();
      }
    } finally {
      clearTimeout(timeout);
    }
  }
  reader.finish();
}
export const mintMcpToken = async () => { throw new Error(PLATFORM_ONLY_NOTICE); };
export const revokeMcpTokens = () =>
  request("token/revoke", revokedSchema, "POST");

export async function imageSource(id: number): Promise<string> {
  return privateImageSource(`/api/hello/media/${id}`);
}

export async function privateImageSource(path: string): Promise<string> {
  if (
    !/^\/api\/hello\/(profile\/avatar|media\/[1-9]\d*|artifact-image\/[1-9]\d*\/[a-z][a-z0-9_]{0,39})$/.test(
      path,
    )
  )
    throw new Error("图片地址不受支持");
  const url = `${origin}${path}`;
  if (!native) return url;
  const credential = deviceToken;
  // 与新上传预览共用三个下载位，为聊天及血条请求保留连接；失败也必须释放。
  await new Promise<void>((resolve) => {
    const start = () => {
      activeDownloads++;
      resolve();
    };
    if (activeDownloads < 3) start();
    else waitingDownloads.push(start);
  });
  try {
    if (credential !== deviceToken) throw new IdentityExpiredError();
    const result = await Taro.downloadFile({
      url,
      header: { Authorization: `Bearer ${credential}` },
    });
    if (result.statusCode === 401) throw new IdentityExpiredError();
    if (result.statusCode !== 200) throw new Error("图片读取失败");
    if (credential !== deviceToken) {
      await new Promise<void>((resolve) => Taro.getFileSystemManager().unlink({ filePath: result.tempFilePath, complete: () => resolve() }));
      throw new IdentityExpiredError();
    }
    rememberTemporaryFile(result.tempFilePath);
    return result.tempFilePath;
  } finally {
    activeDownloads--;
    waitingDownloads.shift()?.();
  }
}

export async function addImage(
  source?: "camera" | "album",
): Promise<Attachment> {
  const selected = await Taro.chooseImage({
    count: 1,
    sizeType: ["compressed"],
    sourceType: source ? [source] : ["album", "camera"],
  });
  const file = selected.tempFilePaths[0];
  let base64: string;
  if (native) {
    base64 = await new Promise<string>((resolve, reject) => {
      Taro.getFileSystemManager().readFile({
        filePath: file,
        encoding: "base64",
        success: (res) => resolve(String(res.data)),
        fail: () => reject(new Error("无法读取这张图片")),
      });
    });
  } else {
    const blob = await (await fetch(file)).blob();
    if (blob.size > 5 * 1024 * 1024) throw new Error("单张图片不能超过 5 MB");
    base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1]);
      reader.onerror = () => reject(new Error("无法读取这张图片"));
      reader.readAsDataURL(blob);
    });
  }
  if (base64.length > 7_000_000) throw new Error("单张图片不能超过 5 MB");
  const result = await request("upload", uploadResultSchema, "POST", {
    base64,
  });
  return { id: result.id, src: await imageSource(result.id) };
}

export async function copy(value: string) {
  if (native) {
    await Taro.setClipboardData({ data: value });
    return;
  }
  // Taro H5 忽略 execCommand 的 false 返回值；使用浏览器实际写入结果。
  // 不额外把聊天原文存入 Taro 的剪贴板 localStorage 缓存。
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const field = document.createElement("textarea");
  const previous = document.activeElement;
  field.value = value;
  field.readOnly = true;
  field.style.position = "fixed";
  field.style.left = "-10000px";
  document.body.appendChild(field);
  try {
    field.select();
    field.setSelectionRange(0, value.length);
    if (!document.execCommand("copy"))
      throw new Error("复制失败，请长按文字复制");
  } finally {
    field.remove();
    if (previous instanceof HTMLElement) previous.focus();
  }
}

export const getLegal = () => request("legal", privacyPolicySchema);
export const getPrivacy = () => request("privacy", privacyStatusSchema);
export const updateConsent = (value: NonNullable<PrivacyStatus["consent"]>) => request("privacy/consent", privacyStatusSchema, "POST", value);
export const withdrawConsent = () => request("privacy/withdraw", privacyStatusSchema, "POST");
export const createRecoveryCode = () => request("privacy/recovery-code", recoveryCodeSchema, "POST");
async function forgetIdentity() {
  if (native) {
    const paths: unknown = Taro.getStorageSync(temporaryFilesKey);
    if (Array.isArray(paths)) await Promise.all(paths.filter((file): file is string => typeof file === "string").map((filePath) => new Promise<void>((resolve) => { Taro.getFileSystemManager().unlink({ filePath, complete: () => resolve() }); })));
    Taro.removeStorageSync(temporaryFilesKey);
  }
  deviceToken = ""; identityPromise = undefined;
  if (native) { Taro.removeStorageSync(storageKey); Taro.removeStorageSync("hello-miniapp-identity"); }
}
export async function recoverIdentity(code: string) {
  const result = await request("privacy-recover", recoveredIdentitySchema, "POST", { code, native });
  await forgetIdentity();
  if (native && result.token) { deviceToken = result.token; Taro.setStorageSync(storageKey, result.token); }
}
export async function logoutIdentity() { await request("privacy/logout", logoutSchema, "POST"); await forgetIdentity(); }
export async function deletePersonalData(confirmation: string) {
  const result = await request("privacy/delete", deletionSchema, "POST", { confirmation });
  await forgetIdentity(); return result;
}
export async function exportPersonalData() {
  if (!native) {
    const response = await fetch("/api/hello/privacy/export", { credentials: "same-origin", cache: "no-store" });
    if (response.status === 401) throw new IdentityExpiredError();
    if (!response.ok) {
      const failure = errorSchema.safeParse(await response.json());
      throw new Error(failure.success ? failure.data.error : "导出未完成，请稍后重试");
    }
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url; link.download = "hello-personal-data.json";
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }
  const result = await Taro.downloadFile({ url: `${origin}/api/hello/privacy/export`, header: { Authorization: `Bearer ${deviceToken}` } });
  if (result.statusCode === 401) throw new IdentityExpiredError();
  if (result.statusCode === 413) throw new Error("数据超过自助导出上限（8 MB 或 1000 条），请通过隐私政策中的联系渠道申请完整副本");
  if (result.statusCode === 429) throw new Error("导出较频繁或服务正忙，请一分钟后再试");
  if (result.statusCode !== 200) throw new Error("导出未完成，请稍后重试");
  rememberTemporaryFile(result.tempFilePath);
  await Taro.shareFileMessage({ filePath: result.tempFilePath, fileName: "hello-personal-data.json" });
}
export async function copyAiReply(value: string, external = false) { return copy(labeledAiText(value, external)); }

export const getSafety = () => request("safety", safetyStatusSchema);
export const submitSafety = (body: unknown) => request("safety", safetyReceiptSchema, "POST", body);

export const getInteractionStatus = () => request("interaction", interactionStatusSchema);
export const interactionAction = (action: "contact" | "remove-contact" | "heartbeat" | "acknowledge", body: unknown = {}) => request(`interaction/${action}`, interactionStatusSchema, "POST", body);
