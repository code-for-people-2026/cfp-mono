import type { CollectionConfig } from "payload";

const internalOnly = {
  read: () => false,
  create: () => false,
  update: () => false,
  delete: () => false,
};

export const authCollections: CollectionConfig[] = [
  {
    slug: "accounts",
    labels: { singular: "用户账号", plural: "用户账号" },
    lockDocuments: false,
    admin: { hidden: true },
    access: internalOnly,
    fields: [
      { name: "owner", type: "text", required: true, unique: true },
      { name: "maskedPhone", type: "text" },
      { name: "noticeVersion", type: "text" },
      { name: "consentedAt", type: "date" },
      { name: "profile", type: "json" },
    ],
  },
  {
    slug: "auth-identities",
    labels: { singular: "登录身份凭据", plural: "登录身份凭据" },
    lockDocuments: false,
    admin: { hidden: true },
    access: internalOnly,
    fields: [
      { name: "owner", type: "text", required: true, index: true },
      {
        name: "provider",
        type: "select",
        options: ["wechat_oa", "wechat_unionid", "wechat_miniapp", "phone"],
        required: true,
      },
      { name: "subjectHash", type: "text", required: true, unique: true },
      { name: "displayHint", type: "text" },
      { name: "verifiedAt", type: "date" },
    ],
  },
  {
    slug: "auth-challenges",
    labels: { singular: "登录挑战", plural: "登录挑战" },
    lockDocuments: false,
    admin: { hidden: true },
    access: internalOnly,
    fields: [
      {
        name: "kind",
        type: "select",
        options: ["sms_login", "sms_bind", "wechat_qr", "wechat_oa_state"],
        required: true,
      },
      { name: "challengeKey", type: "text", required: true, unique: true },
      { name: "secretHash", type: "text" },
      { name: "owner", type: "text", index: true },
      {
        name: "status",
        type: "select",
        options: ["pending", "confirmed", "consumed", "expired"],
        required: true,
        defaultValue: "pending",
      },
      { name: "attempts", type: "number", defaultValue: 0, min: 0 },
      { name: "payload", type: "json" },
      { name: "expiresAt", type: "date", required: true },
    ],
  },
];
