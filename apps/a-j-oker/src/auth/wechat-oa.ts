import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Payload } from "payload";
import type {
  WebLoginResult,
  WechatQrCreateResult,
  WechatQrStatusResult,
} from "@cfp/a-j-oker-contracts";
import { AppError, type Owner } from "../domain/contracts";
import { ageNotice } from "../age/policy";
import { authenticate, mintCredential } from "../server/auth";
import { rateLimitLogin } from "../server/login-limits";
import { bindIdentityToOwner, resolveOrCreateAccount } from "./accounts";
import {
  appOrigin,
  OA_STATE_COOKIE,
  QR_NONCE_COOKIE,
  readCookie,
  tempCookieHeader,
  webCookieHeader,
  wechatOaConfigured,
  wechatOaDemoEnabled,
} from "./config";

const QR_TTL_SECONDS = 300;
const SCENE_PREFIX = "ajlogin_";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

function xmlTag(xml: string, tag: string) {
  const cdata = new RegExp(`<${tag}><!\\[CDATA\\[([\\s\\S]*?)\\]\\]></${tag}>`);
  const plain = new RegExp(`<${tag}>([^<]*)</${tag}>`);
  return (xml.match(cdata)?.[1] ?? xml.match(plain)?.[1] ?? "").trim();
}

function escapeXml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function textReplyXml(toUser: string, fromUser: string, content: string) {
  const now = Math.floor(Date.now() / 1000);
  return `<xml><ToUserName><![CDATA[${escapeXml(toUser)}]]></ToUserName><FromUserName><![CDATA[${escapeXml(fromUser)}]]></FromUserName><CreateTime>${now}</CreateTime><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[${escapeXml(content)}]]></Content></xml>`;
}

