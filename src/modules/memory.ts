// SPDX-FileCopyrightText: 2025-2026 SPHARX Ltd.
// SPDX-License-Identifier: AGPL-3.0-or-later OR Apache-2.0

// AgentRT TypeScript SDK - Memory Manager Module
// Version: 0.1.21
// Last updated: 2026-12-03
//
// 提供记忆的写入、搜索、更新、删除及统计功能。
// 与服务端 mem_d 的真实 JSON-RPC 契约对齐（mem.write / mem.get /
// mem.search / mem.recent / mem.delete / mem.evolve / mem.get_stats）；
// 服务端不存在 REST /api/v1/memories 资源路由。

import { APIClient } from '../client';
import {
  Memory,
  MemorySearchResult,
  MemoryLayer,
  ListOptions,
} from '../types';
import { AgentOSError, ErrorCode } from '../errors';

/** mem.get 返回体 */
interface MemGetPayload {
  data?: unknown;
  length?: unknown;
  metadata?: unknown;
}

/** mem.search 返回体：只含 {record_id, score}，正文需再 mem.get */
interface MemSearchPayload {
  results?: Array<{ record_id?: unknown; score?: unknown }>;
  total?: unknown;
}

/** mem.recent 返回体 */
interface MemRecentPayload {
  records?: Array<{
    record_id?: unknown;
    created_at?: unknown;
    len?: unknown;
    data?: unknown;
    metadata?: unknown;
  }>;
  total?: unknown;
}

/** mem.recent 单页上限（服务端 clamp 0..1000） */
const MEM_RECENT_MAX = 1000;

/**
 * MemoryWriteItem 批量写入时的单条记忆项
 */
export interface MemoryWriteItem {
  /** 内容 */
  content: string;
  /** 记忆层级 */
  layer: MemoryLayer;
  /** 元数据 */
  metadata?: Record<string, unknown>;
}

/**
 * MemoryManager 管理记忆完整生命周期
 */
export class MemoryManager {
  private api: APIClient;

  /**
   * 创建新的记忆管理器实例
   * @param api - API 客户端
   */
  constructor(api: APIClient) {
    this.api = api;
  }

  /**
   * 写入一条新记忆到指定层级
   * @param content - 记忆内容
   * @param layer - 记忆层级
   */
  async write(content: string, layer: MemoryLayer): Promise<Memory> {
    return this.writeWithOptions(content, layer);
  }

  /**
   * 使用元数据选项写入新记忆
   *
   * mem_d 只接受 data 与 metadata（任意 JSON，落库时序列化）；层级没有
   * 独立字段，随 metadata.layer 一起保存，读取时再还原。
   * @param content - 记忆内容
   * @param layer - 记忆层级
   * @param metadata - 元数据
   */
  async writeWithOptions(
    content: string,
    layer: MemoryLayer,
    metadata?: Record<string, unknown>,
  ): Promise<Memory> {
    if (!content || content.trim() === '') {
      throw new AgentOSError('记忆内容不能为空', ErrorCode.MISSING_PARAMETER);
    }

    const storedMetadata: Record<string, unknown> = { ...(metadata ?? {}), layer };
    const result = await this.api.rpc<{ record_id?: string }>('mem.write', {
      data: content,
      metadata: storedMetadata,
    });
    if (!result || typeof result.record_id !== 'string' || result.record_id === '') {
      throw new AgentOSError('记忆写入响应格式异常', ErrorCode.INVALID_RESPONSE);
    }

    const now = new Date();
    return {
      id: result.record_id,
      content,
      layer,
      score: 1.0,
      metadata,
      createdAt: now,
      updatedAt: now,
    };
  }

  /**
   * 获取指定记忆的详细信息
   * @param memoryId - 记忆 ID
   */
  async get(memoryId: string): Promise<Memory> {
    if (!memoryId || memoryId.trim() === '') {
      throw new AgentOSError('记忆ID不能为空', ErrorCode.MISSING_PARAMETER);
    }

    const data = await this.api.rpc<MemGetPayload>('mem.get', { record_id: memoryId });
    return this.parseMemoryPayload(memoryId, data);
  }

