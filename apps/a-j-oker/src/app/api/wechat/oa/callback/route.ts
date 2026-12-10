import { cms } from "../../../../../cms/client";
import {
  handleWechatOaCallbackGet,
  handleWechatOaCallbackPost,
} from "../../../../../auth/wechat-oa";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return handleWechatOaCallbackGet(request);
}

export async function POST(request: Request) {
  const payload = await cms();
  return handleWechatOaCallbackPost(payload, request);
}
