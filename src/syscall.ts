// SPDX-FileCopyrightText: 2025-2026 SPHARX Ltd.
// SPDX-License-Identifier: AGPL-3.0-or-later OR Apache-2.0

import { AgentOSError, newError, ErrorCode } from './errors';

export enum SyscallNamespace {
  TASK = 'task',
  MEMORY = 'memory',
  SESSION = 'session',
  SKILL = 'skill',
  AGENT = 'agent',
  TELEMETRY = 'telemetry',
}

export interface SyscallRequest {
  namespace: SyscallNamespace;
  operation: string;
  params?: Record<string, unknown>;
}

export interface SyscallResponse {
  success: boolean;
  data?: Record<string, unknown>;
  error?: string;
  error_code?: string;
}

export abstract class SyscallBinding {
  abstract invoke(request: SyscallRequest): Promise<SyscallResponse>;
}

/**
 * 系统调用 (命名空间.操作) → 网关 JSON-RPC 方法
 *
 * 网关没有 /api/v1/syscall/<ns> 路由，真实入口是 POST / 的 JSON-RPC；
 * 没有对应能力的操作映射为 null，调用时显式抛 NOT_SUPPORTED。
 */
const SYSCALL_RPC_METHOD: Record<string, string | null> = {
  'task.submit': 'sched.schedule_task',
  'task.query': 'sched.get_task',
  'task.cancel': 'sched.cancel',
  'task.wait': null,
  'memory.write': 'mem.write',
  'memory.read': 'mem.get',
  'memory.get': 'mem.get',
  'memory.search': 'mem.search',
  'memory.delete': 'mem.delete',
  'session.create': null,
  'session.get': null,
  'session.close': 'agent.run_cancel',
  'session.list': null,
  'session.set_context': null,
  'session.get_context': null,
  'skill.load': 'tool.get_tool',
  'skill.execute': 'tool.execute_tool',
  'skill.unload': null,
  'skill.list': 'tool.list_tools',
  'agent.spawn': null,
  'agent.terminate': null,
  'agent.invoke': null,
};

/** JSON-RPC 响应信封（网关服务端实现） */
interface JsonRpcEnvelope {
  jsonrpc?: string;
  id?: string | number | null;
  result?: unknown;
  error?: { code: number; message?: string; data?: unknown };
}

export class HttpSyscallBinding extends SyscallBinding {
  private baseUrl: string;
  private defaultHeaders: Record<string, string>;

  constructor(baseUrl: string, options?: { apiKey?: string; timeout?: number }) {
    super();
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.defaultHeaders = {
      'Content-Type': 'application/json',
    };
    if (options?.apiKey) {
      this.defaultHeaders['Authorization'] = `Bearer ${options.apiKey}`;
    }
  }

  async invoke(request: SyscallRequest): Promise<SyscallResponse> {
    const key = `${request.namespace}.${request.operation}`;
    const method = SYSCALL_RPC_METHOD[key];
    if (!method) {
      throw newError(
        ErrorCode.NOT_SUPPORTED,
        `网关不支持系统调用 ${key}（无对应 JSON-RPC 方法）`,
      );
    }

    const envelope = {
      jsonrpc: '2.0',
      id: `syscall-${Date.now()}-${Math.floor(Math.random() * 1000000)}`,
      method,
      params: buildSyscallParams(request),
    };

    try {
      const response = await fetch(`${this.baseUrl}/`, {
        method: 'POST',
        headers: this.defaultHeaders,
        body: JSON.stringify(envelope),
      });

      if (!response.ok) {
        throw newError(
          ErrorCode.SERVER_ERROR,
          `Syscall HTTP ${response.status}: ${request.operation}`,
        );
      }

      const payload = (await response.json()) as JsonRpcEnvelope;
      // JSON-RPC 错误仍回 HTTP 200，必须检查信封 error 字段
      if (payload?.error) {
        return {
          success: false,
          error: payload.error.message ?? `JSON-RPC ${method} 调用失败`,
          error_code: rpcCodeToErrorCode(payload.error.code),
        };
      }
      return wrapSyscallResult(payload?.result);
    } catch (err) {
      if (err instanceof AgentOSError) {
        throw err;
      }
      throw newError(ErrorCode.NETWORK_ERROR, `Syscall network error: ${(err as Error).message}`);
    }
  }
}

/**
 * 把 SDK 的系统调用参数整形为网关真实 RPC 参数
 * （例如 task.submit 需要嵌套在 task 对象里，memory.write 用 data 字段）。
 */