  /**
   * 搜索记忆，返回按相关度排序的结果
   *
   * mem.search 只返回 {record_id, score}，这里逐条 mem.get 补齐正文；
   * 单条读取失败只跳过该条（记忆可能已被并发删除），不让整次搜索失败。
   * @param query - 搜索查询
   * @param topK - 返回数量
   */
  async search(query: string, topK: number = 10): Promise<MemorySearchResult> {
    if (!query) {
      throw new AgentOSError('搜索查询不能为空', ErrorCode.MISSING_PARAMETER);
    }
    // mem.search 的 limit 契约是 10..100：越界会被服务端判为参数无效
    const limit = Math.min(Math.max(Math.trunc(topK) || 10, 10), 100);

    const payload = await this.api.rpc<MemSearchPayload>('mem.search', {
      query,
      limit,
    });
    const hits = Array.isArray(payload?.results) ? payload.results : [];

    const memories: Memory[] = [];
    for (const hit of hits) {
      const recordId = typeof hit.record_id === 'string' ? hit.record_id : '';
      if (!recordId) {
        continue;
      }
      try {
        const memory = await this.get(recordId);
        memory.score = typeof hit.score === 'number' ? hit.score : 0;
        memories.push(memory);
      } catch {
        // 记录已被并发删除：跳过而不是让整次搜索失败
      }
    }

    return {
      memories,
      total: typeof payload?.total === 'number' ? payload.total : memories.length,
      query,
      topK: limit,
    };
  }

  /**
   * 在指定层级内搜索记忆
   *
   * mem.search 没有层级过滤参数：先检索再按 metadata.layer 客户端过滤。
   * @param query - 搜索查询
   * @param layer - 记忆层级
   * @param topK - 返回数量
   */
  async searchByLayer(
    query: string,
    layer: MemoryLayer,
    topK: number = 10,
  ): Promise<MemorySearchResult> {
    const result = await this.search(query, topK);
    const memories = result.memories.filter((m) => m.layer === layer).slice(0, topK);
    return { memories, total: memories.length, query, topK };
  }

  /**
   * 更新指定记忆的内容
   *
   * mem_d 没有 update 语义（只能 write 新记录 / delete 旧记录），
   * 显式拒绝而不是伪造原地更新。
   * @param memoryId - 记忆 ID
   * @param content - 新内容
   */
  async update(memoryId: string, content: string): Promise<Memory> {
    void memoryId;
    void content;
    throw new AgentOSError(
      'mem_d 不提供记忆原地更新接口，请 delete 后重新 write',
      ErrorCode.NOT_SUPPORTED,
    );
  }

  /**
   * 删除指定记忆
   * @param memoryId - 记忆 ID
   */
  async delete(memoryId: string): Promise<void> {
    if (!memoryId || memoryId.trim() === '') {
      throw new AgentOSError('记忆ID不能为空', ErrorCode.MISSING_PARAMETER);
    }
    await this.api.rpc('mem.delete', { record_id: memoryId });
  }

  /**
   * 列出记忆，支持分页
   *
   * mem.recent 用 limit + before 游标（不是 page/pageSize）：这里按
   * pageSize*page 取足量后本地切页，保持 SDK 的 ListOptions 语义。
   * @param opts - 列表选项
   */
  async list(opts?: ListOptions): Promise<Memory[]> {
    const page = opts?.pagination?.page ?? 1;
    const pageSize = opts?.pagination?.pageSize ?? 20;
    const need = Math.min(Math.max(page * pageSize, 1), MEM_RECENT_MAX);

    const payload = await this.api.rpc<MemRecentPayload>('mem.recent', { limit: need });
    const records = Array.isArray(payload?.records) ? payload.records : [];
    const memories = records
      .map((rec) => this.parseRecentRecord(rec))
      .filter((m): m is Memory => m !== null);

    const offset = (page - 1) * pageSize;
    return memories.slice(offset, offset + pageSize);
  }

  /**
   * 按层级列出记忆
   * @param layer - 记忆层级
   * @param opts - 列表选项
   */
  async listByLayer(layer: MemoryLayer, opts?: ListOptions): Promise<Memory[]> {
    const memories = await this.list(opts);
    return memories.filter((m) => m.layer === layer);
  }

  /**
   * 获取记忆总数
   */
  async count(): Promise<number> {
    const data = await this.api.rpc<{ count?: unknown }>('mem.count');
    return typeof data?.count === 'number' ? data.count : 0;
  }

