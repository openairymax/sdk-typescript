﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿// SPDX-FileCopyrightText: 2026 SPHARX Ltd.
// SPDX-License-Identifier: AGPL-3.0-or-later OR Apache-2.0
/**
 * @file protocol.ts
 * @brief AgentRT TypeScript SDK — Protocol Client Module
 *
 * Provides multi-protocol client support for communicating via:
 * - JSON-RPC 2.0 (default)
 * - MCP (Model Context Protocol) v1.0
 * - A2A (Agent-to-Agent) v0.3
 * - OpenAI API compatible
 *
 * @since 3.0.0
 */

import axios, { AxiosInstance } from 'axios';
import { Readable } from 'stream';
import { AgentOSError, ErrorCode, NetworkError, TimeoutError, HttpError } from './errors';
import { newConfig, withEndpoint, manager } from './config';

// ============================================================================
// Types
// ============================================================================

/** Supported protocol types */
export enum ProtocolType {
  JSONRPC = 'jsonrpc',
  MCP = 'mcp',
  A2A = 'a2a',
  OPENAI = 'openai',
  AUTO_DETECT = 'auto',
}

export interface ProtocolConfigOptions {
  protocolType?: ProtocolType;
  endpoint?: string;
  apiKey?: string;
  timeout?: number;
  retryCount?: number;
  retryDelay?: number;
  enableStreaming?: boolean;
  headers?: Record<string, string>;
}

/** Result of automatic protocol detection */
export interface ProtocolDetectionResult {
  detectedType: ProtocolType;
  typeName: string;
  confidence: number;
  isStreaming: boolean;
  hasBinaryPayload: boolean;
}

/** Result of a connection test to a protocol endpoint */
export interface ConnectionTestResult {
  protocol: string;
  status: string;
  statusCode?: number;
  latencyMs?: number;
  error?: string;
}

/** Protocol capability information */
export interface ProtocolCapabilities {
  name: string;
  version: string;
  supportedMethods: string[];
  features: string[];
  streamingSupported: boolean;
  authenticationRequired: boolean;
}

// ============================================================================
// Protocol Client Class
// ============================================================================

/**
 * Unified multi-protocol client for AgentRT.
 *
 * Provides a single interface for communicating via JSON-RPC, MCP, A2A,
 * or OpenAI-compatible endpoints. Automatically handles message format
 * transformation between protocols.
 *
 * @example
 * ```typescript
 * const client = new ProtocolClient({ protocolType: ProtocolType.AUTO_DETECT });
 * const result = await client.sendRequest('skill.execute', { name: 'echo' });
 * ```
 */
export class ProtocolClient {
  private config: manager & { protocolType: ProtocolType; retryCount: number; retryDelay: number; enableStreaming: boolean };
  private httpClient: AxiosInstance;
  private stats: { requestsSent: number; transformations: number };

  constructor(options: ProtocolConfigOptions = {}) {
    const baseConfig = options.endpoint ? newConfig(withEndpoint(options.endpoint)) : newConfig();

    this.config = {
      ...baseConfig,
      protocolType: options.protocolType ?? ProtocolType.JSONRPC,
      retryCount: options.retryCount ?? 3,
      retryDelay: options.retryDelay ?? 1000,
      enableStreaming: options.enableStreaming ?? false,
    };

    this.httpClient = axios.create({
      baseURL: this.config.endpoint,
      timeout: this.config.timeout ?? 30000,
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...(options.headers ?? {}),
      },
    });

    // Add auth interceptor
    if (options.apiKey) {
      this.httpClient.interceptors.request.use((config) => {
        config.headers.Authorization = `Bearer ${options.apiKey}`;
        return config;
      });
    }

