// SPDX-FileCopyrightText: 2025-2026 SPHARX Ltd.
// SPDX-License-Identifier: AGPL-3.0-or-later OR Apache-2.0

// AgentRT TypeScript SDK - Task Manager Module
// Version: 0.1.21
// Last updated: 2026-12-03
//
// 提供任务的提交、查询、等待、取消、列表等生命周期管理功能。
// 与服务端 sched_d 的真实 JSON-RPC 契约对齐（sched.schedule_task /
// sched.get_task / sched.cancel / sched.get_stats）；服务端不存在
// REST /api/v1/tasks 资源路由。

import { APIClient } from '../client';
import {
  Task,
  TaskResult,
  TaskStatus,
  ListOptions,
} from '../types';
import { AgentOSError, ErrorCode } from '../errors';
import { getString, getInt64, getMap } from '../utils';
import { DEFAULT_POLL_INTERVAL_MS } from '../manager';

/** sched.get_task 返回的 task 对象（sched_d task_json_build） */
interface SchedTaskPayload {
  task_id?: unknown;
  status?: unknown;
  priority?: unknown;
  timeout_ms?: unknown;
  selected_agent_id?: unknown;
  output?: unknown;
  error?: unknown;
  created_at_ms?: unknown;
  finished_at_ms?: unknown;
}

/**
 * TaskManager 管理任务完整生命周期
 */
export class TaskManager {
  private api: APIClient;

  /**
   * 创建新的任务管理器实例
   * @param api - API 客户端
   */
  constructor(api: APIClient) {
    this.api = api;
  }

  /**
   * 提交新的执行任务
   * @param description - 任务描述
   */
  async submit(description: string): Promise<Task> {
    return this.submitWithOptions(description, 0);
  }

  /**
   * 使用扩展选项提交任务
   * @param description - 任务描述
   * @param priority - 优先级
   * @param metadata - 元数据（sched_d 不持久化元数据，仅回显在本地 Task 上）
   */
  async submitWithOptions(
    description: string,
    priority: number,
    metadata?: Record<string, unknown>,
  ): Promise<Task> {
    if (!description || description.trim() === '') {
      throw new AgentOSError('任务描述不能为空', ErrorCode.MISSING_PARAMETER);
    }

    const task: Record<string, unknown> = {
      task_description: description,
      priority,
    };
    const result = await this.api.rpc<{ task_id?: string }>('sched.schedule_task', { task });
    if (!result || typeof result.task_id !== 'string' || result.task_id === '') {
      throw new AgentOSError('任务创建响应格式异常', ErrorCode.INVALID_RESPONSE);
    }

    const now = new Date();
    return {
      id: result.task_id,
      description,
      priority,
      status: TaskStatus.PENDING,
      metadata,
      createdAt: now,
      updatedAt: now,
    };
  }

  /**
   * 获取指定任务的详细信息
   * @param taskId - 任务 ID
   */
  async get(taskId: string): Promise<Task> {
    if (!taskId || taskId.trim() === '') {
      throw new AgentOSError('任务ID不能为空', ErrorCode.MISSING_PARAMETER);
    }

    const data = await this.api.rpc<SchedTaskPayload>('sched.get_task', { task_id: taskId });
    if (!data || typeof data !== 'object') {
      throw new AgentOSError('任务详情响应格式异常', ErrorCode.INVALID_RESPONSE);
    }
    return this.parseTaskFromPayload(data, taskId);
  }

  /**
   * 查询任务的当前状态
   * @param taskId - 任务 ID
   */
  async query(taskId: string): Promise<TaskStatus> {
    const task = await this.get(taskId);
    return task.status;
  }

  /**
   * 阻塞等待任务到达终态，支持超时控制
   * @param taskId - 任务 ID
   * @param timeout - 超时时间（毫秒）
   */
  async wait(taskId: string, timeout?: number): Promise<TaskResult> {
    const start = Date.now();

    while (true) {
      const status = await this.query(taskId);

      if (
        status === TaskStatus.COMPLETED ||
        status === TaskStatus.FAILED ||
        status === TaskStatus.CANCELLED
      ) {
        const task = await this.get(taskId);
        return {
          id: task.id,
          status: task.status,
          output: task.output,
          error: task.error,
          startTime: new Date(start),
          endTime: new Date(),
          duration: (Date.now() - start) / 1000,
        };
      }

      if (timeout && timeout > 0 && Date.now() - start > timeout) {
        throw new AgentOSError(`任务 ${taskId} 超时`, ErrorCode.TASK_TIMEOUT);
      }

      await this.sleep(DEFAULT_POLL_INTERVAL_MS);
    }
  }

