// SPDX-FileCopyrightText: 2025-2026 SPHARX Ltd.
// SPDX-License-Identifier: AGPL-3.0-or-later OR Apache-2.0

// AgentRT TypeScript SDK - Session Manager Module
// Version: 0.1.21
// Last updated: 2026-12-03
//
// 提供会话的创建、查询、上下文管理、清理等生命周期管理功能。
//
// 契约说明：agent_d 没有会话 CRUD RPC。运行时以调用方传入的 session_id
// 关联 agent.run / mem 账本，agent.turns 提供运行中回合快照，而
// agent.cancel 可按 session_id 取消在途运行（run_cancel 是 agent_d 的内部
// 方法名，网关 JSON-RPC 面只承载 agent.cancel）。因此：
//   - 会话 ID 与上下文由 SDK 侧注册表维护（同一 AgentRT 实例内有效）；
//   - get() 在本地缺失时会向 agent.turns 核实运行时是否仍有该会话；
//   - close() 会尽力调用 agent.cancel 终止该会话的在途运行。
// 会话上下文不跨进程持久化，这是服务端能力边界，不是缓存遗漏。

import { APIClient } from '../client';
import { Session, SessionStatus, ListOptions } from '../types';
import { AgentOSError, ErrorCode } from '../errors';
import { validateRequiredString } from '../utils';

/** 默认会话空闲过期时间：24 小时（cleanExpired / isExpired 的唯一口径） */
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

/** agent.turns 返回的单条回合（run/agent_turn_ckpt.c） */
interface AgentTurnPayload {
  session_id?: unknown;
  turn_id?: unknown;
  state?: unknown;
}

/**
 * SessionManager 管理会话完整生命周期
 */
export class SessionManager {
  private api: APIClient;
  /** SDK 侧会话注册表（服务端无会话 CRUD RPC） */
  private sessions: Map<string, Session> = new Map();

  /**
   * 创建新的会话管理器实例
   * @param api - API 客户端
   */
  constructor(api: APIClient) {
    this.api = api;
  }

  /**
   * 创建新的用户会话
   * @param userId - 用户 ID
   */
  async create(userId: string): Promise<Session> {
    return this.createWithOptions(userId);
  }

  /**
   * 使用元数据选项创建新会话
   * @param userId - 用户 ID
   * @param metadata - 元数据
   */
  async createWithOptions(
    userId: string,
    metadata?: Record<string, unknown>,
  ): Promise<Session> {
    validateRequiredString(userId, '用户ID');

    const now = new Date();
    const session: Session = {
      id: generateSessionId(),
      userId,
      status: SessionStatus.ACTIVE,
      context: {},
      metadata,
      createdAt: now,
      lastActivity: now,
    };
    this.sessions.set(session.id, session);
    return { ...session, context: { ...session.context } };
  }

  /**
   * 获取指定会话的详细信息
   * @param sessionId - 会话 ID
   */
  async get(sessionId: string): Promise<Session> {
    validateRequiredString(sessionId, '会话ID');

    const local = this.sessions.get(sessionId);
    if (local) {
      return { ...local, context: { ...local.context } };
    }

    // 本地没有时向运行时核实：agent.turns 返回全部回合，按 session_id 过滤
    const payload = await this.api.rpc<{ turns?: AgentTurnPayload[] }>('agent.turns');
    const turns = Array.isArray(payload?.turns) ? payload.turns : [];
    const matched = turns.filter((t) => t.session_id === sessionId);
    if (matched.length === 0) {
      throw new AgentOSError(`会话 ${sessionId} 不存在`, ErrorCode.NOT_FOUND);
    }

    const now = new Date();
    const session: Session = {
      id: sessionId,
      userId: '',
      status: SessionStatus.ACTIVE,
      context: {},
      metadata: { turns: matched.length },
      createdAt: now,
      lastActivity: now,
    };
    this.sessions.set(sessionId, session);
    return { ...session, context: {} };
  }

  /**
   * 设置会话上下文中的指定键值对
   * @param sessionId - 会话 ID
   * @param key - 键
   * @param value - 值
   */
  async setContext(sessionId: string, key: string, value: unknown): Promise<void> {
    validateRequiredString(sessionId, '会话ID');
    validateRequiredString(key, '上下文键');

    const session = await this.ensureSession(sessionId);
    const context = (session.context ??= {});
    context[key] = value;
    session.lastActivity = new Date();
  }

  /**
   * 获取会话上下文中指定键的值
   * @param sessionId - 会话 ID
   * @param key - 键
   */
  async getContext(sessionId: string, key: string): Promise<unknown> {
    validateRequiredString(sessionId, '会话ID');
    const session = await this.ensureSession(sessionId);
    return session.context?.[key];
  }

  /**
   * 获取会话的全部上下文数据
   * @param sessionId - 会话 ID
   */
  async getAllContext(sessionId: string): Promise<Record<string, unknown>> {
    validateRequiredString(sessionId, '会话ID');
    const session = await this.ensureSession(sessionId);
    return { ...session.context };
  }

