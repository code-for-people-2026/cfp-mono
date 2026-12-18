import type { Access, CollectionConfig } from "payload";
import { isAdministrator } from "../operations/policy";

const adminOnly: Access = ({ req }) => isAdministrator(req.user);
const internalOnly = {
  read: () => false,
  create: () => false,
  update: () => false,
  delete: () => false,
};

export const billingCollections: CollectionConfig[] = [
  {
    slug: "credit-accounts",
    labels: { singular: "用户额度账户", plural: "用户额度账户" },
    lockDocuments: false,
    admin: {
      group: "计费与额度",
      useAsTitle: "owner",
      defaultColumns: ["owner", "balance", "totalRecharged", "totalDonated", "totalSpent"],
    },
    access: {
      read: adminOnly,
      create: () => false,
      update: () => false,
      delete: () => false,
    },
    fields: [
      { name: "owner", type: "text", required: true, unique: true },
      { name: "balance", type: "number", required: true, defaultValue: 0, min: 0 },
      { name: "totalRecharged", type: "number", required: true, defaultValue: 0, min: 0 },
      { name: "totalDonated", type: "number", required: true, defaultValue: 0, min: 0 },
      { name: "totalSpent", type: "number", required: true, defaultValue: 0, min: 0 },
    ],
  },
  {
    slug: "credit-ledger",
    labels: { singular: "额度流水", plural: "额度流水" },
    lockDocuments: false,
    defaultSort: "-createdAt",
    admin: {
      group: "计费与额度",
      defaultColumns: ["owner", "kind", "source", "delta", "balanceAfter", "createdAt"],
    },
    access: {
      read: adminOnly,
      create: () => false,
      update: () => false,
      delete: () => false,
    },
    fields: [
      { name: "owner", type: "text", required: true, index: true },
      {
        name: "kind",
        type: "select",
        options: [
          "recharge",
          "redemption",
          "usage_chat",
          "usage_compact",
          "usage_image",
          "donation_out",
          "refund",
        ],
        required: true,
      },
      {
        name: "source",
        type: "select",
        options: ["personal", "public_pool"],
        required: true,
      },
      { name: "delta", type: "number", required: true },
      { name: "balanceAfter", type: "number", required: true, min: 0 },
      { name: "reference", type: "text", index: true },
      { name: "note", type: "text" },
    ],
  },
  {
    slug: "public-credit-pools",
    labels: { singular: "全站每日公共额度池", plural: "全站每日公共额度池" },
    lockDocuments: false,
    defaultSort: "-day",
    admin: {
      group: "计费与额度",
      useAsTitle: "day",
      defaultColumns: ["day", "baseCredits", "donatedCredits", "usedCredits"],
    },
    access: {
      read: adminOnly,
      create: () => false,
      update: () => false,
      delete: () => false,
    },
    fields: [
      { name: "day", type: "text", required: true, unique: true },
      { name: "baseCredits", type: "number", required: true, min: 0 },
      { name: "donatedCredits", type: "number", required: true, defaultValue: 0, min: 0 },
      { name: "usedCredits", type: "number", required: true, defaultValue: 0, min: 0 },
    ],
  },
  {
    slug: "recharge-orders",
    labels: { singular: "充值订单", plural: "充值订单" },
    lockDocuments: false,
    defaultSort: "-createdAt",
    admin: {
      group: "计费与额度",
      useAsTitle: "orderNo",
      defaultColumns: ["orderNo", "owner", "credits", "amountFen", "provider", "status", "createdAt"],
    },
    access: {
      read: adminOnly,
      create: () => false,
      update: () => false,
      delete: () => false,
    },
    fields: [
      { name: "orderNo", type: "text", required: true, unique: true },
      { name: "owner", type: "text", required: true, index: true },
      { name: "packageId", type: "text", required: true },
      { name: "amountFen", type: "number", required: true, min: 1 },
      { name: "credits", type: "number", required: true, min: 1 },
      {
        name: "provider",
        type: "select",
        options: ["manual", "redemption", "wechat_pay", "alipay"],
        required: true,
      },
      {
        name: "status",
        type: "select",
        options: ["pending", "paid", "cancelled", "expired"],
        required: true,
        defaultValue: "pending",
      },
      { name: "providerTradeNo", type: "text" },
      { name: "paidAt", type: "date" },
      { name: "expiresAt", type: "date" },
    ],
  },
  {
    slug: "redemption-codes",
    labels: { singular: "额度兑换码", plural: "额度兑换码" },
    lockDocuments: false,
    defaultSort: "-createdAt",
    admin: {
      group: "计费与额度",
      useAsTitle: "code",
      defaultColumns: ["code", "credits", "status", "redeemedBy", "redeemedAt"],
      description: "由管理员创建并发放给用户的额度兑换码；用户核销后自动转为个人付费额度。",
    },
    access: {
      read: adminOnly,
      create: adminOnly,
      update: adminOnly,
      delete: () => false,
    },
    fields: [
      { name: "code", type: "text", required: true, unique: true },
      { name: "credits", type: "number", required: true, min: 1 },
      {
        name: "status",
        type: "select",
        options: ["active", "redeemed", "disabled"],
        required: true,
        defaultValue: "active",
      },
      { name: "redeemedBy", type: "text", admin: { readOnly: true } },
      { name: "redeemedAt", type: "date", admin: { readOnly: true } },
      { name: "expiresAt", type: "date" },
      { name: "note", type: "text" },
    ],
  },
  {
    slug: "wechat-oa-tokens",
    labels: { singular: "公众号令牌缓存", plural: "公众号令牌缓存" },
    lockDocuments: false,
    admin: { hidden: true },
    access: internalOnly,
    fields: [
      { name: "appId", type: "text", required: true, unique: true },
      { name: "accessToken", type: "text", required: true },
      { name: "expiresAt", type: "date", required: true },
    ],
  },
];
