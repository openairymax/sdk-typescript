// SPDX-FileCopyrightText: 2025-2026 SPHARX Ltd.
// SPDX-License-Identifier: AGPL-3.0-or-later OR Apache-2.0

// AgentRT TypeScript SDK - Skill Manager Module
// Version: 0.1.21
// Last updated: 2026-12-03
//
// 提供技能的加载、查询、执行、搜索等能力。
// 与服务端 tool_d 的真实 JSON-RPC 契约对齐（tool.list_tools /
// tool.get_tool / tool.execute_tool / tool.get_stats）；服务端不存在
// REST /api/v1/skills 资源路由，也没有 load/unload/update/delete 语义。

import { APIClient } from '../client';
import {
  Skill,
  SkillResult,
  SkillInfo,
  SkillStatus,
  ListOptions,
} from '../types';
import { AgentOSError, ErrorCode } from '../errors';
import { getString, validateRequiredString } from '../utils';

/** tool.list_tools 返回的裸数组元素（tool_registry_list_json） */
interface ToolDefinition {
  id?: unknown;
  name?: unknown;
  description?: unknown;
  executable?: unknown;
  cacheable?: unknown;
  available?: unknown;
  denied_reason?: unknown;
  input_schema?: unknown;
  params?: unknown;
  timeout_sec?: unknown;
  permission_rule?: unknown;
}

/** tool.execute_tool 返回体（业务失败也是 JSON-RPC success） */
interface ToolExecutePayload {
  success?: unknown;
  output?: unknown;
  exit_code?: unknown;
  err_code?: unknown;
  error_code?: unknown;
  err?: {
    class?: unknown;
    code?: unknown;
    diag?: unknown;
  };
}

/**
 * SkillExecuteRequest 批量执行时的单条请求
 */
export interface SkillExecuteRequest {
  /** 技能 ID */
  skillId: string;
  /** 参数 */
  parameters?: Record<string, unknown>;
}

/**
 * SkillManager 管理技能完整生命周期
 */
export class SkillManager {
  private api: APIClient;

  /**
   * 创建新的技能管理器实例
   * @param api - API 客户端
   */
  constructor(api: APIClient) {
    this.api = api;
  }

  /**
   * 加载指定技能到运行时
   *
   * tool_d 没有“加载态”：工具注册表常驻，list_tools 的 available 表示
   * 当前是否可用。这里以读取定义并校验可用性代替加载。
   * @param skillId - 技能 ID
   */
  async load(skillId: string): Promise<Skill> {
    return this.get(skillId);
  }

  /**
   * 获取指定技能的详细信息
   * @param skillId - 技能 ID
   */
  async get(skillId: string): Promise<Skill> {
    validateRequiredString(skillId, '技能ID');
    const def = await this.api.rpc<ToolDefinition>('tool.get_tool', { tool_id: skillId });
    return this.parseSkillFromDefinition(def, skillId);
  }

  /**
   * 执行指定技能
   * @param skillId - 技能 ID
   * @param parameters - 参数
   */
  async execute(
    skillId: string,
    parameters?: Record<string, unknown>,
  ): Promise<SkillResult> {
    validateRequiredString(skillId, '技能ID');
    const result = await this.api.rpc<ToolExecutePayload>('tool.execute_tool', {
      tool_id: skillId,
      params: parameters ?? {},
    });
    return this.parseSkillResult(result);
  }

  /**
   * 在指定会话上下文中执行技能
   *
   * tool.execute 不接受 session_id；会话上下文由 agent.run 侧持有，
   * 直接执行与持有会话无关的工具时没有额外语义。
   * @param skillId - 技能 ID
   * @param parameters - 参数
   * @param sessionId - 会话 ID
   */
  async executeWithContext(
    skillId: string,
    parameters: Record<string, unknown> | undefined,
    sessionId: string,
  ): Promise<SkillResult> {
    validateRequiredString(sessionId, '会话ID');
    return this.execute(skillId, parameters);
  }

  /**
   * 卸载指定技能，释放运行时资源
   *
   * tool_d 的注册表没有卸载/注销 RPC，显式拒绝而不是假装成功。
   * @param skillId - 技能 ID
   */
  async unload(skillId: string): Promise<void> {
    void skillId;
    throw new AgentOSError('tool_d 不提供技能卸载接口', ErrorCode.NOT_SUPPORTED);
  }

  /**
   * 列出技能，支持分页
   *
   * tool.list_tools 返回裸数组且没有分页参数：本地切页。
   * @param opts - 列表选项
   */
  async list(opts?: ListOptions): Promise<Skill[]> {
    const tools = await this.listDefinitions();
    const skills = tools.map((def) => this.parseSkillFromDefinition(def, ''));
    return paginate(skills, opts);
  }

