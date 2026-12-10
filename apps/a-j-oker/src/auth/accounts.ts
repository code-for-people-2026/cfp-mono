import { randomUUID } from "node:crypto";
import type { Payload, PayloadRequest } from "payload";
import type { AccountBindings, AuthProvider } from "@cfp/a-j-oker-contracts";
import { AppError } from "../domain/contracts";
import { withAgeLock } from "../age/lock";
import { ageNotice } from "../age/policy";
import { generatedProfile, loginProfileSchema, saveAccountProfile } from "../profile/service";
import { authHmac } from "./config";

export type IdentityInput = {
  provider: AuthProvider;
  subjectKey: string;
  unionIdKey?: string;
  displayHint?: string;
  noticeVersion?: string;
  profileInput?: unknown;
};

export function subjectHash(secret: string, provider: AuthProvider, key: string) {
  return authHmac(secret, `auth-identity:${provider}`, key);
}

export async function findIdentitiesByOwner(
  payload: Payload,
  owner: string,
  req?: PayloadRequest,
) {
  const rows = await payload.find({
    collection: "auth-identities",
    overrideAccess: true,
    req,
    limit: 20,
    where: { owner: { equals: owner } },
  });
  return rows.docs;
}

export async function hasVerifiedAccount(
  payload: Payload,
  owner: string,
  req?: PayloadRequest,
) {
  const [modern, legacy] = await Promise.all([
    payload.count({
      collection: "auth-identities",
      overrideAccess: true,
      req,
      where: { owner: { equals: owner } },
    }),
    payload.count({
      collection: "wechat-identities",
      overrideAccess: true,
      req,
      where: { owner: { equals: owner } },
    }),
  ]);
  return modern.totalDocs > 0 || legacy.totalDocs > 0;
}

export async function ensureAccountRecord(
  payload: Payload,
  owner: string,
  noticeVersion?: string,
  maskedPhone?: string | null,
) {
  const existing = (
    await payload.find({
      collection: "accounts",
      overrideAccess: true,
      limit: 1,
      where: { owner: { equals: owner } },
    })
  ).docs[0];
  if (existing) {
    if (
      (noticeVersion && existing.noticeVersion !== noticeVersion) ||
      (maskedPhone !== undefined && existing.maskedPhone !== maskedPhone)
    ) {
      return payload.update({
        collection: "accounts",
        id: existing.id,
        overrideAccess: true,
        data: {
          ...(noticeVersion
            ? { noticeVersion, consentedAt: new Date().toISOString() }
            : {}),
          ...(maskedPhone !== undefined ? { maskedPhone } : {}),
        },
      });
    }
    return existing;
  }
  const legacy = (
    await payload.find({
      collection: "wechat-identities",
      overrideAccess: true,
      limit: 1,
      where: { owner: { equals: owner } },
    })
  ).docs[0];
  return payload.create({
    collection: "accounts",
    overrideAccess: true,
    data: {
      owner,
      profile: legacy?.profile ?? generatedProfile(owner),
      noticeVersion: noticeVersion || legacy?.noticeVersion || ageNotice().version,
      consentedAt: new Date().toISOString(),
      ...(maskedPhone ? { maskedPhone } : {}),
    },
  });
}

export async function resolveOrCreateAccount(
  payload: Payload,
  input: IdentityInput,
): Promise<{ owner: string; history: "restored" | "new"; subjectKeyHash: string }> {
  const primaryHash = subjectHash(payload.secret, input.provider, input.subjectKey);
  const unionHash = input.unionIdKey
    ? subjectHash(payload.secret, "wechat_unionid", input.unionIdKey)
    : undefined;
  const lockKey = unionHash ? `auth:${unionHash}` : `auth:${primaryHash}`;
  const parsedProfile = input.profileInput
    ? loginProfileSchema.parse(input.profileInput)
    : undefined;

  return withAgeLock(payload, lockKey, async (assertLease) => {
    const candidates = [
      ...(unionHash ? [unionHash] : []),
      primaryHash,
    ];
    const matched = (
      await payload.find({
        collection: "auth-identities",
        overrideAccess: true,
        limit: 5,
        where: { subjectHash: { in: candidates } },
      })
    ).docs;

    const existingOwner = matched[0]?.owner ? String(matched[0].owner) : undefined;
    const now = new Date().toISOString();

    if (existingOwner) {
      await assertLease();
      const hasPrimary = matched.some((row) => row.subjectHash === primaryHash);
      if (!hasPrimary) {
        await payload.create({
          collection: "auth-identities",
          overrideAccess: true,
          data: {
            owner: existingOwner,
            provider: input.provider,
            subjectHash: primaryHash,
            displayHint: input.displayHint || null,
            verifiedAt: now,
          },
        });
      }
      if (unionHash && !matched.some((row) => row.subjectHash === unionHash)) {
        await payload.create({
          collection: "auth-identities",
          overrideAccess: true,
          data: {
            owner: existingOwner,
            provider: "wechat_unionid",
            subjectHash: unionHash,
            displayHint: input.displayHint || null,
            verifiedAt: now,
          },
        });
      }
      const account = await ensureAccountRecord(
        payload,
        existingOwner,
        input.noticeVersion,
        input.provider === "phone" ? input.displayHint || null : undefined,
      );
      if (parsedProfile && (parsedProfile.nickname || parsedProfile.avatarBase64)) {
        await saveAccountProfile(payload, account, parsedProfile, undefined, assertLease);
      }
      return { owner: existingOwner, history: "restored", subjectKeyHash: primaryHash };
    }

    const owner = randomUUID();
    await assertLease();
    const account = await ensureAccountRecord(
      payload,
      owner,
      input.noticeVersion,
      input.provider === "phone" ? input.displayHint || null : undefined,
    );
    await payload.create({
      collection: "auth-identities",
      overrideAccess: true,
      data: {
        owner,
        provider: input.provider,
        subjectHash: primaryHash,
        displayHint: input.displayHint || null,
        verifiedAt: now,
      },
    });
    if (unionHash) {
      await payload.create({
        collection: "auth-identities",
        overrideAccess: true,
        data: {
          owner,
          provider: "wechat_unionid",
          subjectHash: unionHash,
          displayHint: input.displayHint || null,
          verifiedAt: now,
        },
      });
    }
    if (parsedProfile && (parsedProfile.nickname || parsedProfile.avatarBase64)) {
      await saveAccountProfile(payload, account, parsedProfile, undefined, assertLease);
    }
    return { owner, history: "new", subjectKeyHash: primaryHash };
  });
}