    // Add response interceptor for error handling
    this.httpClient.interceptors.response.use(
      (response) => response,
      (error) => {
        if (error.response?.status && error.response.status >= 400) {
          throw new HttpError(
            typeof error.response.data === 'string'
              ? error.response.data
              : JSON.stringify(error.response.data)?.slice(0, 200) ?? 'HTTP Error',
            error.response.status,
          );
        }
        if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
          throw new TimeoutError(error.message);
        }
        throw new NetworkError(error.message);
      },
    );

    this.stats = { requestsSent: 0, transformations: 0 };
  }

  /**
   * Auto-detect the appropriate protocol by querying the gateway.
   *
   * 网关只提供 JSON-RPC 2.0（POST /）与 SSE（/api/v1/agent/run/stream），
   * 没有协议注册表端点。因此以 GET /health 是否可达作为唯一判据：
   * 可达即确认 JSON-RPC，不可达则置信度为 0 而不是伪造 50。
   */
  async detectProtocol(): Promise<ProtocolDetectionResult> {
    try {
      await this.httpClient.get('/health', { timeout: 10000 });
      return {
        detectedType: ProtocolType.JSONRPC,
        typeName: 'jsonrpc',
        confidence: 100,
        isStreaming: true,
        hasBinaryPayload: false,
      };
    } catch {
      return {
        detectedType: ProtocolType.JSONRPC,
        typeName: 'jsonrpc',
        confidence: 0,
        isStreaming: false,
        hasBinaryPayload: false,
      };
    }
  }

  /**
   * Send a unified request through the configured protocol.
   */
  async sendRequest(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const payload = this.buildRequestPayload(method, params);
    const urlPath = this.getUrlPath();

    this.stats.requestsSent++;
    let lastError: Error | null = null;
    let delay = this.config.retryDelay;

    for (let attempt = 0; attempt <= this.config.retryCount; attempt++) {
      try {
        const response = await this.httpClient.post(urlPath, payload);

        if (this.config.protocolType !== ProtocolType.JSONRPC) {
          this.stats.transformations++;
        }

        return response.data;
      } catch (e: unknown) {
        lastError = e instanceof Error ? e : new Error(String(e));
        if (!this.isRetryableError(e)) break;
        if (attempt < this.config.retryCount) {
          await this.sleep(delay);
          delay *= 2;
        }
      }
    }

    throw lastError ?? new Error('All retries exhausted');
  }

  /**
   * Send a streaming request and deliver chunks via callback.
   *
   * 网关唯一的流式入口是 POST /api/v1/agent/run/stream，请求体形状为
   * `{"method":"agent.run_stream"|"task.submit_stream","params":{...}}`，
   * 响应为逐帧 SSE（`data: <json>\n\n`），没有 event 行与 [DONE]。
   */
  async streamRequest(
    method: string,
    params: Record<string, unknown> = {},
    onChunk: (chunk: Buffer) => void | Promise<void>,
  ): Promise<void> {
    if (!this.config.enableStreaming) {
      const result = await this.sendRequest(method, params);
      await onChunk(Buffer.from(JSON.stringify(result)));
      return;
    }
    if (this.config.protocolType !== ProtocolType.JSONRPC) {
      throw new AgentOSError('网关仅提供 JSON-RPC SSE 流', ErrorCode.NOT_SUPPORTED);
    }

    const streamMethod = mapStreamMethod(method);
    if (!streamMethod) {
      throw new AgentOSError(
        `网关不支持流式方法 ${method}（仅 agent.run / task.submit）`,
        ErrorCode.NOT_SUPPORTED,
      );
    }

    const response = await this.httpClient.post(
      '/api/v1/agent/run/stream',
      { method: streamMethod, params },
      {
        responseType: 'stream',
        headers: { Accept: 'text/event-stream' },
      },
    );

    const stream: Readable = response.data;
    return new Promise<void>((resolve, reject) => {
      /* 帧边界与 TCP 分块无关：一次 data 可能只有半帧，也可能粘多帧。
       * 按空行切帧、剥掉 "data: " 前缀后只把 JSON 载荷交给 onChunk；没有
       * data 行的帧（event:/id:/注释）跳过。按字符串而非字节缓冲，多字节
       * UTF-8 跨分块由解码器拼接。流结束时未以空行收尾的残帧按 SSE 语义
       * 丢弃（网关每帧都是一次完整写入，残帧只可能是截断的坏帧）。 */
      let pending = '';
      let chain: Promise<void> = Promise.resolve();
      stream.setEncoding('utf8');
      stream.on('data', (text: string) => {
        pending += text;
        for (let sep = pending.indexOf('\n\n'); sep !== -1; sep = pending.indexOf('\n\n')) {
          const frame = pending.slice(0, sep);
          pending = pending.slice(sep + 2);
          const payload = sseFrameData(frame);
          if (payload === null) continue;
          /* 逐帧串行交付保持顺序；消费方同步/异步失败都落在链上，流结束
           * 时汇总为 reject（若在 data 回调里直接 reject，end 事件可能先到
           * 而把失败吞成 resolve）。no-op catch 只为避免 end 前的未处理
           * rejection 告警，失败仍由链尾带出。 */
          chain = chain.then(() => onChunk(Buffer.from(payload)));
          chain.catch(() => {});
        }
      });
      stream.on('end', () => chain.then(resolve, reject));
      stream.on('error', reject);
    });
  }

  /**
   * Query available protocols from the gateway.
   *
   * 网关没有协议注册表端点；它只实现 JSON-RPC 2.0，故如实返回唯一项。
   */
  async listProtocols(): Promise<string[]> {
    return [ProtocolType.JSONRPC];
  }

  /**
   * Test connectivity to a specific protocol endpoint.
   *
   * 只有 JSON-RPC 能被探测（GET /health）；其余协议名直接标记为不支持，
   * 不去请求不存在的 /api/v1/protocols/<name>/test。
   */
  async testConnection(protocolName: string): Promise<ConnectionTestResult> {
    if (protocolName !== ProtocolType.JSONRPC && protocolName !== 'gateway') {
      return {
        protocol: protocolName,
        status: 'unsupported',
        error: '网关仅提供 JSON-RPC 2.0',
      };
    }

    const startTime = Date.now();
    try {
      const response = await this.httpClient.get('/health', { timeout: 10000 });
      return {
        protocol: protocolName,
        status: response.status < 400 ? 'ok' : 'error',
        statusCode: response.status,
        latencyMs: Math.round(Date.now() - startTime),
      };
    } catch (e: unknown) {
      return {
        protocol: protocolName,
        status: 'error',
        latencyMs: Math.round(Date.now() - startTime),
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  /**
   * Get capabilities of a specific protocol adapter.
   *
   * 能力清单是网关真实 RPC 方法名的静态描述（服务端无 capabilities 端点）。
   */
  async getCapabilities(protocolName: string): Promise<ProtocolCapabilities> {
    if (protocolName !== ProtocolType.JSONRPC && protocolName !== 'gateway') {
      throw new AgentOSError(
        `网关未提供 ${protocolName} 协议适配`,
        ErrorCode.NOT_SUPPORTED,
      );
    }
    return {
      name: ProtocolType.JSONRPC,
      version: '2.0',
      supportedMethods: [
        'sched.schedule_task',
        'sched.get_task',
        'sched.cancel',
        'sched.get_stats',
        'mem.write',
        'mem.get',
        'mem.search',
        'mem.recent',
        'mem.delete',
        'mem.count',
        'mem.evolve',
        'mem.get_stats',
        'tool.list_tools',
        'tool.get_tool',
        'tool.execute_tool',
        'tool.register',
        'agent.run',
        'agent.cancel',
        'agent.turns',
      ],
      features: ['json-rpc-over-http', 'sse-stream'],
      streamingSupported: true,
      authenticationRequired: false,
    };
  }

  /**
   * Get internal statistics about this client instance.
   */
  getStats(): { requestsSent: number; transformations: number } {
    return { ...this.stats };
  }

  // ==========================================================================
  // Private helpers
  // ==========================================================================

  /**
   * JSON-RPC 唯一入口是 POST /（网关 JSON-RPC 2.0 路由）；
   * OpenAI/MCP/A2A 路由在网关上不存在，显式拒绝而不是打出 404。
   */
  private getUrlPath(): string {
    switch (this.config.protocolType) {
      case ProtocolType.OPENAI:
      case ProtocolType.MCP:
      case ProtocolType.A2A:
        throw new AgentOSError(
          `网关未提供 ${this.config.protocolType} 适配路由，仅支持 JSON-RPC 2.0`,
          ErrorCode.NOT_SUPPORTED,
        );
      default:
        return '/';
    }
  }

  private buildRequestPayload(method: string, params: Record<string, unknown>): Record<string, unknown> {
    switch (this.config.protocolType) {
      case ProtocolType.OPENAI: {
        const { messages = [], model = 'gpt-4o', temperature = 0.7, maxTokens = 2048, ...rest } = params;
        return { model, messages, temperature, max_tokens: maxTokens, stream: this.config.enableStreaming };
      }
      case ProtocolType.MCP: {
        const mcpMethod = method.includes('.') ? method.split('.').pop()! : method;
        return { protocol: 'mcp', version: '1.0', method: mcpMethod, params };
      }
      case ProtocolType.A2A: {
        const mapping: Record<string, string> = { 'agent.list': 'agent/discover', 'task.create': 'task/delegate' };
        const a2aMethod = mapping[method] ?? method;
        return { protocol: 'a2a', version: '0.3', method: a2aMethod, params };
      }
      default:
        return { jsonrpc: '2.0', id: `req_${Date.now()}`, method, params };
    }
  }

  private isRetryableError(e: unknown): boolean {
    if (e instanceof TimeoutError || e instanceof NetworkError) return true;
    if (e instanceof HttpError && e.statusCode >= 500) return true;
    if (e instanceof HttpError && e.statusCode === 429) return true;
    return false;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

/**
 * 从一个完整 SSE 帧（不含结尾空行）取 data 载荷：按 SSE 语义拼接全部
 * data 行（多行以 \n 连接，值首的一个空格去掉），无 data 行返回 null。
 */
function sseFrameData(frame: string): string | null {
  const lines: string[] = [];
  for (const raw of frame.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (!line.startsWith('data:')) continue;
    lines.push(line.startsWith('data: ') ? line.slice(6) : line.slice(5));
  }
  return lines.length > 0 ? lines.join('\n') : null;
}

/**
 * 将 SDK 侧方法名映射为网关 SSE 端点接受的 method
 * （服务端仅实现 agent.run_stream 与 task.submit_stream）。
 */
function mapStreamMethod(method: string): string | null {
  const mapping: Record<string, string> = {
    'agent.run': 'agent.run_stream',
    'agent.run_stream': 'agent.run_stream',
    'task.submit': 'task.submit_stream',
    'task.submit_stream': 'task.submit_stream',
  };
  return mapping[method] ?? null;
}

// ============================================================================
// Convenience factory functions
// ============================================================================

/**
 * Create a ProtocolClient with auto-detection enabled.
 */
export function createProtocolClient(options?: ProtocolConfigOptions): ProtocolClient {
  return new ProtocolClient({ ...options, protocolType: ProtocolType.AUTO_DETECT });
}

/**
 * Create a ProtocolClient optimized for MCP protocol.
 */
export function createMCPClient(endpoint: string): ProtocolClient {
  return new ProtocolClient({ endpoint, protocolType: ProtocolType.MCP });
}

/**
 * Create a ProtocolClient optimized for OpenAI API.
 */
export function createOpenAIClient(endpoint: string, apiKey: string): ProtocolClient {
  return new ProtocolClient({ endpoint, apiKey, protocolType: ProtocolType.OPENAI });
}