function buildSyscallParams(request: SyscallRequest): Record<string, unknown> {
  const params = request.params ?? {};
  switch (`${request.namespace}.${request.operation}`) {
    case 'task.submit':
      return { task: { task_description: params['description'] } };
    case 'task.query':
    case 'task.cancel':
      return { task_id: params['task_id'] };
    case 'memory.write':
      return { data: params['content'], metadata: params['metadata'] ?? {} };
    case 'memory.read':
    case 'memory.get':
    case 'memory.delete':
      return { record_id: params['memory_id'] };
    case 'memory.search':
      return { query: params['query'], limit: params['top_k'] };
    case 'session.close':
      return { session_id: params['session_id'] };
    case 'skill.load':
      return { tool_id: params['skill_name'] };
    case 'skill.execute':
      return { tool_id: params['skill_id'], params: params['params'] ?? {} };
    case 'skill.list':
      return {};
    default:
      return params;
  }
}

/** 把 JSON-RPC result 装进 SyscallResponse（数组用 items 承载） */
function wrapSyscallResult(result: unknown): SyscallResponse {
  if (result === null || result === undefined) {
    return { success: true };
  }
  if (Array.isArray(result)) {
    return { success: true, data: { items: result } };
  }
  if (typeof result === 'object') {
    return { success: true, data: result as Record<string, unknown> };
  }
  return { success: true, data: { value: result } };
}

/** JSON-RPC 错误码 → SDK 错误码（与 client/client.ts 的口径一致） */
function rpcCodeToErrorCode(code: number): string {
  switch (code) {
    case -32700:
      return ErrorCode.PARSE_ERROR;
    case -32600:
    case -32602:
      return ErrorCode.INVALID_PARAMETER;
    case -32601:
      return ErrorCode.NOT_SUPPORTED;
    case -32005:
      return ErrorCode.NOT_FOUND;
    default:
      return ErrorCode.SERVER_ERROR;
  }
}

export class TaskSyscall {
  constructor(private binding: SyscallBinding) {}

  async submit(description: string): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.TASK,
      operation: 'submit',
      params: { description },
    });
  }

  async query(taskId: string): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.TASK,
      operation: 'query',
      params: { task_id: taskId },
    });
  }

  async wait(taskId: string, timeoutMs: number = 0): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.TASK,
      operation: 'wait',
      params: { task_id: taskId, timeout_ms: timeoutMs },
    });
  }

  async cancel(taskId: string): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.TASK,
      operation: 'cancel',
      params: { task_id: taskId },
    });
  }
}

export class MemorySyscall {
  constructor(private binding: SyscallBinding) {}

  async write(content: string, metadata?: Record<string, unknown>): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.MEMORY,
      operation: 'write',
      params: { content, metadata },
    });
  }

  async read(memoryId: string): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.MEMORY,
      operation: 'read',
      params: { memory_id: memoryId },
    });
  }

  async get(memoryId: string): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.MEMORY,
      operation: 'get',
      params: { memory_id: memoryId },
    });
  }

  async search(query: string, topK: number = 5): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.MEMORY,
      operation: 'search',
      params: { query, top_k: topK },
    });
  }

  async delete(memoryId: string): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.MEMORY,
      operation: 'delete',
      params: { memory_id: memoryId },
    });
  }
}

export class SessionSyscall {
  constructor(private binding: SyscallBinding) {}

  async create(): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.SESSION,
      operation: 'create',
    });
  }

  async get(sessionId: string): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.SESSION,
      operation: 'get',
      params: { session_id: sessionId },
    });
  }

  async close(sessionId: string): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.SESSION,
      operation: 'close',
      params: { session_id: sessionId },
    });
  }

  async list(): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.SESSION,
      operation: 'list',
    });
  }

  async setContext(sessionId: string, key: string, value: unknown): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.SESSION,
      operation: 'set_context',
      params: { session_id: sessionId, key, value },
    });
  }

  async getContext(sessionId: string, key: string): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.SESSION,
      operation: 'get_context',
      params: { session_id: sessionId, key },
    });
  }
}

export class SkillSyscall {
  constructor(private binding: SyscallBinding) {}

  async load(skillName: string): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.SKILL,
      operation: 'load',
      params: { skill_name: skillName },
    });
  }

  async execute(skillId: string, params: Record<string, unknown>): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.SKILL,
      operation: 'execute',
      params: { skill_id: skillId, params },
    });
  }

  async unload(skillId: string): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.SKILL,
      operation: 'unload',
      params: { skill_id: skillId },
    });
  }

  async list(): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.SKILL,
      operation: 'list',
    });
  }
}

export class AgentSyscall {
  constructor(private binding: SyscallBinding) {}

  async spawn(spec: Record<string, unknown>): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.AGENT,
      operation: 'spawn',
      params: { spec },
    });
  }

  async terminate(agentId: string): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.AGENT,
      operation: 'terminate',
      params: { agent_id: agentId },
    });
  }

  async invoke(agentId: string, method: string, args: Record<string, unknown>): Promise<SyscallResponse> {
    return this.binding.invoke({
      namespace: SyscallNamespace.AGENT,
      operation: 'invoke',
      params: { agent_id: agentId, method, args },
    });
  }
}
