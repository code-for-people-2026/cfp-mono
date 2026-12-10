import { createHmac } from "node:crypto";
import type { WebAuthConfig } from "@cfp/a-j-oker-contracts";
import { COOKIE } from "../server/auth";

export const QR_NONCE_COOKIE = "aj_qr_nonce";
export const OA_STATE_COOKIE = "aj_oa_state";

export function isDeployed() {
  return process.env.HELLO_DEPLOYED === "true";
}

export function wechatOaConfigured() {
  return Boolean(
    process.env.HELLO_WECHAT_OA_APP_ID?.trim() &&
      process.env.HELLO_WECHAT_OA_APP_SECRET?.trim(),
  );
}

export function wechatOaDemoEnabled() {
  if (isDeployed() || wechatOaConfigured()) return false;
  return process.env.HELLO_WECHAT_OA_MODE !== "disabled";
}

export function smsConfigured() {
  return Boolean(
    process.env.HELLO_SMS_ACCESS_KEY_ID?.trim() &&
      process.env.HELLO_SMS_ACCESS_KEY_SECRET?.trim() &&
      process.env.HELLO_SMS_SIGN_NAME?.trim() &&
      process.env.HELLO_SMS_TEMPLATE_CODE?.trim(),
  );
}

export function smsDemoEnabled() {
  if (isDeployed() || smsConfigured()) return false;
  return process.env.HELLO_SMS_MODE !== "disabled";
}

export function webAuthConfiguration(): WebAuthConfig {
  return {
    wechatOa: wechatOaConfigured(),
    wechatOaDemo: wechatOaDemoEnabled(),
    sms: smsConfigured(),
    smsDemo: smsDemoEnabled(),
    oaName: process.env.HELLO_WECHAT_OA_NAME?.trim() || "阿J先生",
    icpNumber: process.env.HELLO_ICP_NUMBER?.trim() || undefined,
    filingNumber: process.env.HELLO_AI_FILING_NUMBER?.trim() || undefined,
  };
}

export function authHmac(secret: string, scope: string, value: string) {
  return createHmac("sha256", `${scope}:${secret}`).update(value).digest("hex");
}

export function maskPhone(phone: string) {
  return `${phone.slice(0, 3)}****${phone.slice(7)}`;
}

export function readCookie(request: Request, name: string) {
  return request.headers
    .get("cookie")
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}

export function webCookieHeader(token: string, maxAge = 2_592_000) {
  const secure = (process.env.HELLO_ORIGIN || "").startsWith("https:")
    ? "; Secure"
    : "";
  return `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
}

export function tempCookieHeader(name: string, value: string, maxAge = 300) {
  const secure = (process.env.HELLO_ORIGIN || "").startsWith("https:")
    ? "; Secure"
    : "";
  return `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
}

export function appOrigin() {
  return (process.env.HELLO_ORIGIN || "http://127.0.0.1:3310").replace(/\/$/, "");
}