  /**
   * 删除会话上下文中的指定键
   * @param sessionId - 会话 ID
   * @param key - 键
   */
  async deleteContext(sessionId: string, key: string): Promise<void> {
    validateRequiredString(sessionId, '会话ID');
    validateRequiredString(key, '上下文键');

    const session = await this.ensureSession(sessionId);
    if (session.context) {
      delete session.context[key];
    }
    session.lastActivity = new Date();
  }

  /**
   * 关闭指定会话
   *
   * 运行时没有会话关闭 RPC；这里尽力取消该 session_id 的在途运行
   * （网关登记的 agent.cancel，由网关转发为 agent_d 的 run_cancel），并把
   * 本地会话标记为非活跃。
   * @param sessionId - 会话 ID
   */
  async close(sessionId: string): Promise<void> {
    validateRequiredString(sessionId, '会话ID');

    const session = await this.ensureSession(sessionId);
    try {
      await this.api.rpc('agent.cancel', { session_id: sessionId });
    } catch {
      // 无在途运行时 agent.cancel 回 NOT_FOUND，不是错误路径；网络异常也不阻断本地关闭
    }
    session.status = SessionStatus.INACTIVE;
    session.lastActivity = new Date();
  }

  /**
   * 列出会话，支持分页和过滤
   * @param opts - 列表选项
   */
  async list(opts?: ListOptions): Promise<Session[]> {
    return paginate(this.snapshot(), opts);
  }

  /**
   * 列出指定用户的所有会话
   * @param userId - 用户 ID
   * @param opts - 列表选项
   */
  async listByUser(userId: string, opts?: ListOptions): Promise<Session[]> {
    validateRequiredString(userId, '用户ID');
    return paginate(
      this.snapshot().filter((s) => s.userId === userId),
      opts,
    );
  }

  /**
   * 列出当前所有活跃会话
   */
  async listActive(): Promise<Session[]> {
    return this.snapshot().filter((s) => s.status === SessionStatus.ACTIVE);
  }

  /**
   * 更新会话的元数据
   * @param sessionId - 会话 ID
   * @param metadata - 元数据
   */
  async update(sessionId: string, metadata: Record<string, unknown>): Promise<Session> {
    validateRequiredString(sessionId, '会话ID');

    const session = await this.ensureSession(sessionId);
    session.metadata = metadata;
    session.lastActivity = new Date();
    return { ...session, context: { ...session.context } };
  }

  /**
   * 刷新会话的活跃时间，防止过期
   * @param sessionId - 会话 ID
   */
  async refresh(sessionId: string): Promise<void> {
    validateRequiredString(sessionId, '会话ID');
    const session = await this.ensureSession(sessionId);
    session.lastActivity = new Date();
  }

  /**
   * 检查指定会话是否已过期
   * @param sessionId - 会话 ID
   */
  async isExpired(sessionId: string): Promise<boolean> {
    const session = await this.ensureSession(sessionId);
    if (session.status === SessionStatus.EXPIRED) {
      return true;
    }
    if (Date.now() - session.lastActivity.getTime() > SESSION_TTL_MS) {
      session.status = SessionStatus.EXPIRED;
      return true;
    }
    return false;
  }

  /**
   * 获取会话总数
   */
  async count(): Promise<number> {
    return this.sessions.size;
  }

  /**
   * 获取活跃会话数
   */
  async countActive(): Promise<number> {
    return this.snapshot().filter((s) => s.status === SessionStatus.ACTIVE).length;
  }

  /**
   * 清理所有已过期的会话，返回清理数量
   */
  async cleanExpired(): Promise<number> {
    const now = Date.now();
    let cleaned = 0;
    for (const [id, session] of this.sessions) {
      if (
        session.status === SessionStatus.EXPIRED ||
        now - session.lastActivity.getTime() > SESSION_TTL_MS
      ) {
        this.sessions.delete(id);
        cleaned++;
      }
    }
    return cleaned;
  }

  /**
   * 取会话；本地缺失时按运行时回合核实并补登记
   */
  private async ensureSession(sessionId: string): Promise<Session> {
    const local = this.sessions.get(sessionId);
    if (local) {
      return local;
    }
    await this.get(sessionId);
    const created = this.sessions.get(sessionId);
    if (!created) {
      throw new AgentOSError(`会话 ${sessionId} 不存在`, ErrorCode.NOT_FOUND);
    }
    return created;
  }

  /** 会话快照（按最近活跃降序） */
  private snapshot(): Session[] {
    return Array.from(this.sessions.values())
      .sort((a, b) => b.lastActivity.getTime() - a.lastActivity.getTime())
      .map((s) => ({ ...s, context: { ...s.context } }));
  }
}

/** 生成 `sess_<16hex>_<4hex>`，与 agent_d 会话 ID 形状一致（运行时不校验来源）。 */
function generateSessionId(): string {
  const hex = (n: number): string =>
    Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return `sess_${hex(16)}_${hex(4)}`;
}

/** 按 ListOptions.pagination 切页（默认第 1 页、每页 20）。 */
function paginate(sessions: Session[], opts?: ListOptions): Session[] {
  const page = opts?.pagination?.page ?? 1;
  const pageSize = opts?.pagination?.pageSize ?? 20;
  const offset = (Math.max(page, 1) - 1) * Math.max(pageSize, 1);
  return sessions.slice(offset, offset + Math.max(pageSize, 1));
}
