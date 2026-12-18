import { Repository } from "../cms/repository";
import type {
  MemoryStatus,
  ModelContext,
  AdTicket,
} from "@cfp/a-j-oker-contracts";
import { projectRetryLineage } from "@cfp/a-j-oker-contracts";
import { SUMMARY_PROMPT_VERSION } from "../agent/summary-instruction";
import { summarizeContext, type Summarizer } from "../agent/summarize";
import { AppError } from "./contracts";
import { assertPlatformCallsEnabled, reservePlatformCalls } from "../cms/platform-quota";
import { CREDIT_PRICING, FREE_LIMITS } from "../billing/config";
import {
  getFreeCompactionsUsedToday,
  reserveUsageCredits,
  settleUsageCredits,
  type CreditReservation,
} from "../billing/service";
import {
  memorySchema,
  describeMemory,
  toMemoryTurn,
  memoryTokens,
  summarySchema,
  RECENT_TURNS,
  MEMORY_BUDGET,
  type Memory,
} from "./context-policy";
import {
  adConfiguration,
  issueReward,
  assertReward,
  finishReward,
  previewRecoveryEnabled,
} from "./rewarded-ads";
import { retryLineages } from "./retry-lineage";

export class ContextService {
  constructor(
    readonly repo: Repository,
    private summarize: Summarizer = summarizeContext,
    private now = Date.now,
  ) {}

