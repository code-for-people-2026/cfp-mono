import { z } from "zod";
import { cms } from "../../../../../../../cms/client";
import { isAdministrator } from "../../../../../../../operations/policy";
import { confirmRechargeOrder } from "../../../../../../../billing/service";
import { AppError } from "../../../../../../../domain/contracts";
import { failure, readJson } from "../../../../../../../server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ orderNo: string }> };

export async function POST(request: Request, context: Context) {
  try {
    const payload = await cms();
    const { user } = await payload.auth({ headers: request.headers });
    if (!isAdministrator(user)) {
      throw new AppError(403, "仅系统管理员可确认充值订单入账");
    }
    const { orderNo } = await context.params;
    const rawBody = request.headers.get("content-length") === "0" ? {} : await readJson(request, 2048).catch(() => ({}));
    const body = z
      .object({ providerTradeNo: z.string().trim().max(128).optional() })
      .parse(rawBody);
    const result = await confirmRechargeOrder(
      payload,
      orderNo,
      body.providerTradeNo,
    );
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return failure(error);
  }
}
