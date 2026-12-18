import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyWechatOaSignature } from "./wechat-oa";
import { maskPhone } from "./config";

describe("wechat-oa signature & auth helpers", () => {
  it("verifies valid WeChat OA SHA-1 signature and rejects tampered ones", () => {
    const token = "aj_test_token_123";
    const timestamp = "1733817600";
    const nonce = "987654";
    const signature = createHash("sha1")
      .update([token, timestamp, nonce].sort().join(""))
      .digest("hex");

    expect(
      verifyWechatOaSignature({ signature, timestamp, nonce, token }),
    ).toBe(true);
    expect(
      verifyWechatOaSignature({
        signature: "0".repeat(40),
        timestamp,
        nonce,
        token,
      }),
    ).toBe(false);
    expect(
      verifyWechatOaSignature({ signature, timestamp, nonce, token: "" }),
    ).toBe(false);
  });

  it("masks mainland China phone numbers cleanly", () => {
    expect(maskPhone("13812345678")).toBe("138****5678");
  });
});