  /**
   * 列出当前已加载的技能
   *
   * 服务端无“加载态”，available=true 的工具即当前可用技能。
   */
  async listLoaded(): Promise<Skill[]> {
    const tools = await this.listDefinitions();
    return tools
      .filter((def) => def.available !== false)
      .map((def) => this.parseSkillFromDefinition(def, ''));
  }

  /**
   * 注册新的技能
   *
   * tool.register 强制要求 executable（可执行文件路径），而 SDK 的注册
   * 签名只有名称/描述/参数；用名称充当路径会把任意名字当程序执行，
   * 因此显式拒绝并给出原始 RPC 入口。
   * @param name - 技能名称
   * @param description - 描述
   * @param parameters - 参数定义
   */
  async register(
    name: string,
    description: string,
    parameters?: Record<string, unknown>,
  ): Promise<Skill> {
    void name;
    void description;
    void parameters;
    throw new AgentOSError(
      'tool.register 需要 executable 路径，SDK 签名未提供；' +
        '请使用 api.rpc("tool.register", { tool: {...} })',
      ErrorCode.NOT_SUPPORTED,
    );
  }

  /**
   * 更新指定技能的描述和参数
   *
   * tool_d 没有更新 RPC（注册后定义不可变），显式拒绝。
   * @param skillId - 技能 ID
   * @param description - 描述
   * @param parameters - 参数定义
   */
  async update(
    skillId: string,
    description: string,
    parameters?: Record<string, unknown>,
  ): Promise<Skill> {
    void skillId;
    void description;
    void parameters;
    throw new AgentOSError('tool_d 不提供技能更新接口', ErrorCode.NOT_SUPPORTED);
  }

  /**
   * 删除指定技能
   *
   * tool_d 没有注销/删除 RPC，显式拒绝。
   * @param skillId - 技能 ID
   */
  async delete(skillId: string): Promise<void> {
    void skillId;
    throw new AgentOSError('tool_d 不提供技能删除接口', ErrorCode.NOT_SUPPORTED);
  }

  /**
   * 获取指定技能的只读元信息
   * @param skillId - 技能 ID
   */
  async getInfo(skillId: string): Promise<SkillInfo> {
    validateRequiredString(skillId, '技能ID');
    const def = await this.api.rpc<ToolDefinition>('tool.get_tool', { tool_id: skillId });
    return {
      name: getString(def as Record<string, unknown>, 'name'),
      description: getString(def as Record<string, unknown>, 'description'),
      // tool_d 不维护版本号，固定按注册表首版返回
      version: '1.0.0',
      parameters: extractParameters(def),
    };
  }

  /**
   * 验证技能参数是否合法
   *
   * 服务端没有独立的 validate RPC。tool.get_tool 回的 params 只有
   * name/schema，不携带必填标记；必填口径只经 tool.list_tools 的
   * input_schema.required 暴露（与执行期 tool_d validator 同源），故按 id
   * 取目录项做必填校验，其余交由执行期裁决。
   * @param skillId - 技能 ID
   * @param parameters - 参数
   */
  async validate(
    skillId: string,
    parameters: Record<string, unknown>,
  ): Promise<{ valid: boolean; errors: string[] }> {
    validateRequiredString(skillId, '技能ID');
    const def = (await this.listDefinitions()).find((t) => t.id === skillId);
    if (!def) {
      // 目录只含可见工具：不存在与被策略拒绝都不可执行，同一口径
      throw new AgentOSError(`技能不存在或不可见: ${skillId}`, ErrorCode.NOT_FOUND);
    }
    const errors: string[] = [];
    const schema = def.input_schema;
    if (schema && typeof schema === 'object') {
      const required = (schema as Record<string, unknown>)['required'];
      if (Array.isArray(required)) {
        for (const key of required) {
          if (typeof key === 'string' && !(key in parameters)) {
            errors.push(`缺少必填参数: ${key}`);
          }
        }
      }
    }
    return { valid: errors.length === 0, errors };
  }

  /**
   * 获取技能总数
   */
  async count(): Promise<number> {
    const tools = await this.listDefinitions();
    return tools.length;
  }

  /**
   * 获取已加载技能数（可用工具数）
   */
  async countLoaded(): Promise<number> {
    const tools = await this.listDefinitions();
    return tools.filter((def) => def.available !== false).length;
  }