export function verifyWechatOaSignature(params: {
  signature: string;
  timestamp: string;
  nonce: string;
  token: string;
}) {
  if (!params.signature || !params.timestamp || !params.nonce || !params.token) {
    return false;
  }
  const raw = [params.token, params.timestamp, params.nonce].sort().join("");
  const expected = createHash("sha1").update(raw).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(params.signature.toLowerCase(), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

async function getWechatOaAccessToken(payload: Payload): Promise<string> {
  if (!wechatOaConfigured()) {
    throw new AppError(503, "微信公众号服务号尚未配置，请联系运营方");
  }
  const appId = process.env.HELLO_WECHAT_OA_APP_ID!.trim();
  const secret = process.env.HELLO_WECHAT_OA_APP_SECRET!.trim();
  const cached = (
    await payload.find({
      collection: "wechat-oa-tokens",
      overrideAccess: true,
      limit: 1,
      where: { appId: { equals: appId } },
    })
  ).docs[0];
  if (cached && Date.parse(cached.expiresAt) > Date.now() + 5 * 60_000) {
    return cached.accessToken;
  }

  const query = new URLSearchParams({
    grant_type: "client_credential",
    appid: appId,
    secret,
  });
  const response = await fetch(`https://api.weixin.qq.com/cgi-bin/token?${query}`, {
    signal: AbortSignal.timeout(10_000),
    redirect: "error",
    cache: "no-store",
  });
  if (!response.ok) throw new AppError(502, "获取微信公众号凭证失败，请稍后重试");
  const data = (await response.json()) as {
    access_token?: string;
    expires_in?: number;
    errcode?: number;
  };
  if (data.errcode || !data.access_token) {
    throw new AppError(502, "微信公众号凭证响应异常，请检查服务号配置");
  }
  const expiresAt = new Date(
    Date.now() + Math.max(300, Number(data.expires_in || 7200) - 300) * 1000,
  ).toISOString();

  if (cached) {
    await payload.update({
      collection: "wechat-oa-tokens",
      id: cached.id,
      overrideAccess: true,
      data: { accessToken: data.access_token, expiresAt },
    });
  } else {
    await payload.create({
      collection: "wechat-oa-tokens",
      overrideAccess: true,
      data: { appId, accessToken: data.access_token, expiresAt },
    });
  }
  return data.access_token;
}

async function fetchUnionIdIfAvailable(payload: Payload, openid: string) {
  if (!wechatOaConfigured()) return undefined;
  try {
    const token = await getWechatOaAccessToken(payload);
    const query = new URLSearchParams({
      access_token: token,
      openid,
      lang: "zh_CN",
    });
    const res = await fetch(`https://api.weixin.qq.com/cgi-bin/user/info?${query}`, {
      signal: AbortSignal.timeout(8_000),
      redirect: "error",
      cache: "no-store",
    });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { unionid?: string };
    return typeof data.unionid === "string" && data.unionid.length >= 10
      ? data.unionid
      : undefined;
  } catch {
    return undefined;
  }
}

export async function createWechatQrChallenge(
  payload: Payload,
  request: Request,
  mode: "login" | "bind" = "login",
  currentOwner?: Owner,
): Promise<{ result: WechatQrCreateResult; cookie: string }> {
  rateLimitLogin(request, "wechat-qr-create");
  if (mode === "bind" && (!currentOwner || currentOwner.auth !== "web")) {
    throw new AppError(403, "请先登录后再绑定微信");
  }
  const realMode = wechatOaConfigured();
  const demoMode = !realMode && wechatOaDemoEnabled();
  if (!realMode && !demoMode) {
    throw new AppError(503, "微信扫码登录尚未配置服务号凭证");
  }

  const ticket = `${SCENE_PREFIX}${randomBytes(16).toString("hex")}`;
  const nonce = randomBytes(16).toString("base64url");
  const expiresAt = new Date(Date.now() + QR_TTL_SECONDS * 1000).toISOString();

  let qrUrl: string;
  if (realMode) {
    const accessToken = await getWechatOaAccessToken(payload);
    const response = await fetch(
      `https://api.weixin.qq.com/cgi-bin/qrcode/create?access_token=${encodeURIComponent(accessToken)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expire_seconds: QR_TTL_SECONDS,
          action_name: "QR_STR_SCENE",
          action_info: { scene: { scene_str: ticket } },
        }),
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
        cache: "no-store",
      },
    );
    if (!response.ok) throw new AppError(502, "生成微信登录二维码失败，请稍后重试");
    const data = (await response.json()) as { ticket?: string; errcode?: number };
    if (data.errcode || !data.ticket) {
      throw new AppError(502, "微信二维码接口返回异常，请确认已认证服务号权限");
    }
    qrUrl = `https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=${encodeURIComponent(data.ticket)}`;
  } else {
    qrUrl = `${appOrigin()}/api/hello/auth/wechat-qr/demo-confirm?ticket=${encodeURIComponent(ticket)}`;
  }

  await payload.create({
    collection: "auth-challenges",
    overrideAccess: true,
    data: {
      kind: "wechat_qr",
      challengeKey: ticket,
      secretHash: sha256(nonce),
      owner: currentOwner?.id || null,
      status: "pending",
      attempts: 0,
      expiresAt,
      payload: { mode, demoMode },
    },
  });

  return {
    result: {
      ticket,
      qrUrl,
      expiresAt,
      pollIntervalMs: 2000,
      ...(demoMode ? { demoMode: true } : {}),
    },
    cookie: tempCookieHeader(QR_NONCE_COOKIE, nonce, QR_TTL_SECONDS),
  };
}

export async function getWechatQrStatus(
  payload: Payload,
  request: Request,
  ticket: string,
): Promise<WechatQrStatusResult> {
  const nonce = readCookie(request, QR_NONCE_COOKIE);
  if (!nonce || !ticket.startsWith(SCENE_PREFIX)) {
    return { status: "expired" };
  }
  const row = (
    await payload.find({
      collection: "auth-challenges",
      overrideAccess: true,
      limit: 1,
      where: {
        and: [
          { kind: { equals: "wechat_qr" } },
          { challengeKey: { equals: ticket } },
        ],
      },
    })
  ).docs[0];
  if (!row || row.secretHash !== sha256(nonce)) return { status: "expired" };
  if (Date.parse(row.expiresAt) <= Date.now() && row.status === "pending") {
    return { status: "expired" };
  }
  return { status: row.status };
}

async function confirmWechatQrScan(
  payload: Payload,
  sceneKey: string,
  openid: string,
  unionid?: string,
) {
  const row = (
    await payload.find({
      collection: "auth-challenges",
      overrideAccess: true,
      limit: 1,
      where: {
        and: [
          { kind: { equals: "wechat_qr" } },
          { challengeKey: { equals: sceneKey } },
        ],
      },
    })
  ).docs[0];
  if (!row || row.status !== "pending" || Date.parse(row.expiresAt) <= Date.now()) {
    return false;
  }
  const existingPayload =
    row.payload && typeof row.payload === "object" && !Array.isArray(row.payload)
      ? (row.payload as Record<string, unknown>)
      : {};
  await payload.update({
    collection: "auth-challenges",
    id: row.id,
    overrideAccess: true,
    data: {
      status: "confirmed",
      payload: { ...existingPayload, openid, ...(unionid ? { unionid } : {}) },
    },
  });
  return true;
}

export async function confirmDemoWechatQr(
  payload: Payload,
  ticket: string,
  demoUser = "demo_wechat_user",
) {
  if (!wechatOaDemoEnabled()) {
    throw new AppError(403, "演示扫码确认仅在本地开发模式可用");
  }
  const ok = await confirmWechatQrScan(
    payload,
    ticket,
    `demo_oa_${demoUser}`,
    `demo_union_${demoUser}`,
  );
  if (!ok) throw new AppError(409, "二维码已过期或已使用，请刷新二维码");
  return { confirmed: true };
}

export async function exchangeWechatQr(
  payload: Payload,
  request: Request,
  ticket: string,
  options: { noticeVersion?: string; nickname?: string; avatarBase64?: string } = {},
  currentOwner?: Owner,
): Promise<{ result: WebLoginResult; cookie?: string }> {
  rateLimitLogin(request, "wechat-qr-exchange");
  const nonce = readCookie(request, QR_NONCE_COOKIE);
  if (!nonce) throw new AppError(401, "扫码会话已失效，请刷新二维码重试");

  const row = (
    await payload.find({
      collection: "auth-challenges",
      overrideAccess: true,
      limit: 1,
      where: {
        and: [
          { kind: { equals: "wechat_qr" } },
          { challengeKey: { equals: ticket } },
        ],
      },
    })
  ).docs[0];
  if (
    !row ||
    row.secretHash !== sha256(nonce) ||
    row.status !== "confirmed" ||
    Date.parse(row.expiresAt) <= Date.now()
  ) {
    throw new AppError(409, "扫码状态尚未确认或已过期，请重新扫码");
  }
  const data =
    row.payload && typeof row.payload === "object" && !Array.isArray(row.payload)
      ? (row.payload as {
          mode?: "login" | "bind";
          openid?: string;
          unionid?: string;
        })
      : {};
  if (!data.openid) throw new AppError(409, "微信身份信息缺失，请重新扫码");

  if (data.mode === "bind") {
    if (
      !currentOwner ||
      currentOwner.auth !== "web" ||
      !row.owner ||
      currentOwner.id !== row.owner
    ) {
      throw new AppError(403, "绑定身份不匹配或登录已变化，请重新发起绑定");
    }
  }

  await payload.update({
    collection: "auth-challenges",
    id: row.id,
    overrideAccess: true,
    data: { status: "consumed" },
  });

  const appId = process.env.HELLO_WECHAT_OA_APP_ID?.trim() || "demo-oa";
  const subjectKey = `${appId}:${data.openid}`;

  if (data.mode === "bind") {
    const targetOwner = currentOwner!.id;
    await bindIdentityToOwner(payload, targetOwner, {
      provider: "wechat_oa",
      subjectKey,
      unionIdKey: data.unionid,
      displayHint: "已绑定微信服务号",
    });
    return {
      result: {
        owner: targetOwner,
        expiresAt: new Date(Date.now() + 30 * 86400_000).toISOString(),
        history: "kept",
        provider: "wechat_oa",
      },
    };
  }

  const account = await resolveOrCreateAccount(payload, {
    provider: "wechat_oa",
    subjectKey,
    unionIdKey: data.unionid,
    displayHint: "微信服务号",
    noticeVersion: options.noticeVersion || ageNotice().version,
    profileInput:
      options.nickname || options.avatarBase64
        ? { nickname: options.nickname, avatarBase64: options.avatarBase64 }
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
      provider: "wechat_oa",
    },
    cookie: webCookieHeader(credential.token),
  };
}

export async function startWechatOaOAuth(
  payload: Payload,
  request: Request,
  mode: "login" | "bind" = "login",
  currentOwner?: Owner,
): Promise<Response> {
  rateLimitLogin(request, "wechat-oa-start");
  if (mode === "bind" && (!currentOwner || currentOwner.auth !== "web")) {
    throw new AppError(403, "请先登录后再绑定微信");
  }
  const realMode = wechatOaConfigured();
  const demoMode = !realMode && wechatOaDemoEnabled();
  if (!realMode && !demoMode) {
    throw new AppError(503, "微信公众号网页授权尚未配置");
  }

  const state = randomBytes(16).toString("hex");
  const nonce = randomBytes(16).toString("base64url");
  await payload.create({
    collection: "auth-challenges",
    overrideAccess: true,
    data: {
      kind: "wechat_oa_state",
      challengeKey: state,
      secretHash: sha256(nonce),
      owner: currentOwner?.id || null,
      status: "pending",
      attempts: 0,
      expiresAt: new Date(Date.now() + QR_TTL_SECONDS * 1000).toISOString(),
      payload: { mode },
    },
  });

  const callbackUrl = `${appOrigin()}/api/hello/auth/wechat-oa/callback`;
  const redirectUrl = realMode
    ? `https://open.weixin.qq.com/connect/oauth2/authorize?appid=${encodeURIComponent(
        process.env.HELLO_WECHAT_OA_APP_ID!.trim(),
      )}&redirect_uri=${encodeURIComponent(callbackUrl)}&response_type=code&scope=snsapi_base&state=${encodeURIComponent(state)}#wechat_redirect`
    : `${callbackUrl}?code=demo_oa_code&state=${encodeURIComponent(state)}`;

  return new Response(null, {
    status: 302,
    headers: {
      Location: redirectUrl,
      "Set-Cookie": tempCookieHeader(OA_STATE_COOKIE, nonce, QR_TTL_SECONDS),
      "Cache-Control": "no-store",
    },
  });
}

export async function handleWechatOaOAuthCallback(
  payload: Payload,
  request: Request,
): Promise<Response> {
  const url = new URL(request.url);
  const code = url.searchParams.get("code") || "";
  const state = url.searchParams.get("state") || "";
  const nonce = readCookie(request, OA_STATE_COOKIE);
  if (!code || !state || !nonce) {
    return new Response(null, {
      status: 302,
      headers: { Location: "/chat/index.html?authError=oauth_invalid" },
    });
  }

  const row = (
    await payload.find({
      collection: "auth-challenges",
      overrideAccess: true,
      limit: 1,
      where: {
        and: [
          { kind: { equals: "wechat_oa_state" } },
          { challengeKey: { equals: state } },
        ],
      },
    })
  ).docs[0];
  if (
    !row ||
    row.secretHash !== sha256(nonce) ||
    row.status !== "pending" ||
    Date.parse(row.expiresAt) <= Date.now()
  ) {
    return new Response(null, {
      status: 302,
      headers: { Location: "/chat/index.html?authError=oauth_expired" },
    });
  }
  const statePayload =
    row.payload && typeof row.payload === "object" && !Array.isArray(row.payload)
      ? (row.payload as { mode?: "login" | "bind" })
      : {};

  if (statePayload.mode === "bind") {
    let activeOwner: Owner | undefined;
    try {
      activeOwner = await authenticate(payload, request);
    } catch {
      activeOwner = undefined;
    }
    if (!activeOwner || activeOwner.auth !== "web" || !row.owner || activeOwner.id !== row.owner) {
      return new Response(null, {
        status: 302,
        headers: { Location: "/chat/index.html?authError=bind_session_mismatch" },
      });
    }
  }

  await payload.update({
    collection: "auth-challenges",
    id: row.id,
    overrideAccess: true,
    data: { status: "consumed" },
  });

  let openid: string;
  let unionid: string | undefined;
  const realMode = wechatOaConfigured();
  if (realMode) {
    const query = new URLSearchParams({
      appid: process.env.HELLO_WECHAT_OA_APP_ID!.trim(),
      secret: process.env.HELLO_WECHAT_OA_APP_SECRET!.trim(),
      code,
      grant_type: "authorization_code",
    });
    const res = await fetch(
      `https://api.weixin.qq.com/sns/oauth2/access_token?${query}`,
      { signal: AbortSignal.timeout(10_000), redirect: "error", cache: "no-store" },
    );
    if (!res.ok) {
      return new Response(null, {
        status: 302,
        headers: { Location: "/chat/index.html?authError=oauth_failed" },
      });
    }
    const tokenData = (await res.json()) as {
      openid?: string;
      unionid?: string;
      errcode?: number;
    };
    if (tokenData.errcode || !tokenData.openid) {
      return new Response(null, {
        status: 302,
        headers: { Location: "/chat/index.html?authError=oauth_failed" },
      });
    }
    openid = tokenData.openid;
    unionid = tokenData.unionid;
  } else if (wechatOaDemoEnabled()) {
    openid = "demo_oa_wechat_browser_user";
    unionid = "demo_union_wechat_browser_user";
  } else {
    return new Response(null, {
      status: 302,
      headers: { Location: "/chat/index.html?authError=oauth_unconfigured" },
    });
  }

  const appId = process.env.HELLO_WECHAT_OA_APP_ID?.trim() || "demo-oa";
  const subjectKey = `${appId}:${openid}`;

  if (statePayload.mode === "bind" && row.owner) {
    try {
      await bindIdentityToOwner(payload, String(row.owner), {
        provider: "wechat_oa",
        subjectKey,
        unionIdKey: unionid,
        displayHint: "已绑定微信服务号",
      });
      return new Response(null, {
        status: 302,
        headers: {
          Location: "/chat/index.html#/pages/settings/index",
          "Cache-Control": "no-store",
        },
      });
    } catch {
      return new Response(null, {
        status: 302,
        headers: { Location: "/chat/index.html?authError=wechat_already_bound" },
      });
    }
  }

  const account = await resolveOrCreateAccount(payload, {
    provider: "wechat_oa",
    subjectKey,
    unionIdKey: unionid,
    displayHint: "微信服务号",
    noticeVersion: ageNotice().version,
  });
  const credential = await mintCredential(
    payload,
    "web",
    account.owner,
    account.subjectKeyHash,
  );
  return new Response(null, {
    status: 302,
    headers: {
      Location: "/chat/index.html",
      "Set-Cookie": webCookieHeader(credential.token),
      "Cache-Control": "no-store",
    },
  });
}

export async function handleWechatOaCallbackGet(request: Request): Promise<Response> {
  const token = process.env.HELLO_WECHAT_OA_TOKEN?.trim() || "";
  const url = new URL(request.url);
  const ok = verifyWechatOaSignature({
    signature: url.searchParams.get("signature") || "",
    timestamp: url.searchParams.get("timestamp") || "",
    nonce: url.searchParams.get("nonce") || "",
    token,
  });
  if (!ok) return new Response("forbidden", { status: 403 });
  return new Response(url.searchParams.get("echostr") || "", {
    status: 200,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}

export async function handleWechatOaCallbackPost(
  payload: Payload,
  request: Request,
): Promise<Response> {
  const token = process.env.HELLO_WECHAT_OA_TOKEN?.trim() || "";
  const url = new URL(request.url);
  const ok = verifyWechatOaSignature({
    signature: url.searchParams.get("signature") || "",
    timestamp: url.searchParams.get("timestamp") || "",
    nonce: url.searchParams.get("nonce") || "",
    token,
  });
  if (!ok) return new Response("forbidden", { status: 403 });

  const xml = await request.text();
  const fromUser = xmlTag(xml, "FromUserName");
  const toUser = xmlTag(xml, "ToUserName");
  const msgType = xmlTag(xml, "MsgType");
  const event = xmlTag(xml, "Event");
  const eventKey = xmlTag(xml, "EventKey");
  const webUrl = `${appOrigin()}/chat/index.html`;

  if (msgType === "event" && (event === "subscribe" || event === "SCAN") && fromUser) {
    const normalizedKey = eventKey.replace(/^qrscene_/, "");
    if (normalizedKey.startsWith(SCENE_PREFIX)) {
      const unionid = await fetchUnionIdIfAvailable(payload, fromUser);
      const confirmed = await confirmWechatQrScan(
        payload,
        normalizedKey,
        fromUser,
        unionid,
      );
      const reply = confirmed
        ? `已确认登录「阿 J 先生」，请回到电脑网页继续对话。也可在微信内直接打开：${webUrl}`
        : `二维码已过期，请刷新电脑网页二维码后重新扫码。或直接访问：${webUrl}`;
      return new Response(textReplyXml(fromUser, toUser, reply), {
        status: 200,
        headers: { "Content-Type": "application/xml; charset=utf-8" },
      });
    }
    if (event === "subscribe") {
      const reply = `欢迎关注「阿 J 先生」！点击进入心理倾诉与情绪支持网页版：${webUrl}`;
      return new Response(textReplyXml(fromUser, toUser, reply), {
        status: 200,
        headers: { "Content-Type": "application/xml; charset=utf-8" },
      });
    }
  }

  return new Response("success", {
    status: 200,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