  private async read(sessionId: number) {
    const row = await this.repo.get("sessions", sessionId);
    const memory = memorySchema.parse(row.memory || {});
    const rows = await this.repo.all("a-j-oker", {
        and: [
          { sessionId: { equals: sessionId } },
          { id: { greater_than: memory.throughId } },
        ],
      });
    const lineages = retryLineages(this.repo.owner.id, rows);
    const { superseded, repeatedFallbacks } = projectRetryLineage(
      rows.map((row, index) => ({
        id: row.id,
        status: row.status,
        specialist: row.specialist,
        ...lineages[index],
      })),
    );
    const turns = rows
      .filter(
        (row) =>
          row.status === "completed" &&
          !superseded.has(row.id) &&
          !repeatedFallbacks.has(row.id),
      )
      .map(toMemoryTurn);
    return { memory, turns };
  }
  private save(sessionId: number, memory: Memory) {
    return this.repo.update("sessions", sessionId, { memory });
  }
  async view(
    sessionId: number,
  ): Promise<MemoryStatus & { lastCompaction?: Memory["lastCompaction"] }> {
    const { memory, turns } = await this.read(sessionId);
    const ad = adConfiguration();
    const freeCompactionsUsedToday = await getFreeCompactionsUsedToday(
      this.repo.payload,
      this.repo.owner.id,
    );
    return {
      ...describeMemory(memory, turns),
      rewardReady:
        memory.reward?.completedAt !== undefined &&
        memory.reward.expiresAt > this.now(),
      advertisement: ad,
      recoveryMode: previewRecoveryEnabled()
        ? "preview"
        : ad.mode === "wechat"
          ? "advertisement"
          : "usage",
      compactCredits: CREDIT_PRICING.compact,
      freeCompactionsUsedToday,
      freeCompactionsLimitToday: FREE_LIMITS.dailyCompactions,
    };
  }
  async modelContext(sessionId: number): Promise<ModelContext> {
    const { memory, turns } = await this.read(sessionId);
    return {
      memory: memory.summary,
      previous: turns.map(({ input, aJoker }) => ({ input, aJoker })),
    };
  }
  /**
   * Bounded review context. Only antecedent summary/history is clipped here;
   * the moderation caller sends the complete current input in texts[0].
   */
  async reviewContext(sessionId: number) {
    const { memory, turns } = await this.read(sessionId);
    const bounded = (text: string, characters: number) => text.slice(0, characters);
    return {
      memory: bounded(memory.summary, 900),
      previous: turns.slice(-(RECENT_TURNS + 2)).map(turn => ({
        input: {
          text: bounded(turn.input.text, 1_000),
          mediaIds: turn.input.mediaIds,
        },
        aJoker: bounded(turn.aJoker, 1_000),
      })),
    };
  }
  // Caller holds the session lease. Reset only the model's context cursor and
  // summary; keep original user records and evidence available for export.
  async forgetForFuture(sessionId: number) {
    const { memory, turns } = await this.read(sessionId);
    await this.save(sessionId, {
      revision: memory.revision + 1,
      summary: "",
      throughId: Math.max(memory.throughId, ...turns.map(turn => turn.id)),
      forgottenThroughId: Math.max(memory.forgottenThroughId ?? 0, memory.throughId, ...turns.map(turn => turn.id)),
      compressions: memory.compressions,
    });
  }
  async forgottenThroughId(sessionId: number) {
    const row = await this.repo.get("sessions", sessionId);
    return memorySchema.parse(row.memory || {}).forgottenThroughId ?? 0;
  }
  async ensureRoom(sessionId: number) {
    const { memory, turns } = await this.read(sessionId);
    if (memoryTokens(memory.summary, turns) >= MEMORY_BUDGET)
      throw new AppError(
        409,
        previewRecoveryEnabled()
          ? "记忆空间已满，请在阿 J 先生页面使用测试版免费整理后继续；原聊天记录仍保留"
          : "记忆空间已满，请在阿 J 先生页面整理记忆后继续；原聊天记录仍保留",
      );
  }
  async startAd(sessionId: number): Promise<AdTicket> {
    if (this.repo.owner.auth === "bearer")
      throw new AppError(403, "广告必须由用户在阿 J 先生页面观看");
    const release = await this.repo.acquire(sessionId);
    return release.run(async () => {
    try {
      const { memory, turns } = await this.read(sessionId);
      if (turns.length <= RECENT_TURNS)
        throw new AppError(409, "再聊几句就可以整理，最近两轮会保留原文");
      if (memoryTokens(memory.summary, turns.slice(0, -RECENT_TURNS)) > 24_000)
        throw new AppError(
          409,
          "较早记录超过本版单次整理上限，请联系开发者处理；无需先看广告",
        );
      const config = adConfiguration();
      if (config.mode === "disabled")
        throw new AppError(503, "广告尚未配置，暂时不能整理记忆");
      if (
        memory.reward?.completedAt !== undefined &&
        memory.reward.expiresAt > this.now()
      )
        return { ...config, rewardId: memory.reward.id, completed: true };
      const reward = issueReward(memory.revision, config.mode, this.now());
      await this.save(sessionId, { ...memory, reward });
      return { ...config, rewardId: reward.id, completed: false };
    } finally {
      await release();
    }
    });
  }
  async finishAd(sessionId: number, rewardId: string, completed: boolean) {
    if (this.repo.owner.auth === "bearer")
      throw new AppError(403, "Agent 不能代替用户确认广告观看");
    if (!completed) throw new AppError(409, "广告未完整观看，记忆没有变化");
    const release = await this.repo.acquire(sessionId);
    return release.run(async () => {
    try {
      const { memory } = await this.read(sessionId);
      const reward = assertReward(
        memory.reward,
        rewardId,
        memory.revision,
        this.now(),
      );
      if (adConfiguration().mode !== reward.mode)
        throw new AppError(409, "广告配置已变更，请重试");
      if (reward.mode === "wechat" && this.repo.owner.auth !== "miniapp")
        throw new AppError(403, "微信广告只能在小程序中观看");
      await this.save(sessionId, {
        ...memory,
        reward: finishReward(reward, this.now()),
      });
      return { completed: true };
    } finally {
      await release();
    }
    });
  }
  async compact(sessionId: number, rewardId: string, apiKey?: string) {
    return this.compactWithAccess(
      sessionId,
      { kind: "advertisement", id: rewardId },
      apiKey,
    );
  }
  async compactPreview(
    sessionId: number,
    requestId: string,
    revision: number,
    apiKey?: string,
  ) {
    if (!previewRecoveryEnabled())
      throw new AppError(403, "测试版免费整理尚未开启");
    if (this.repo.owner.auth === "bearer")
      throw new AppError(403, "请由用户在阿 J 先生页面发起测试版整理");
    return this.compactWithAccess(
      sessionId,
      { kind: "preview", id: requestId, revision },
      apiKey,
    );
  }
  async compactUsage(
    sessionId: number,
    requestId: string,
    revision: number,
    apiKey?: string,
  ) {
    if (this.repo.owner.auth === "bearer")
      throw new AppError(403, "请由用户在阿 J 先生页面发起上下文压缩");
    return this.compactWithAccess(
      sessionId,
      { kind: "usage", id: requestId, revision },
      apiKey,
    );
  }
  private async compactWithAccess(
    sessionId: number,
    access:
      | { kind: "advertisement"; id: string }
      | { kind: "preview"; id: string; revision: number }
      | { kind: "usage"; id: string; revision: number },
    apiKey?: string,
  ) {
    const release = await this.repo.acquire(sessionId);
    return release.run(async () => {
    try {
      const { memory, turns } = await this.read(sessionId);
      // 网络重试返回上次结果，不重复扣资格或调用模型。
      const previous = memory.lastCompaction;
      if (
        previous &&
        (access.kind === "preview" || access.kind === "usage"
          ? "requestId" in previous && previous.requestId === access.id
          : "rewardId" in previous && previous.rewardId === access.id)
      )
        return await this.view(sessionId);
      if (
        (access.kind === "preview" || access.kind === "usage") &&
        access.revision !== memory.revision
      )
        throw new AppError(
          409,
          "记忆已在别处整理，请关闭面板并重新打开；本次未重复调用模型",
        );
      if (access.kind === "advertisement") {
        const reward = assertReward(
          memory.reward,
          access.id,
          memory.revision,
          this.now(),
        );
        if (reward.completedAt === undefined)
          throw new AppError(403, "广告尚未完整观看");
      }
      const candidates = turns.slice(0, -RECENT_TURNS);
      if (!candidates.length) throw new AppError(409, "暂无可整理的较早内容");
      const key = apiKey || process.env.DEEPSEEK_API_KEY;
      if (!key)
        throw new AppError(
          503,
          access.kind === "preview"
            ? "整理需要模型密钥，请配置后重试；原记录保留"
            : "压缩需要模型密钥；观看资格仍保留，可配置后重试",
        );
      // 历史异常积压时明确报错，不静默截断或超长调用。正常预算内不会触及此界限。
      if (memoryTokens(memory.summary, candidates) > 24_000)
        throw new AppError(
          409,
          "较早记录超过本版单次整理上限，原记录与整理资格保留，请联系开发者处理",
        );
      let compactReservation: CreditReservation | undefined;
      if (!apiKey) {
        assertPlatformCallsEnabled();
        if (access.kind === "usage") {
          compactReservation = await reserveUsageCredits(
            this.repo.payload,
            this.repo.owner.id,
            {
              kind: "usage_compact",
              credits: CREDIT_PRICING.compact,
              reference: `compact:${access.id}`,
              note: `会话 #${sessionId} 上下文压缩`,
            },
          );
          if (compactReservation.source === "public_pool") {
            try {
              await reservePlatformCalls(this.repo.payload, 1);
            } catch (error) {
              await settleUsageCredits(
                this.repo.payload,
                this.repo.owner.id,
                compactReservation,
                0,
                `compact:${access.id}`,
                `会话 #${sessionId} 上下文压缩未执行退回`,
              ).catch(() => undefined);
              throw error;
            }
          }
        } else {
          await reservePlatformCalls(this.repo.payload, 1);
        }
      }
      let summary: string;
      try {
        summary = summarySchema.parse({
          summary: await this.summarize({
            summary: memory.summary,
            turns: candidates,
            apiKey: key,
          }),
        }).summary;
      } catch {
        if (compactReservation) {
          await settleUsageCredits(
            this.repo.payload,
            this.repo.owner.id,
            compactReservation,
            0,
            `compact:${access.id}`,
            `会话 #${sessionId} 上下文压缩失败退回`,
          ).catch(() => undefined);
        }
        throw new AppError(
          502,
          access.kind === "preview"
            ? "测试版记忆整理失败，原记录保留，可直接重试"
            : "记忆整理失败，原记录和观看资格均保留，可直接重试",
        );
      }
      const beforeTokens = memoryTokens(memory.summary, turns);
      const afterTokens = memoryTokens(summary, turns.slice(-RECENT_TURNS));
      if (afterTokens >= beforeTokens) {
        if (compactReservation) {
          await settleUsageCredits(
            this.repo.payload,
            this.repo.owner.id,
            compactReservation,
            0,
            `compact:${access.id}`,
            `会话 #${sessionId} 上下文压缩未生效退回`,
          ).catch(() => undefined);
        }
        throw new AppError(
          502,
          "摘要没有节省记忆空间，未替换原上下文，可直接重试",
        );
      }
      await this.save(sessionId, {
        revision: memory.revision + 1,
        summary,
        throughId: candidates[candidates.length - 1].id,
        ...(memory.forgottenThroughId === undefined
          ? {}
          : { forgottenThroughId: memory.forgottenThroughId }),
        compressions: memory.compressions + 1,
        lastCompaction: {
          ...(access.kind === "preview" || access.kind === "usage"
            ? { source: access.kind, requestId: access.id }
            : { rewardId: access.id }),
          beforeTokens,
          afterTokens,
          compressedAt: new Date(this.now()).toISOString(),
          promptVersion: SUMMARY_PROMPT_VERSION,
        },
      });
      return await this.view(sessionId);
    } finally {
      await release();
    }
    });
  }
}