export async function bindIdentityToOwner(
  payload: Payload,
  owner: string,
  input: IdentityInput,
) {
  const primaryHash = subjectHash(payload.secret, input.provider, input.subjectKey);
  const unionHash = input.unionIdKey
    ? subjectHash(payload.secret, "wechat_unionid", input.unionIdKey)
    : undefined;
  const lockKey = `bind:${primaryHash}`;

  return withAgeLock(payload, lockKey, async (assertLease) => {
    const candidates = [...(unionHash ? [unionHash] : []), primaryHash];
    const existing = (
      await payload.find({
        collection: "auth-identities",
        overrideAccess: true,
        limit: 5,
        where: { subjectHash: { in: candidates } },
      })
    ).docs;

    const foreign = existing.find((row) => String(row.owner) !== owner);
    if (foreign) {
      throw new AppError(
        409,
        input.provider === "phone"
          ? "该手机号已关联另一个阿 J 账号；为保护隐私与年龄核验边界，不会自动合并历史，请切换登录或先注销原账号"
          : "该微信账号已关联另一个阿 J 账号；为保护隐私与年龄核验边界，不会自动合并历史，请切换登录或先注销原账号",
      );
    }

    const now = new Date().toISOString();
    await assertLease();
    if (!existing.some((row) => row.subjectHash === primaryHash)) {
      await payload.create({
        collection: "auth-identities",
        overrideAccess: true,
        data: {
          owner,
          provider: input.provider,
          subjectHash: primaryHash,
          displayHint: input.displayHint || null,
          verifiedAt: now,
        },
      });
    }
    if (unionHash && !existing.some((row) => row.subjectHash === unionHash)) {
      await payload.create({
        collection: "auth-identities",
        overrideAccess: true,
        data: {
          owner,
          provider: "wechat_unionid",
          subjectHash: unionHash,
          displayHint: input.displayHint || null,
          verifiedAt: now,
        },
      });
    }
    await ensureAccountRecord(
      payload,
      owner,
      undefined,
      input.provider === "phone" ? input.displayHint || null : undefined,
    );
    return getAccountBindings(payload, owner);
  });
}

export async function unbindIdentityFromOwner(
  payload: Payload,
  owner: string,
  target: "phone" | "wechat",
) {
  return withAgeLock(payload, `owner:${owner}`, async () => {
    const age = (
      await payload.find({
        collection: "age-profiles",
        overrideAccess: true,
        limit: 1,
        where: { owner: { equals: owner } },
      })
    ).docs[0];
    if (
      age &&
      (age.state === "minor" ||
        age.state === "needs_review" ||
        age.additionalVerification === "required")
    ) {
      throw new AppError(
        403,
        "当前账号处于未成年保护或年龄复核限制中，暂不支持自助解绑登录方式",
      );
    }

    const bindings = await getAccountBindings(payload, owner);
    if (!bindings.wechatBound || !bindings.phoneBound) {
      throw new AppError(409, "至少需保留一种有效登录方式（微信或手机号），不能全部解绑");
    }

    const providers: AuthProvider[] =
      target === "phone"
        ? ["phone"]
        : ["wechat_oa", "wechat_unionid", "wechat_miniapp"];
    await payload.delete({
      collection: "auth-identities",
      overrideAccess: true,
      where: {
        and: [{ owner: { equals: owner } }, { provider: { in: providers } }],
      },
    });
    if (target === "phone") {
      await ensureAccountRecord(payload, owner, undefined, null);
    }
    return getAccountBindings(payload, owner);
  });
}

export async function getAccountBindings(
  payload: Payload,
  owner: string,
): Promise<AccountBindings> {
  const [identities, account, age] = await Promise.all([
    findIdentitiesByOwner(payload, owner),
    payload
      .find({
        collection: "accounts",
        overrideAccess: true,
        limit: 1,
        where: { owner: { equals: owner } },
      })
      .then((res) => res.docs[0]),
    payload
      .find({
        collection: "age-profiles",
        overrideAccess: true,
        limit: 1,
        where: { owner: { equals: owner } },
      })
      .then((res) => res.docs[0]),
  ]);

  const wechatBound = identities.some((row) =>
    ["wechat_oa", "wechat_unionid", "wechat_miniapp"].includes(row.provider),
  );
  const phoneRow = identities.find((row) => row.provider === "phone");
  const phoneBound = Boolean(phoneRow);
  const restricted = Boolean(
    age &&
      (age.state === "minor" ||
        age.state === "needs_review" ||
        age.additionalVerification === "required"),
  );

  return {
    loggedIn: identities.length > 0,
    identities: identities.map((row) => ({
      provider: row.provider,
      displayHint: row.displayHint || null,
      verifiedAt: row.verifiedAt || null,
    })),
    maskedPhone: account?.maskedPhone || phoneRow?.displayHint || null,
    wechatBound,
    phoneBound,
    canUnbind: wechatBound && phoneBound && !restricted,
  };
}
