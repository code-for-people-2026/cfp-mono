import { useEffect, useState } from "react";
import { Input, Text, View } from "@tarojs/components";
import type {
  AccountBindings,
  BillingStatus,
  PublicPoolStatus,
  RechargeOrder,
} from "@cfp/a-j-oker-contracts";
import * as api from "../../chat/api";
import { PageButton, SettingsPage } from "../../chat/settings-page";

const ledgerLabels: Record<string, string> = {
  recharge: "充值到账",
  redemption: "兑换码入账",
  usage_chat: "对话用量",
  usage_compact: "压缩上下文",
  usage_image: "图片生成",
  donation_out: "公益捐赠",
  refund: "预扣退回",
};

export default function BillingPage() {
  const [pool, setPool] = useState<PublicPoolStatus>();
  const [billing, setBilling] = useState<BillingStatus>();
  const [bindings, setBindings] = useState<AccountBindings>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [redeemCode, setRedeemCode] = useState("");
  const [donateAmount, setDonateAmount] = useState("");
  const [donateNote, setDonateNote] = useState("");
  const [latestOrder, setLatestOrder] = useState<RechargeOrder | null>(null);
  const [bindPhone, setBindPhone] = useState("");
  const [bindSmsCode, setBindSmsCode] = useState("");
  const [bindCooldown, setBindCooldown] = useState(0);
  const h5 = process.env.TARO_ENV === "h5";

  async function refresh() {
    setLoading(true);
    setError("");
    try {
      const publicPool = await api.getPublicPool();
      setPool(publicPool);
      try {
        await api.establishIdentity();
        const [nextBilling, nextBindings] = await Promise.all([
          api.getBillingStatus(),
          api.getAccountBindings(),
        ]);
        setBilling(nextBilling);
        setPool(nextBilling.publicPool);
        setBindings(nextBindings);
      } catch {
        setBilling(undefined);
        setBindings(undefined);
      }
    } catch (value) {
      setError(value instanceof Error ? value.message : "暂时无法读取额度状态");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  useEffect(() => {
    if (bindCooldown <= 0) return;
    const timer = setInterval(
      () => setBindCooldown((v) => Math.max(0, v - 1)),
      1000,
    );
    return () => clearInterval(timer);
  }, [bindCooldown]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (value) {
      setError(value instanceof Error ? value.message : "操作未完成，请重试");
    } finally {
      setBusy(false);
    }
  }

  const poolPercent =
    pool && pool.totalCredits > 0
      ? Math.max(0, Math.min(100, Math.round((pool.remainingCredits / pool.totalCredits) * 100)))
      : 0;

  return (
    <SettingsPage title="额度、充值与捐赠" back>
      <Text className="page-intro">
        公开透明的全站公共额度池与个人按量计费账户。付费用户剩余额度可随时捐赠给今日公共池。
      </Text>
      {loading && <Text className="page-caption">正在读取额度信息…</Text>}
      {message && <Text className="page-result" selectable>{message}</Text>}
      {error && <Text className="page-result page-error">{error}</Text>}

      {pool && (
        <>
          <Text className="page-section-title">今日全站公共额度池（{pool.day}）</Text>
          <View className="page-card page-card-padded">
            <Text className="page-heading">
              剩余 {pool.remainingCredits.toLocaleString()} / {pool.totalCredits.toLocaleString()} 点（{poolPercent}%）
            </Text>
            <View className="pool-bar">
              <View className="pool-bar-fill" style={{ width: `${poolPercent}%` }} />
            </View>
            <Text className="page-caption">
              平台基础额度 {pool.baseCredits.toLocaleString()} 点 · 今日付费用户公益捐赠 +{pool.donatedCredits.toLocaleString()} 点 · 已使用 {pool.usedCredits.toLocaleString()} 点
            </Text>
            <Text className="page-caption">
              免费用户规则：使用公共池额度，同一时间最多进行 {pool.freeLimits.maxConcurrentChats} 个对话，每日最多压缩上下文 {pool.freeLimits.dailyCompactions} 次。
            </Text>
            <Text className="page-caption">
              参考扣点：每轮对话最低 {pool.pricing.chatMin} 点（按实际 Token 折算，预扣 {pool.pricing.chatReserve} 点多退少补）· 压缩上下文 {pool.pricing.compact} 点 · 生成图片 {pool.pricing.image} 点。
            </Text>
          </View>
        </>
      )}

      {billing ? (
        <>
          <Text className="page-section-title">我的个人额度账户</Text>
          <View className="page-card page-card-padded">
            <Text className="page-heading">
              {billing.tier === "paid" ? "付费用户（个人额度）" : "免费用户（公共池）"} · 余额 {billing.balance.toLocaleString()} 点
            </Text>
            <Text className="page-caption">
              累计充值 {billing.totalRecharged.toLocaleString()} 点 · 累计消耗 {billing.totalSpent.toLocaleString()} 点 · 累计公益捐赠 {billing.totalDonated.toLocaleString()} 点
            </Text>
            {billing.tier === "free" && (
              <Text className="page-caption">
                今日免费上下文压缩已用 {billing.freeCompactionsUsedToday} / {billing.freeCompactionsLimitToday} 次。充值后即可使用个人额度并解锁多对话并发。
              </Text>
            )}
          </View>

          <Text className="page-section-title">充值套餐</Text>
          <View className="page-card page-card-padded">
            {billing.packages.map((pkg) => (
              <View key={pkg.id} className="billing-package-row">
                <View className="billing-package-copy">
                  <Text className="page-heading">
                    {pkg.name} · ¥{(pkg.amountFen / 100).toFixed(0)}（{pkg.credits.toLocaleString()} 点）
                  </Text>
                  <Text className="page-caption">{pkg.description}</Text>
                </View>
                <PageButton
                  className="page-secondary"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const order = await api.createRechargeOrder(pkg.id, "manual");
                      setLatestOrder(order);
                      setMessage(order.instructions || `订单 ${order.orderNo} 已创建`);
                      await refresh();
                    })
                  }
                >
                  下单
                </PageButton>
              </View>
            ))}
            {latestOrder && (
              <Text className="page-result" selectable>
                最新订单：{latestOrder.orderNo}（¥{(latestOrder.amountFen / 100).toFixed(2)} / {latestOrder.credits} 点）
              </Text>
            )}
          </View>

          <Text className="page-section-title">兑换码入账</Text>
          <View className="page-card page-card-padded">
            <Input
              className="page-input"
              value={redeemCode}
              disabled={busy}
              placeholder="输入管理员发放的额度兑换码"
              maxlength={64}
              onInput={(event) => setRedeemCode(event.detail.value)}
            />
            <PageButton
              className="page-primary"
              disabled={busy || redeemCode.trim().length < 4}
              onClick={() =>
                void run(async () => {
                  const next = await api.redeemCreditCode(redeemCode.trim());
                  setBilling(next);
                  setPool(next.publicPool);
                  setRedeemCode("");
                  setMessage(`兑换成功！当前个人余额 ${next.balance.toLocaleString()} 点。`);
                })
              }
            >
              立即核销兑换码
            </PageButton>
          </View>

          <Text className="page-section-title">捐赠剩余额度给今日公共池</Text>
          <View className="page-card page-card-padded">
            <Text className="page-copy">
              如果你有用不完的个人付费额度，可以捐赠给今日全站公共池，让更多免费用户继续使用阿 J 先生。
            </Text>
            <View className="billing-quick-row">
              {[100, 500].map((val) => (
                <PageButton
                  key={val}
                  className="page-secondary"
                  disabled={busy || billing.balance < val}
                  onClick={() => setDonateAmount(String(val))}
                >
                  捐 {val} 点
                </PageButton>
              ))}
              <PageButton
                className="page-secondary"
                disabled={busy || billing.balance <= 0}
                onClick={() => setDonateAmount(String(billing.balance))}
              >
                捐全部剩余
              </PageButton>
            </View>
            <Input
              className="page-input"
              type="number"
              value={donateAmount}
              disabled={busy || billing.balance <= 0}
              placeholder="输入捐赠点数（正整数）"
              onInput={(event) => setDonateAmount(event.detail.value)}
            />
            <Input
              className="page-input"
              value={donateNote}
              disabled={busy || billing.balance <= 0}
              placeholder="可选留言（如：祝大家今天顺利）"
              maxlength={80}
              onInput={(event) => setDonateNote(event.detail.value)}
            />
            <PageButton
              className="page-primary"
              disabled={
                busy ||
                billing.balance <= 0 ||
                !/^\d+$/.test(donateAmount.trim()) ||
                Number(donateAmount) <= 0 ||
                Number(donateAmount) > billing.balance
              }
              onClick={() =>
                void run(async () => {
                  const amount = Number(donateAmount.trim());
                  const next = await api.donateCredits(amount, donateNote);
                  setBilling(next);
                  setPool(next.publicPool);
                  setDonateAmount("");
                  setDonateNote("");
                  setMessage(`感谢你的互助捐赠！已向今日公共额度池注入 ${amount.toLocaleString()} 点。`);
                })
              }
            >
              确认捐赠
            </PageButton>
          </View>

          {h5 && bindings && (
            <>
              <Text className="page-section-title">账号与登录方式绑定</Text>
              <View className="page-card page-card-padded">
                <Text className="page-copy">
                  微信服务号：{bindings.wechatBound ? "已绑定" : "未绑定"} · 手机号：{bindings.phoneBound ? bindings.maskedPhone || "已绑定" : "未绑定（不强制）"}
                </Text>
                {!bindings.phoneBound && (
                  <>
                    <Input
                      className="page-input"
                      type="number"
                      maxlength={11}
                      value={bindPhone}
                      disabled={busy}
                      placeholder="可选绑定：输入 11 位手机号"
                      onInput={(event) => setBindPhone(event.detail.value)}
                    />
                    <View className="billing-quick-row">
                      <Input
                        className="page-input"
                        type="number"
                        maxlength={6}
                        value={bindSmsCode}
                        disabled={busy}
                        placeholder="6 位验证码"
                        onInput={(event) => setBindSmsCode(event.detail.value)}
                      />
                      <PageButton
                        className="page-secondary"
                        disabled={busy || bindCooldown > 0 || !/^1[3-9]\d{9}$/.test(bindPhone.trim())}
                        onClick={() =>
                          void run(async () => {
                            const res = await api.sendSmsCode(bindPhone.trim(), "bind");
                            setBindCooldown(res.cooldownSeconds);
                            setMessage(
                              res.demoCode
                                ? `本地测试绑定验证码：${res.demoCode}`
                                : "绑定验证码已发送，请查收短信",
                            );
                          })
                        }
                      >
                        {bindCooldown > 0 ? `${bindCooldown}s` : "发验证码"}
                      </PageButton>
                    </View>
                    <PageButton
                      className="page-secondary"
                      disabled={
                        busy ||
                        !/^1[3-9]\d{9}$/.test(bindPhone.trim()) ||
                        !/^\d{6}$/.test(bindSmsCode.trim())
                      }
                      onClick={() =>
                        void run(async () => {
                          const next = await api.bindPhoneWithSms(
                            bindPhone.trim(),
                            bindSmsCode.trim(),
                          );
                          setBindings(next);
                          setBindPhone("");
                          setBindSmsCode("");
                          setMessage("手机号绑定成功，今后可用微信或手机号登录同一账号。");
                        })
                      }
                    >
                      确认绑定手机号
                    </PageButton>
                  </>
                )}
                {!bindings.wechatBound && api.isWechatBrowser() && (
                  <PageButton
                    className="page-secondary"
                    disabled={busy}
                    onClick={() => api.startWechatOaLogin("bind")}
                  >
                    绑定当前微信账号
                  </PageButton>
                )}
                {bindings.canUnbind && (
                  <View className="billing-quick-row">
                    <PageButton
                      className="page-secondary"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          setBindings(await api.unbindAccount("phone"));
                          setMessage("已解绑手机号，仍可通过微信登录。");
                        })
                      }
                    >
                      解绑手机号
                    </PageButton>
                  </View>
                )}
              </View>
            </>
          )}

          {billing.recentLedger.length > 0 && (
            <>
              <Text className="page-section-title">最近额度流水</Text>
              <View className="page-card page-card-padded">
                {billing.recentLedger.slice(0, 10).map((item) => (
                  <View key={item.id} className="billing-ledger-row">
                    <Text className="page-copy">
                      {ledgerLabels[item.kind] || item.kind}（{item.source === "personal" ? "个人" : "公共池"}）
                    </Text>
                    <Text className="page-caption">
                      {item.delta > 0 ? `+${item.delta}` : item.delta} 点 · {item.createdAt.slice(0, 16).replace("T", " ")}
                    </Text>
                  </View>
                ))}
              </View>
            </>
          )}
        </>
      ) : (
        !loading && (
          <Text className="page-caption">
            登录后可查看个人额度、充值/核销兑换码、捐赠额度及管理登录方式。
          </Text>
        )
      )}
    </SettingsPage>
  );
}
