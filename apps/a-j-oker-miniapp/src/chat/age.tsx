import type { UserProfile, WechatQrCreateResult } from "@cfp/a-j-oker-contracts";
import { AccountAvatar, AccountProfile } from "./profile";
import { randomNickname } from "./nickname";
import { useEffect, useRef, useState } from "react";
import { Button as TaroButton, type ButtonProps, Checkbox, CheckboxGroup, Image, Input, Label, Picker, ScrollView, Text, View } from "@tarojs/components";
import { ageStateText, type AgeDeclaration, type AgeStatus } from "@cfp/a-j-oker-contracts";
import { ageGateStep, declarationForBirthday, isValidChineseIdCard, todayInChina } from "./age-onboarding";
import * as api from "./api";
import "./age.css";

function Button(props: ButtonProps) {
  return <TaroButton {...props} disabled={props.disabled || undefined} className={`control ${props.className || ""}${props.disabled ? " age-disabled" : ""}`} />;
}
type Detail = "login" | "birthday" | "verification";
const detailTitle: Record<Detail, string> = { login: "登录与使用说明", birthday: "为什么需要生日？", verification: "年龄核验说明" };

export function AgeGate({ profile, avatarSource, status, loadingError, privacyReady, onChange, onRefresh, onLogin, onPrivacy, onHelp, onClose }: {
  profile?: UserProfile; avatarSource?: string;
  status?: AgeStatus; loadingError?: string; privacyReady: boolean; onChange: (status: AgeStatus) => void;
  onRefresh: () => Promise<void>; onLogin: () => Promise<void>; onPrivacy: () => void; onHelp: () => void; onClose: () => void;
}) {
  const [nickname, setNickname] = useState(() => randomNickname());
  const [nicknameFocused, setNicknameFocused] = useState(false);
  const [avatarPath, setAvatarPath] = useState("");
  const [migrate, setMigrate] = useState(false);
  const [consent, setConsent] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const [reviewVerification, setReviewVerification] = useState(false);
  const [birthday, setBirthday] = useState("");
  const [declaration, setDeclaration] = useState<AgeDeclaration>();
  const [name, setName] = useState("");
  const [idCard, setIdCard] = useState("");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [webMethod, setWebMethod] = useState<"wechat" | "sms">("wechat");
  const [phone, setPhone] = useState("");
  const [smsCode, setSmsCode] = useState("");
  const [smsCooldown, setSmsCooldown] = useState(0);
  const [smsDemoHint, setSmsDemoHint] = useState("");
  const [qr, setQr] = useState<WechatQrCreateResult | null>(null);
  const [qrStatus, setQrStatus] = useState<"idle" | "loading" | "pending" | "confirmed" | "expired">("idle");
  const inFlight = useRef(false);
  const native = process.env.TARO_ENV === "weapp";
  const inWechat = !native && api.isWechatBrowser();
  const wechatOaAvailable = Boolean(status?.configuration.wechatOa || status?.configuration.wechatOaDemo);
  const smsAvailable = Boolean(status?.configuration.sms || status?.configuration.smsDemo);
  const baseStep = ageGateStep(status, declaration);
  const reviewVerificationEligible = status?.review?.state === "approved" && !!status.actions?.startReverification && !status.allowed;
  const step = (correcting || (reviewVerification && reviewVerificationEligible)) && baseStep !== "pending" ? "verify" : baseStep;
  const manualDecision = status?.review?.manualDecision === true;
  const effectiveManualRestore = manualDecision && status?.state === "adult" && status.allowed;
  const canCorrect = status?.loggedIn && !status.assurance && status.additionalVerification !== "required" && !manualDecision;
  const providerName = status?.configuration.providerName === "aliyun" ? "阿里云" : "腾讯云";
  const birthdayDeclaration = declarationForBirthday(birthday);

  useEffect(() => {
    if (!reviewVerification || reviewVerificationEligible) return;
    setReviewVerification(false); setName(""); setIdCard(""); setConsent(false); setMessage("");
  }, [reviewVerification, reviewVerificationEligible]);

  useEffect(() => {
    if (smsCooldown <= 0) return;
    const timer = setInterval(() => setSmsCooldown((v) => Math.max(0, v - 1)), 1000);
    return () => clearInterval(timer);
  }, [smsCooldown]);

  useEffect(() => {
    if (native || step !== "login") return;
    if (!wechatOaAvailable && smsAvailable && webMethod === "wechat") {
      setWebMethod("sms");
    }
  }, [native, step, wechatOaAvailable, smsAvailable, webMethod]);

  async function loadQr() {
    setQrStatus("loading");
    setMessage("");
    try {
      const created = await api.createWechatQr("login");
      setQr(created);
      setQrStatus("pending");
    } catch (error) {
      setQr(null);
      setQrStatus("expired");
      setMessage(error instanceof Error ? error.message : "二维码加载失败，请重试");
    }
  }

  useEffect(() => {
    if (native || inWechat || step !== "login" || webMethod !== "wechat" || !wechatOaAvailable) return;
    if (!qr && qrStatus === "idle") {
      void loadQr();
    }
  }, [native, inWechat, step, webMethod, wechatOaAvailable, qr, qrStatus]);

  const mountedRef = useRef(true);
  const exchangingTicketRef = useRef<string | null>(null);
  const onLoginRef = useRef(onLogin);
  onLoginRef.current = onLogin;
  const noticeVersionRef = useRef(status?.notice.version);
  noticeVersionRef.current = status?.notice.version;
  const nicknameRef = useRef(nickname);
  nicknameRef.current = nickname;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (native || inWechat || step !== "login" || webMethod !== "wechat" || !qr || qrStatus !== "pending") return;
    let polling = true;
    const ticket = qr.ticket;
    const timer = setInterval(() => {
      void api.getWechatQrStatus(ticket).then(async (res) => {
        if (!polling || !mountedRef.current) return;
        if (res.status === "expired" || res.status === "consumed") {
          setQrStatus("expired");
          return;
        }
        if (res.status === "confirmed") {
          if (exchangingTicketRef.current === ticket) return;
          exchangingTicketRef.current = ticket;
          polling = false;
          clearInterval(timer);
          setQrStatus("confirmed");
          try {
            await api.exchangeWechatQr({
              ticket,
              noticeVersion: noticeVersionRef.current,
              nickname: nicknameRef.current.trim() || undefined,
            });
            if (!mountedRef.current) return;
            setQr(null);
            setQrStatus("idle");
            await onLoginRef.current();
          } catch (error) {
            if (!mountedRef.current) return;
            setQrStatus("expired");
            setMessage(error instanceof Error ? error.message : "扫码登录未完成，请刷新二维码重试");
          } finally {
            if (exchangingTicketRef.current === ticket) {
              exchangingTicketRef.current = null;
            }
          }
        }
      }).catch(() => undefined);
    }, qr.pollIntervalMs || 2000);
    return () => {
      polling = false;
      clearInterval(timer);
    };
  }, [native, inWechat, step, webMethod, qr, qrStatus]);

  async function sendSms() {
    if (!/^1[3-9]\d{9}$/.test(phone.trim())) {
      setMessage("请输入有效的 11 位中国大陆手机号");
      return;
    }
    const res = await api.sendSmsCode(phone.trim(), "login");
    setSmsCooldown(res.cooldownSeconds);
    setSmsDemoHint(res.demoCode ? `本地测试验证码：${res.demoCode}` : "");
    setMessage(res.demoCode ? `已生成本地测试验证码：${res.demoCode}` : "验证码已发送，请注意查收短信");
  }

  async function submitSmsLogin() {
    if (!status) return;
    await api.loginWithSms({
      phone: phone.trim(),
      code: smsCode.trim(),
      consent: true,
      noticeVersion: status.notice.version,
      nickname: nickname.trim() || undefined,
    });
    setPhone("");
    setSmsCode("");
    setSmsDemoHint("");
    setNickname(randomNickname());
    setDetail(null);
    await onLogin();
  }

  async function act(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setMessage("");
    try { await action(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "暂时没有完成，请再试一次。"); }
    finally { inFlight.current = false; setBusy(false); }
  }
  async function login() {
    if (!status) return;
    await api.loginWechat(migrate, status.notice.version, { nickname, avatarPath });
    setNickname(randomNickname()); setNicknameFocused(false); setAvatarPath("");
    setMigrate(false); setDetail(null); setDeclaration(undefined); setBirthday(""); setName(""); setIdCard(""); setConsent(false); await onLogin();
  }
  async function confirmBirthday() {
    if (!status || !birthdayDeclaration) return;
    // Only the age band leaves this form; a birthday never becomes verified evidence.
    if (birthdayDeclaration !== "adult" || status.configuration.previewOnly) {
      const result = await api.beginAge({ declaration: birthdayDeclaration, noticeVersion: status.notice.version, consent: true });
      onChange(result.status);
    }
    setDeclaration(birthdayDeclaration); setBirthday("");
  }
  async function declareMinor() {
    if (!status) return;
    const result = await api.beginAge({ declaration: "under14", noticeVersion: status.notice.version, consent: true });
    onChange(result.status);
    setDeclaration("under14");
    setName(""); setIdCard(""); setConsent(false);
  }
  async function submit() {
    const selected = declaration || status?.declaration || (status?.configuration.provider && !status.configuration.previewOnly ? "adult" : undefined);
    if (!status || (!selected && !correcting && !reviewVerification) || !consent) return;
    const normalizedId = idCard.trim().toUpperCase();
    try {
      const result = reviewVerification
        ? await api.beginAgeReview({ noticeVersion: status.notice.version, consent: true })
        : await api.beginAge({ declaration: correcting ? "unknown" : selected!, noticeVersion: status.notice.version, consent: true, ...(correcting ? { correction: true } : {}) });
      onChange(result.status);
      if (result.challenge) {
        const verified = await api.submitAge({ challenge: result.challenge, name: name.trim(), idCard: normalizedId });
        onChange(verified);
        if (verified.state === "failed") {
          setMessage(isValidChineseIdCard(normalizedId) ? "姓名与身份证核验未通过，请核对后重试。" : "身份证号码格式、出生日期或校验位不正确，请核对后重试。");
        } else if (["unknown", "unavailable"].includes(verified.state)) {
          setMessage(ageStateText[verified.state] || "身份信息核验未通过，请稍后重试。");
        }
        if (["adult", "minor", "needs_review"].includes(verified.state)) { setCorrecting(false); setReviewVerification(false); setDeclaration(undefined); }
      }
    } finally { setName(""); setIdCard(""); setConsent(false); }
  }
  async function cancel() {
    setBirthday(""); setName(""); setIdCard(""); setConsent(false); setCorrecting(false); setReviewVerification(false);
    if (status?.loggedIn) { try { onChange(await api.cancelAge()); } catch { /* Closing never grants access. */ } }
    onClose();
  }
  const explanation = (kind: Detail, label: string) => <Button className="age-link" onClick={() => setDetail(kind)} disabled={busy}>{label}</Button>;

  return <View className="sheet-overlay age-overlay">
    <View className="sheet-backdrop" />
    <View className={`age-panel${detail ? " age-details-panel" : ""}`} ariaRole="dialog" ariaLabel={detail ? detailTitle[detail] : "开始使用阿J"}>
      {detail ? <>
        <View className="age-details-header"><Text className="age-title">{detailTitle[detail]}</Text><Button className="age-link" onClick={() => setDetail(null)}>返回</Button></View>
        <ScrollView className="age-details-scroll" scrollY>
          {detail === "verification" && status?.loggedIn && <Text className="age-note">当前状态：{ageStateText[status.state]}。{status.expiresAt ? `有效期至 ${status.expiresAt.slice(0, 10)}。` : ""}</Text>}
          {detail === "login" && <>
            <Text className="age-note">微信用于识别你的账号、恢复对话。我们保存账号标识的摘要，不获取手机号。点击“同意并微信登录”表示同意登录所需的身份信息处理。</Text>
            <Text className="age-note">登录后会询问生日，再根据年龄申报引导核验；使用授权可在隐私设置中管理。</Text>
            {!status?.configuration.previewOnly && <CheckboxGroup onChange={(event) => setMigrate(event.detail.value.includes("migrate"))}><Label className="age-choice"><Checkbox value="migrate" checked={migrate} /><Text>保留当前设备的旧记录（可选）</Text></Label></CheckboxGroup>}
            <Text className="age-note">{status?.configuration.previewOnly ? "本预览用于体验登录和年龄确认，不读取或迁移现有聊天。" : "仅首次绑定且能验证旧记录归属时保留；微信已有记录时恢复原账号，不自动合并其他历史。"}</Text>
            {!native && <Text className="age-note">当前为网页预览，请在微信小程序中登录。网页可查看隐私说明和帮助。</Text>}
            {!status?.configuration.wechat && <Text className="age-note">微信登录服务尚未配置，暂时无法完成真实登录。</Text>}
          </>}
          {detail === "birthday" ? <>
            <Text className="age-note">生日用于判断年龄段，帮助我们采取适合你的保护措施。</Text>
            <Text className="age-note">完整生日只在当前页面计算，不上传、不保存，也不发送给模型。后续仅提交和保存申报年龄段。</Text>
            <Text className="age-note">生日由你自行填写，不能替代年龄核验。未满14岁时不会要求填写姓名或身份证，会先引导监护人提供支持。你也可以关闭窗口，稍后再填。</Text>
            {explanation("verification", "查看年龄核验说明")}
          </> : status?.notice.paragraphs.map((text, index) => <Text key={index} className="age-note" selectable>{text}</Text>)}
          <View className="age-detail-links"><Button className="age-link" onClick={onPrivacy}>隐私政策与数据权利</Button><Button className="age-link" onClick={onHelp}>帮助与反馈</Button></View>
        </ScrollView>
      </> : <>
        {status?.loggedIn && <Button className="age-close" ariaLabel="稍后再说，关闭窗口" disabled={busy} onClick={() => void act(cancel)}>×</Button>}
        {step === "loading" && <>
          <Text className="age-title">{loadingError ? "暂时没连上" : "稍等一下"}</Text>
          <Text className="age-copy">{loadingError ? "请重试，或稍后再来。" : "正在读取登录状态…"}</Text>
          {loadingError && <Button className="age-primary" disabled={busy} onClick={() => void act(onRefresh)}>重试</Button>}
        </>}
        {step === "login" && <>
          <Text className="age-title">先登录一下吧</Text>
          <Text className="age-copy">{native ? (status?.configuration.previewOnly ? "用微信登录，体验新的开始方式。" : "用微信登录，留住和阿J的对话。") : "用微信或手机号登录，留住和阿J的对话。"}</Text>
          <View className="age-profile-fields">
            <View className="age-avatar-option">
            <Button className="age-avatar-picker" openType={native ? "chooseAvatar" : undefined} disabled={busy || !native} onChooseAvatar={(event) => setAvatarPath(event.detail.avatarUrl)} ariaLabel="选择头像，可使用微信头像">
              <AccountAvatar source={avatarPath} /><Text className="age-avatar-caption">{native ? "选头像" : "随机头像"}</Text>
            </Button>
            {avatarPath && <Button className="age-avatar-reset" ariaLabel="改用随机头像" disabled={busy} onClick={() => setAvatarPath("")}>×</Button>}
            </View>
            <View className="age-nickname-field">
              <Input className="age-nickname" type={native ? "nickname" : "text"} value={nickname} focus={nicknameFocused} maxlength={24} placeholder="怎么称呼你？" disabled={busy} ariaLabel="昵称，可使用微信昵称或自定义昵称" onInput={(event) => setNickname(event.detail.value)} onFocus={() => setNicknameFocused(true)} onBlur={(event) => { setNicknameFocused(false); setNickname(event.detail.value); }} onNickNameReview={(event) => { if (!event.detail.pass) { setNickname(""); setMessage("这个昵称暂时不能使用，请换一个。"); } }} />
              <View className="age-profile-actions">
                {native && <Button className="age-profile-link age-wechat-nickname" disabled={busy} onClick={() => setNicknameFocused(true)}>使用微信昵称</Button>}
                <Button className="age-profile-link age-regenerate-nickname" disabled={busy} onClick={() => { setNicknameFocused(false); setNickname(randomNickname); }}>重新生成</Button>
              </View>
            </View>
          </View>
          {native ? <>
            <Button className="age-primary" disabled={busy || !status?.configuration.wechat} onClick={() => void act(login)}>{busy ? "正在登录…" : "同意并微信登录"}</Button>
            {!status?.configuration.wechat && <Text className="age-hint">登录暂不可用，请稍后再试</Text>}
          </> : <>
            <View className="web-auth-tabs">
              <Button className={`web-auth-tab${webMethod === "wechat" ? " is-active" : ""}${!wechatOaAvailable ? " is-unavailable" : ""}`} disabled={busy || !wechatOaAvailable} onClick={() => { if (!wechatOaAvailable) return; setWebMethod("wechat"); setMessage(""); }}>{wechatOaAvailable ? "微信登录" : "微信登录（待开放）"}</Button>
              <Button className={`web-auth-tab${webMethod === "sms" ? " is-active" : ""}${!smsAvailable ? " is-unavailable" : ""}`} disabled={busy || !smsAvailable} onClick={() => { if (!smsAvailable) return; setWebMethod("sms"); setMessage(""); }}>{smsAvailable ? "手机号登录" : "手机号登录（待开放）"}</Button>
            </View>
            {webMethod === "wechat" ? (
              !wechatOaAvailable ? (
                <Text className="age-hint">微信公众号服务号尚未配置，请先使用「手机号登录」。</Text>
              ) : inWechat ? (
                <View className="web-auth-box">
                  <Button className="age-primary" disabled={busy} onClick={() => api.startWechatOaLogin("login")}>同意并微信一键登录</Button>
                  <Text className="age-hint">将通过微信公众号授权识别当前微信账号，不获取手机号。</Text>
                </View>
              ) : (
                <View className="web-auth-box">
                  {qr && !qr.demoMode && qrStatus === "pending" && (
                    <Image className="web-qr-image" src={qr.qrUrl} mode="aspectFit" ariaLabel="微信扫码关注并登录二维码" />
                  )}
                  {qr?.demoMode && qrStatus === "pending" && (
                    <View className="web-qr-demo">
                      <Text className="web-qr-demo-title">本地开发模拟二维码</Text>
                      <Text className="age-hint">正式接入已认证服务号后，此处将显示真实微信带参二维码（扫码关注即登录）。</Text>
                      <Button className="age-primary" disabled={busy} onClick={() => void act(async () => { await api.confirmDemoWechatQr(qr.ticket); })}>模拟微信扫码确认</Button>
                    </View>
                  )}
                  {qrStatus === "loading" && <Text className="age-hint">正在生成微信登录二维码…</Text>}
                  {qrStatus === "confirmed" && <Text className="age-hint">已扫码确认，正在登录…</Text>}
                  {qrStatus === "expired" && (
                    <Button className="age-primary" disabled={busy} onClick={() => void loadQr()}>二维码已过期，点击刷新</Button>
                  )}
                  {qrStatus === "pending" && !qr?.demoMode && (
                    <Text className="age-hint">请使用微信扫一扫，关注公众号即可自动登录</Text>
                  )}
                </View>
              )
            ) : (
              !smsAvailable ? (
                <Text className="age-hint">短信验证码服务尚未配置，请联系运营方或改用微信登录。</Text>
              ) : (
                <View className="web-auth-box">
                  <Input className="age-input" type="number" maxlength={11} value={phone} placeholder="请输入 11 位中国大陆手机号" disabled={busy} onInput={(event) => setPhone(event.detail.value)} />
                  <View className="web-sms-row">
                    <Input className="age-input web-sms-code" type="number" maxlength={6} value={smsCode} placeholder="6 位短信验证码" disabled={busy} onInput={(event) => setSmsCode(event.detail.value)} />
                    <Button className="web-sms-send" disabled={busy || smsCooldown > 0 || !/^1[3-9]\d{9}$/.test(phone.trim())} onClick={() => void act(sendSms)}>
                      {smsCooldown > 0 ? `${smsCooldown}s` : "获取验证码"}
                    </Button>
                  </View>
                  {smsDemoHint && <Text className="age-hint">{smsDemoHint}</Text>}
                  <Button className="age-primary" disabled={busy || !/^1[3-9]\d{9}$/.test(phone.trim()) || !/^\d{6}$/.test(smsCode.trim())} onClick={() => void act(submitSmsLogin)}>
                    {busy ? "正在登录…" : "同意并手机号登录"}
                  </Button>
                </View>
              )
            )}
          </>}
          {explanation("login", "登录与使用说明")}
        </>}
        {step === "birthday" && <>
          {profile && <AccountProfile profile={profile} source={avatarSource} />}
          <Text className="age-title">你的生日是？</Text>
          <Text className="age-copy">方便我们确认适合你的使用方式。</Text>
          <Picker mode="date" start="1900-01-01" end={todayInChina()} value={birthday} disabled={busy} onChange={(event) => setBirthday(event.detail.value)}>
            <View className={`age-date${birthday ? " age-date-selected" : ""}`} ariaRole="button" ariaLabel="选择出生日期"><Text>{birthday ? birthday.replaceAll("-", " / ") : "选择出生日期"}</Text><Text className="age-date-arrow">⌄</Text></View>
          </Picker>
          <Button className="age-primary" disabled={busy || !birthdayDeclaration} onClick={() => void act(confirmBirthday)}>{busy ? "正在确认…" : "继续"}</Button>
          {explanation("birthday", "为什么需要生日？")}
        </>}
        {step === "verify" && <>
          {profile && <AccountProfile profile={profile} source={avatarSource} />}
          <Text className="age-title">{reviewVerification ? "重新核验年龄" : correcting ? "重新核验年龄" : status?.configuration.provider ? "确认一下年龄" : status?.configuration.previewOnly ? "已完成体验" : "暂时无法核验年龄"}</Text>
          {!status?.configuration.provider ? <>
            <Text className="age-copy">{reviewVerification ? "年龄核验服务暂不可用，尚未提交姓名或身份证。请重新查询服务状态，恢复后再核验。" : correcting ? "身份核验服务暂不可用，请稍后再试。更正需通过本人身份证核验。" : status?.configuration.previewOnly ? "已完成本次登录和生日体验，年龄核验与聊天稍后开放。" : "年龄核验服务暂不可用，请稍后再试。"}</Text>
            {reviewVerification ? <Button className="age-primary" onClick={() => void act(onRefresh)} disabled={busy}>{busy ? "正在查询…" : "重新查询服务状态"}</Button> : <Button className="age-primary" onClick={() => void act(cancel)} disabled={busy}>知道了</Button>}
          </> : <>
            <Text className="age-copy">{reviewVerification ? `复核已允许重新核验，请用本人姓名和身份证完成核验。` : correcting ? `填写本人姓名和身份证，经${providerName}核验后更正年龄。` : `本服务仅面向成年人，仅用于核验年龄，不保存证件原文。`}</Text>
            {status && ["failed", "unknown", "expired", "unavailable"].includes(status.state) && <Text className="age-status-banner">{ageStateText[status.state]}</Text>}
            <Input className="age-input" value={name} maxlength={50} placeholder="本人姓名" disabled={busy} onInput={(event) => setName(event.detail.value)} />
            <Input className="age-input" type="text" value={idCard} maxlength={18} placeholder="本人18位大陆居民身份证号码" disabled={busy} onInput={(event) => setIdCard(event.detail.value)} />
            {idCard.trim().length === 18 && !isValidChineseIdCard(idCard) && <Text className="age-error">身份证号码格式、出生日期或校验位不正确，请核对。</Text>}
            <CheckboxGroup onChange={(event) => setConsent(event.detail.value.includes("age"))}><Label className="age-choice"><Checkbox value="age" checked={consent} color="#315743" /><Text>{correcting ? "我确认本人已满 14 周岁，" : "我确认本人已满 18 周岁，"}阅读并同意由{providerName}核验本人姓名与身份证。</Text></Label></CheckboxGroup>
            <Button className="age-primary" disabled={busy || !consent || name.trim().length < 2 || !/^\d{17}[\dXx]$/.test(idCard)} onClick={() => void act(submit)}>{busy ? "正在核验…" : "同意并核验"}</Button>
          </>}
          <View className="age-footer-links">
            {explanation("verification", "年龄核验说明")}
            {status?.configuration.provider && !correcting && !reviewVerification && <Button className="age-link" disabled={busy} onClick={() => void act(declareMinor)}>我未满 18 周岁</Button>}
            {(correcting || reviewVerification) && <Button className="age-link" disabled={busy} onClick={() => { setCorrecting(false); setReviewVerification(false); setName(""); setIdCard(""); setConsent(false); }}>返回</Button>}
          </View>
        </>}
        {step === "pending" && <>
          <Text className="age-title">正在确认年龄</Text><Text className="age-copy">稍等一下，可以查询本次结果。</Text>
          <Button className="age-primary" disabled={busy} onClick={() => void act(onRefresh)}>查询结果</Button>
          {explanation("verification", "年龄核验说明")}
        </>}
        {step === "blocked" && <>
          <Text className="age-title">暂时无法开始对话</Text>
          <Text className="age-copy">{manualDecision && status?.state === "expired" ? "管理员直接恢复年龄权限已过期，不会自动延长，也不能授权新的风险。请申请人工复核；审核通过前对话和上传暂不可用。" : status?.review?.state === "approved" ? "人工复核已允许你重新进行年龄核验。复核通过不代表已经成年，也不会自动恢复使用；下一步由你完成新的本人身份核验。" : status?.review?.state === "pending" ? "年龄复核申请正在处理中。下一步由工作人员查看；处理结果出来前，对话和上传仍不可用。" : status?.review?.state === "rejected" ? "复核后仍需维持年龄限制，当前不能使用对话和上传。你可以查看处理回复和后续说明。" : status?.state === "minor" || ["under14", "14to17"].includes(declaration || status?.declaration || "") ? "当前年龄核验或申报显示未满18周岁，因此对话和上传暂不可用。若信息可能有误，可按下方指引申请复核。" : "年龄信息需要进一步核实，确认前对话和上传暂不可用。可申请人工复核，由工作人员下一步处理。"}</Text>
          {status?.review?.receipt && <Text className="age-review-receipt" selectable>复核受理编号：{status.review.receipt}</Text>}
          {status?.review?.reply && <Text className="age-review-reply">处理回复：{status.review.reply}</Text>}
          {status?.actions?.requestReview && <Button className="age-primary" disabled={busy} onClick={() => void act(async () => onChange(await api.requestAgeReview()))}>{busy ? "正在提交…" : "申请年龄复核"}</Button>}
          {status?.actions?.checkReviewStatus && <Button className="age-primary" disabled={busy} onClick={() => void act(onRefresh)}>{busy ? "正在查询…" : "查询复核状态"}</Button>}
          {status?.actions?.startReverification && <Button className="age-primary" disabled={busy || !status.configuration.provider} onClick={() => { setReviewVerification(true); setConsent(false); setMessage(""); }}>{status.configuration.provider ? "开始重新核验" : "核验服务暂不可用"}</Button>}
          {!status?.actions && <Text className="age-hint">当前账号来自较早版本，暂未取得可执行操作。请前往年龄核验帮助页查看或刷新状态。</Text>}
          <Button className={status?.actions?.requestReview || status?.actions?.checkReviewStatus || status?.actions?.startReverification ? "age-link" : "age-primary"} onClick={onHelp}>年龄核验帮助</Button>
          {canCorrect && <Button className="age-link age-correct" onClick={() => { setCorrecting(true); setConsent(false); setMessage(""); }}>生日填错了？重新核验</Button>}
          {explanation("verification", "查看详细说明")}
        </>}
        {step === "preview-ready" && <>
          <Text className="age-title">年龄已核验</Text><Text className="age-copy">已确认成年。本次预览的聊天功能尚未开放。</Text>
          <Button className="age-primary" onClick={() => void act(cancel)} disabled={busy}>知道了</Button>
        </>}
        {step === "ready" && <>
          <Text className="age-title">{privacyReady ? "已经准备好啦" : "最后，确认使用授权"}</Text><Text className="age-copy">{effectiveManualRestore && !privacyReady ? "管理员已直接恢复年龄权限，不需要再次填写身份核验表单；还需确认使用授权。" : privacyReady ? "可以继续和阿J聊聊了。" : "你可以选择允许阿J使用的信息。"}</Text>
          <Button className="age-primary" onClick={privacyReady ? onClose : onPrivacy}>{privacyReady ? "继续聊天" : "查看授权"}</Button>
          {explanation("verification", "查看登录与年龄状态")}
        </>}
        {!!message && <Text className="age-error" selectable>{message}</Text>}
      </>}
    </View>
  </View>;
}