  /**
   * 清空所有记忆数据
   *
   * mem_d 不提供批量清空接口；逐条删除不由 SDK 隐式执行（可能误删
   * 其他调用方的数据），因此显式拒绝。
   */
  async clear(): Promise<void> {
    throw new AgentOSError('mem_d 不提供清空全部记忆的接口', ErrorCode.NOT_SUPPORTED);
  }

  /**
   * 批量写入多条记忆
   * @param memories - 记忆项列表
   */
  async batchWrite(memories: MemoryWriteItem[]): Promise<Memory[]> {
    const results: Memory[] = [];
    for (const m of memories) {
      const mem = await this.writeWithOptions(m.content, m.layer, m.metadata);
      results.push(mem);
    }
    return results;
  }

  /**
   * 触发记忆演化过程（L1→L2→L3→L4 层级升华）
   *
   * mem.evolve 需要 query 或 record_id 二选一；SDK 无参签名下取最近
   * 一条记录作为演化源，无记录时直接返回。
   */
  async evolve(): Promise<void> {
    const payload = await this.api.rpc<MemRecentPayload>('mem.recent', { limit: 1 });
    const first = Array.isArray(payload?.records) ? payload.records[0] : undefined;
    const recordId = first && typeof first.record_id === 'string' ? first.record_id : '';
    if (!recordId) {
      return;
    }
    await this.api.rpc('mem.evolve', { record_id: recordId });
  }

  /**
   * 获取各层级的记忆统计数据
   */
  async getStats(): Promise<Record<string, number>> {
    const data = await this.api.rpc<Record<string, unknown>>('mem.get_stats');
    if (!data || typeof data !== 'object') {
      return {};
    }
    const result: Record<string, number> = {};
    flattenStats(data, result);
    return result;
  }

  /**
   * 解析 mem.get / 搜索结果中的单条记忆
   */
  private parseMemoryPayload(memoryId: string, data: MemGetPayload): Memory {
    if (!data || typeof data !== 'object') {
      throw new AgentOSError('记忆详情响应格式异常', ErrorCode.INVALID_RESPONSE);
    }
    const meta = parseMetadata(data.metadata);
    return {
      id: memoryId,
      content: typeof data.data === 'string' ? data.data : '',
      layer: pickLayer(meta),
      score: 0,
      metadata: stripLayer(meta),
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  }

  /**
   * 解析 mem.recent 记录（含 created_at 秒级时间戳）
   */
  private parseRecentRecord(rec: {
    record_id?: unknown;
    created_at?: unknown;
    data?: unknown;
    metadata?: unknown;
  }): Memory | null {
    const id = typeof rec.record_id === 'string' ? rec.record_id : '';
    if (!id) {
      return null;
    }
    const meta = parseMetadata(rec.metadata);
    const createdSec = typeof rec.created_at === 'number' ? rec.created_at : 0;
    const createdAt = createdSec > 0 ? new Date(createdSec * 1000) : new Date();
    return {
      id,
      content: typeof rec.data === 'string' ? rec.data : '',
      layer: pickLayer(meta),
      score: 0,
      metadata: stripLayer(meta),
      createdAt,
      updatedAt: createdAt,
    };
  }
}

/**
 * mem_d 的 metadata 是 JSON 字符串（write 时序列化），解析失败视为无元数据。
 */
function parseMetadata(raw: unknown): Record<string, unknown> | undefined {
  if (!raw) {
    return undefined;
  }
  if (typeof raw === 'object') {
    return raw as Record<string, unknown>;
  }
  if (typeof raw !== 'string') {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** 从 metadata.layer 还原记忆层级；缺失或非法时按 L1 处理。 */
function pickLayer(meta: Record<string, unknown> | undefined): MemoryLayer {
  const raw = meta?.['layer'];
  const match = Object.values(MemoryLayer).find((layer) => layer === raw);
  return match ?? MemoryLayer.L1;
}

/** 对外暴露的 metadata 不应重复携带内部 layer 字段。 */
function stripLayer(
  meta: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!meta) {
    return undefined;
  }
  const { layer: _layer, ...rest } = meta;
  void _layer;
  return Object.keys(rest).length > 0 ? rest : undefined;
}

/** 递归展平统计对象中的数值叶子。 */
function flattenStats(input: Record<string, unknown>, out: Record<string, number>): void {
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = value;
    } else if (value && typeof value === 'object') {
      flattenStats(value as Record<string, unknown>, out);
    }
  }
}