  /**
   * 取消正在执行的任务
   * @param taskId - 任务 ID
   */
  async cancel(taskId: string): Promise<void> {
    if (!taskId || taskId.trim() === '') {
      throw new AgentOSError('任务ID不能为空', ErrorCode.MISSING_PARAMETER);
    }
    await this.api.rpc('sched.cancel', { task_id: taskId });
  }

  /**
   * 列出任务，支持分页和过滤
   *
   * sched_d 不提供任务列表 RPC（sched.query 是 sched.get_task 的别名，
   * 只接受 task_id）；此处按契约能力显式拒绝，而不是返回伪造的空列表。
   * @param opts - 列表选项
   */
  async list(opts?: ListOptions): Promise<Task[]> {
    void opts;
    throw new AgentOSError(
      'sched_d 不提供任务列表接口，请使用 get(taskId) 按 ID 查询',
      ErrorCode.NOT_SUPPORTED,
    );
  }

  /**
   * 删除指定任务
   *
   * sched_d 只提供取消（cancel），没有删除语义；显式拒绝而非静默成功。
   * @param taskId - 任务 ID
   */
  async delete(taskId: string): Promise<void> {
    void taskId;
    throw new AgentOSError('sched_d 不提供任务删除接口，请使用 cancel', ErrorCode.NOT_SUPPORTED);
  }

  /**
   * 获取已完成任务的结果
   * @param taskId - 任务 ID
   */
  async getResult(taskId: string): Promise<TaskResult> {
    const task = await this.get(taskId);
    if (
      task.status !== TaskStatus.COMPLETED &&
      task.status !== TaskStatus.FAILED &&
      task.status !== TaskStatus.CANCELLED
    ) {
      throw new AgentOSError('任务尚未完成', ErrorCode.INVALID_PARAMETER);
    }
    return {
      id: task.id,
      status: task.status,
      output: task.output,
      error: task.error,
      startTime: task.createdAt,
      endTime: task.updatedAt,
      duration: 0,
    };
  }

  /**
   * 批量提交多个任务
   * @param descriptions - 任务描述列表
   */
  async batchSubmit(descriptions: string[]): Promise<Task[]> {
    const tasks: Task[] = [];
    for (const desc of descriptions) {
      const task = await this.submit(desc);
      tasks.push(task);
    }
    return tasks;
  }

  /**
   * 获取任务总数（sched.get_stats.total_tasks）
   */
  async count(): Promise<number> {
    const data = await this.api.rpc<Record<string, unknown>>('sched.get_stats');
    if (!data || typeof data !== 'object') {
      return 0;
    }
    return getInt64(data, 'total_tasks');
  }

  /**
   * 从 sched_d 的 task 对象解析 Task 结构
   */
  private parseTaskFromPayload(data: SchedTaskPayload, fallbackId: string): Task {
    const createdAtMs = typeof data.created_at_ms === 'number' ? data.created_at_ms : 0;
    const finishedAtMs = typeof data.finished_at_ms === 'number' ? data.finished_at_ms : 0;
    const createdAt = createdAtMs > 0 ? new Date(createdAtMs) : new Date();
    const updatedAt = finishedAtMs > 0 ? new Date(finishedAtMs) : createdAt;

    return {
      id: typeof data.task_id === 'string' && data.task_id !== '' ? data.task_id : fallbackId,
      // sched_d 提交后不回显 task_description，保持空串而不是伪造描述
      description: '',
      status: normalizeTaskStatus(getString(data as Record<string, unknown>, 'status')),
      priority: getInt64(data as Record<string, unknown>, 'priority'),
      output: getString(data as Record<string, unknown>, 'output'),
      error: getString(data as Record<string, unknown>, 'error'),
      metadata: getMap(data as Record<string, unknown>, 'metadata'),
      createdAt,
      updatedAt,
    };
  }

  /**
   * 延迟函数
   */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

/**
 * sched_d 状态串 → SDK TaskStatus
 *
 * 服务端用 "canceled"（单 l），SDK 枚举是 "cancelled"；越界状态由
 * task_json_build 回落为 "unknown"，这里按失败处理并保留原始 error 字段。
 */
function normalizeTaskStatus(status: string): TaskStatus {
  switch (status) {
    case 'pending':
      return TaskStatus.PENDING;
    case 'running':
      return TaskStatus.RUNNING;
    case 'completed':
      return TaskStatus.COMPLETED;
    case 'canceled':
    case 'cancelled':
      return TaskStatus.CANCELLED;
    case 'failed':
    default:
      return TaskStatus.FAILED;
  }
}
