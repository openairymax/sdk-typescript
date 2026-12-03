// SPDX-FileCopyrightText: 2025-2026 SPHARX Ltd.
// SPDX-License-Identifier: AGPL-3.0-or-later OR Apache-2.0

// AgentRT TypeScript SDK
// Version: 0.1.21
// Last updated: 2026-03-24
//
// 提供 TypeScript 接口与 AgentRT 系统交互。
// 包含任务管理、记忆操作、会话管理、技能加载功能。
// 与 Go SDK 结构保持一致。

/**
 * AgentRT TypeScript SDK
 *
 * 模块化结构：
 * - agentrt.ts: 主入口，提供 AgentRT 类
 * - manager.ts: 配置管理
 * - errors.ts: 错误定义
 * - client/: HTTP 客户端层
 * - modules/: 业务模块层 (task, memory, session, skill)
 * - plugin.ts: 插件系统
 * - telemetry.ts: 进程内遥测
 * - types/: 类型定义
 * - utils/: 工具函数
 */

// 主入口
export { AgentRT, createAgentRT } from './agentrt';

// 客户端
export { Client, APIClient, MockClient } from './client';

// 配置
export {
  manager,
  ConfigOption,
  newConfig,
  newConfigFromEnv,
  defaultConfig,
  validateConfig,
  cloneConfig,
  mergeConfig,
  withEndpoint,
  withTimeout,
  withMaxRetries,
  withRetryDelay,
  withAPIKey,
  withUserAgent,
  withDebug,
  withLogLevel,
  withMaxConnections,
  withHeaders,
} from './manager';

// 模块管理器
export { TaskManager } from './modules/task';
export { MemoryManager, MemoryWriteItem } from './modules/memory';
export { SessionManager } from './modules/session';
export { SkillManager, SkillExecuteRequest } from './modules/skill';

// 协议客户端
export * from './protocol';

// 类型
export * from './types';

// 错误
export * from './errors';

// 插件系统
export * from './plugin';

// 遥测（SpanStatus 统一由 ./types 导出，此处不重复）
export { MetricPoint, Span, Meter, Tracer, Telemetry } from './telemetry';

// Syscall 绑定
export {
  SyscallNamespace,
  SyscallRequest,
  SyscallResponse,
  SyscallBinding,
  HttpSyscallBinding,
  TaskSyscall,
  MemorySyscall,
  SessionSyscall,
  SkillSyscall,
  AgentSyscall,
} from './syscall';

// 工具函数
export * from './utils';