  /**
   * 搜索技能（按名称/描述子串匹配，服务端无检索 RPC）
   * @param query - 搜索查询
   * @param topK - 返回数量
   */
  async search(query: string, topK: number = 10): Promise<Skill[]> {
    validateRequiredString(query, '搜索查询');
    if (topK <= 0) {
      topK = 10;
    }
    const needle = query.toLowerCase();
    const tools = await this.listDefinitions();
    return tools
      .filter((def) => {
        const name = typeof def.name === 'string' ? def.name.toLowerCase() : '';
        const desc = typeof def.description === 'string' ? def.description.toLowerCase() : '';
        return name.includes(needle) || desc.includes(needle);
      })
      .slice(0, topK)
      .map((def) => this.parseSkillFromDefinition(def, ''));
  }

  /**
   * 批量执行多个技能
   * @param requests - 执行请求列表
   */
  async batchExecute(requests: SkillExecuteRequest[]): Promise<SkillResult[]> {
    const results: SkillResult[] = [];
    for (const req of requests) {
      const result = await this.execute(req.skillId, req.parameters);
      results.push(result);
    }
    return results;
  }

  /**
   * 获取指定技能的执行统计数据
   *
   * tool.get_stats 只有 daemon 级全局统计，没有按工具的维度；返回全局
   * 数字会误导调用方，因此显式拒绝。
   * @param skillId - 技能 ID
   */
  async getStats(skillId: string): Promise<Record<string, number>> {
    void skillId;
    throw new AgentOSError('tool_d 只提供全局统计，不提供单技能统计', ErrorCode.NOT_SUPPORTED);
  }

  /** 读取工具定义列表（tool.list_tools 返回裸数组） */
  private async listDefinitions(): Promise<ToolDefinition[]> {
    const tools = await this.api.rpc<ToolDefinition[]>('tool.list_tools');
    return Array.isArray(tools) ? tools : [];
  }

  /**
   * 从 tool_d 工具定义解析 Skill 结构
   */
  private parseSkillFromDefinition(def: ToolDefinition, fallbackId: string): Skill {
    const id =
      typeof def?.id === 'string' && def.id !== '' ? def.id : fallbackId;
    return {
      id,
      name: typeof def?.name === 'string' ? def.name : id,
      // tool_d 不维护版本号
      version: '1.0.0',
      description: typeof def?.description === 'string' ? def.description : '',
      // available=false 表示被策略拒绝，映射为非活跃
      status: def?.available === false ? SkillStatus.INACTIVE : SkillStatus.ACTIVE,
      parameters: extractParameters(def),
      metadata:
        typeof def?.denied_reason === 'string' && def.denied_reason !== ''
          ? { deniedReason: def.denied_reason }
          : undefined,
      createdAt: new Date(),
    };
  }

  /**
   * 从 tool.execute_tool 结果解析 SkillResult
   *
   * 工具业务失败仍是 JSON-RPC success：success=0 且 err 携带 class/diag。
   */
  private parseSkillResult(result: ToolExecutePayload): SkillResult {
    if (!result || typeof result !== 'object') {
      throw new AgentOSError('技能执行响应格式异常', ErrorCode.INVALID_RESPONSE);
    }
    const ok = result.success === true || result.success === 1;
    let error: string | undefined;
    if (!ok) {
      if (result.err && typeof result.err === 'object') {
        const diag = typeof result.err.diag === 'string' ? result.err.diag : '';
        const cls = typeof result.err.class === 'string' ? result.err.class : '';
        error = diag || cls || '工具执行失败';
      } else if (typeof result.error_code === 'number') {
        error = `工具执行失败（错误码 ${result.error_code}）`;
      } else {
        error = '工具执行失败';
      }
    }
    return {
      success: ok,
      output: result.output,
      error,
    };
  }
}

/** 工具参数定义：优先 input_schema，其次把 params 数组折叠为 name→schema。 */
function extractParameters(def: ToolDefinition): Record<string, unknown> | undefined {
  if (def?.input_schema && typeof def.input_schema === 'object') {
    return def.input_schema as Record<string, unknown>;
  }
  if (Array.isArray(def?.params)) {
    const out: Record<string, unknown> = {};
    for (const item of def.params) {
      if (item && typeof item === 'object') {
        const entry = item as Record<string, unknown>;
        if (typeof entry['name'] === 'string' && entry['name'] !== '') {
          out[entry['name']] = entry['schema'];
        }
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return undefined;
}

/** 按 ListOptions.pagination 切页（默认第 1 页、每页 20）。 */
function paginate(skills: Skill[], opts?: ListOptions): Skill[] {
  const page = opts?.pagination?.page ?? 1;
  const pageSize = opts?.pagination?.pageSize ?? 20;
  const offset = (Math.max(page, 1) - 1) * Math.max(pageSize, 1);
  return skills.slice(offset, offset + Math.max(pageSize, 1));
}
