import { useEffect, useRef } from "react";
import Taro from "@tarojs/taro";
import { interactionAction } from "./api";

const HEARTBEAT_MS = 30_000;
const IDLE_MS = 3 * 60_000;
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "wheel", "touchstart", "scroll"] as const;

// Read-only screens do not count as chatting. Use the page lifecycle, browser
// visibility, window focus and recent user activity; the server owns time,
// notices and acknowledgement across sessions.
export function InteractionGuard({ enabled, revision, onUnavailable }: { enabled: boolean; revision: number; onUnavailable: () => void }) {
  const unavailable = useRef(onUnavailable); unavailable.current = onUnavailable;
  const modal = useRef(false);
  const seen = useRef<string>();
  const lastActivity = useRef(Date.now());
  useEffect(() => {
    if (!enabled) return;
    let stopped = false, pending = false;
    lastActivity.current = Date.now();

    function isPageActive() {
      if (typeof document === "undefined") return true;
      if (document.visibilityState === "hidden") return false;
      if (typeof document.hasFocus === "function" && !document.hasFocus()) return false;
      return Date.now() - lastActivity.current <= IDLE_MS;
    }

    async function poll() {
      if (stopped || pending || !isPageActive()) return;
      pending = true;
      try {
        const s = await interactionAction("heartbeat");
        if (stopped || modal.current || !s.notice || seen.current === s.notice.id) return;
        const notice = s.notice;
        modal.current = true;
        try {
          const answer = await Taro.showModal({ title: notice.kind === "crisis" ? "先保障现实安全" : "休息与现实联系", content: notice.text, confirmText: notice.kind === "crisis" ? "人工支持" : "先暂停", cancelText: "已知晓" });
          if (stopped) return;
          await interactionAction("acknowledge", { id: notice.id });
          seen.current = notice.id;
          if (answer.confirm) await Taro.navigateTo({ url: "/pages/safety/index" });
        } finally { modal.current = false; }
      } catch { if (!stopped) unavailable.current(); }
      finally { pending = false; }
    }

    const markActive = () => { lastActivity.current = Date.now(); };
    const onFocus = () => {
      markActive();
      void poll();
    };
    const hasWinListeners = typeof window !== "undefined" && typeof window.addEventListener === "function";
    if (hasWinListeners) {
      for (const evt of ACTIVITY_EVENTS) window.addEventListener(evt, markActive, { passive: true });
      window.addEventListener("focus", onFocus);
    }
    void poll();
    const timer = setInterval(() => void poll(), HEARTBEAT_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
      if (hasWinListeners) {
        for (const evt of ACTIVITY_EVENTS) window.removeEventListener(evt, markActive);
        window.removeEventListener("focus", onFocus);
      }
    };
  }, [enabled, revision]);
  return null;
}
