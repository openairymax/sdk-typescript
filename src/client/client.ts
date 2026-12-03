// SPDX-FileCopyrightText: 2025-2026 SPHARX Ltd.
// SPDX-License-Identifier: AGPL-3.0-or-later OR Apache-2.0

// AgentRT TypeScript SDK - HTTP Client
// Version: 0.1.21
// Last updated: 2026-04-05
//
// 提供 HTTP 通信层、APIClient 接口定义和重试机制。
// 与 Go SDK client/client.go 保持一致。

import axios, { AxiosInstance, AxiosRequestConfig, AxiosResponse, AxiosError } from 'axios';
import { manager } from '../manager';
import {
  APIResponse,
  HealthStatus,
  Metrics,
  RequestOptions,
  RequestOption,
} from '../types';
import {
  AgentOSError,
  ErrorCode,
  ErrorCodeType,
  NetworkError,
  TimeoutError,
  HttpError,
  httpStatusToErrorCode,
} from '../errors';
import { getLogger } from '../utils/logger';

/** 响应体最大允许大小（10MB） */
const MAX_RESPONSE_BODY_SIZE = 10 * 1024 * 1024;

/**
 * APIClient 定义所有 Manager 共同依赖的 HTTP 通信接口
 * 与 Go SDK APIClient 接口保持一致
 */
export interface APIClient {
  /**
   * 执行 HTTP GET 请求
   * @param path - 请求路径
   * @param opts - 请求选项
   */
  get<T = APIResponse>(path: string, opts?: RequestOption[]): Promise<T>;

  /**
   * 执行 HTTP POST 请求
   * @param path - 请求路径
   * @param body - 请求体
   * @param opts - 请求选项
   */
  post<T = APIResponse>(path: string, body?: unknown, opts?: RequestOption[]): Promise<T>;

  /**
   * 执行 HTTP PUT 请求
   * @param path - 请求路径
   * @param body - 请求体
   * @param opts - 请求选项
   */
  put<T = APIResponse>(path: string, body?: unknown, opts?: RequestOption[]): Promise<T>;

  /**
   * 执行 HTTP DELETE 请求
   * @param path - 请求路径
   * @param opts - 请求选项
   */
  delete<T = APIResponse>(path: string, opts?: RequestOption[]): Promise<T>;

  /**
   * 以 JSON-RPC 2.0 调用 daemon 方法（POST /）
   *
   * 服务端真实契约是 `<命名空间>.<方法>`（如 `mem.write`、`sched.get_task`），
   * 由网关 JSON-RPC 入口转发；不存在 REST /api/v1/* 资源路由。
   *
   * @param method - 形如 `mem.write` 的方法名
   * @param params - 方法参数对象
   * @param opts - 请求选项
   * @returns 已解包的 result 字段
   */
  rpc<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    opts?: RequestOption[],
  ): Promise<T>;
}

/** JSON-RPC 2.0 响应信封（网关服务端实现） */
interface JsonRpcResponse<T> {
  jsonrpc?: string;
  id?: string | number | null;
  result?: T;
  error?: {
    code: number;
    message?: string;
    data?: unknown;
  };
}

/**
 * Client 是 AgentRT TypeScript SDK 的核心 HTTP 客户端
 * 与 Go SDK Client 结构体保持一致
 */
export class Client implements APIClient {
  private manager: manager;
  private httpClient: AxiosInstance;

  /**
   * 使用配置对象创建新的 HTTP 客户端
   * @param manager - 客户端配置
   */
  constructor(manager: manager) {
    this.manager = manager;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': manager.userAgent,
    };

    // 添加 API Key 认证
    if (manager.apiKey) {
      headers['Authorization'] = `Bearer ${manager.apiKey}`;
    }

    // 合并自定义 headers
    if (manager.headers) {
      Object.assign(headers, manager.headers);
    }

    this.httpClient = axios.create({
      baseURL: manager.endpoint,
      timeout: manager.timeout,
      headers,
      maxContentLength: MAX_RESPONSE_BODY_SIZE,
      maxBodyLength: MAX_RESPONSE_BODY_SIZE,
    });
  }

  /**
   * 获取当前客户端的配置副本
   */
  getConfig(): manager {
    return { ...this.manager };
  }

  /**
   * 检查 AgentRT 服务的健康状态
   *
   * 网关 GET /health 实际返回 {status, service, version, build, epoch}；
   * 这里按 SDK 的 HealthStatus 形状做保守映射，未提供的字段不强填。
   */
  async health(): Promise<HealthStatus> {
    const resp = await this.get<Record<string, unknown>>('/health');
    const status = typeof resp['status'] === 'string' ? resp['status'] : 'unknown';
    const health: HealthStatus = {
      status,
      version: typeof resp['version'] === 'string' ? resp['version'] : '',
      checks: { gateway: status },
      timestamp: new Date(),
    };
    if (typeof resp['uptime'] === 'number') {
      health.uptime = resp['uptime'];
    }
    return health;
  }

  /**
   * 获取 AgentRT 系统运行指标
   *
   * 网关 GET /metrics 返回按模块分组的遥测快照（{service, modules:{...}}），
   * 与 SDK 早期的扁平字段并不同构：这里只回填能识别到的同名指标，
   * 缺失项保持 undefined，避免用 0 伪造“无流量”结论。
   */
  async metrics(): Promise<Metrics> {
    const resp = await this.get<Record<string, unknown>>('/metrics');
    const flat = flattenNumbers(resp);
    const pick = (camel: keyof Metrics, snake: string, alt?: string): number | undefined => {
      const v = flat[snake] ?? (alt ? flat[alt] : undefined);
      return typeof v === 'number' ? v : undefined;
    };
    const metrics: Metrics = {};
    const assign = (key: keyof Metrics, value: number | undefined): void => {
      if (value !== undefined) {
        metrics[key] = value;
      }
    };
    assign('tasksTotal', pick('tasksTotal', 'tasks_total', 'total_tasks'));
    assign('tasksCompleted', pick('tasksCompleted', 'tasks_completed'));
    assign('tasksFailed', pick('tasksFailed', 'tasks_failed'));
    assign('memoriesTotal', pick('memoriesTotal', 'memories_total', 'records'));
    assign('sessionsActive', pick('sessionsActive', 'sessions_active'));
    assign('skillsLoaded', pick('skillsLoaded', 'skills_loaded'));
    assign('cpuUsage', pick('cpuUsage', 'cpu_usage'));
    assign('memoryUsage', pick('memoryUsage', 'memory_usage'));
    assign('requestCount', pick('requestCount', 'request_count', 'requests_total'));
    assign('averageLatencyMs', pick('averageLatencyMs', 'average_latency_ms'));
    return metrics;
  }

  /**
   * 关闭客户端，释放 HTTP 连接池资源
   */
  close(): void {
    // Axios 没有显式的关闭方法，但可以清理拦截器
    this.httpClient.interceptors.request.clear();
    this.httpClient.interceptors.response.clear();
  }

  /**
   * 返回客户端的可读描述
   */
  toString(): string {
    return `AgentRT Client[endpoint=${this.manager.endpoint}, timeout=${this.manager.timeout}ms]`;
  }

  // ============================================================
  // HTTP 通信实现 (APIClient 接口)
  // ============================================================

  /**
   * 构建请求配置
   * @param method - HTTP 方法
   * @param path - 请求路径
   * @param body - 请求体
   * @param options - 请求选项
   */
  private buildRequestConfig(
    method: string,
    path: string,
    body?: unknown,
    options?: RequestOptions,
  ): AxiosRequestConfig {
    let fullURL = path;
    if (options?.queryParams && Object.keys(options.queryParams).length > 0) {
      const params = new URLSearchParams(options.queryParams);
      fullURL = `${path}?${params.toString()}`;
    }

    const config: AxiosRequestConfig = {
      method,
      url: fullURL,
      data: body,
      headers: options?.headers,
      signal: options?.signal,
    };

    if (options?.timeout && options.timeout > 0) {
      config.timeout = options.timeout;
    }

    return config;
  }

  /**
   * 执行单次 HTTP 请求
   * @param config - Axios 请求配置
   */
  private async executeRequest<T>(config: AxiosRequestConfig): Promise<T> {
    try {
      const response: AxiosResponse<T> = await this.httpClient.request(config);
      return response.data;
    } catch (error) {
      if (axios.isCancel(error)) {
        throw new AgentOSError('请求已被取消', ErrorCode.TIMEOUT);
      }
      throw this.handleError(error as Error);
    }
  }

  /**
   * 判断是否应该重试请求
   * @param error - 错误对象
   */
  private shouldRetry(error: Error): boolean {
    if (error instanceof NetworkError || error instanceof TimeoutError) {
      return true;
    }
    
    if (error instanceof HttpError) {
      const status = error.statusCode;
      // 408 Request Timeout, 429 Too Many Requests, 5xx Server Errors
      return status === 408 || status === 429 || status >= 500;
    }
    
    return false;
  }

  /**
   * 执行带重试的 HTTP 请求
   * @param config - Axios 请求配置
   * @param options - 请求选项
   */
  private async executeWithRetry<T>(
    config: AxiosRequestConfig,
    options?: RequestOptions,
  ): Promise<T> {
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.manager.maxRetries; attempt++) {
      if (options?.signal?.aborted) {
        throw new AgentOSError('请求已被取消', ErrorCode.TIMEOUT);
      }

      if (attempt > 0) {
        const delay = this.calculateBackoff(this.manager.retryDelay, attempt);
        getLogger().warn(`请求失败，${delay}ms 后重试 (尝试 ${attempt}/${this.manager.maxRetries})`);
        await this.sleep(delay);
      }

      try {
        return await this.executeRequest<T>(config);
      } catch (error) {
        lastError = error as Error;
        if (!this.shouldRetry(error as Error)) {
          throw lastError;
        }
      }
    }

    throw lastError || new AgentOSError('请求失败', ErrorCode.UNKNOWN);
  }

  /**
   * 执行底层 HTTP 请求，包含序列化、重试和响应解析逻辑
   * @param method - HTTP 方法
   * @param path - 请求路径
   * @param body - 请求体
   * @param opts - 请求选项
   */
  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    opts?: RequestOption[],
  ): Promise<T> {
    const options: RequestOptions = {};
    if (opts) {
      for (const opt of opts) {
        opt(options);
      }
    }

    if (options.signal?.aborted) {
      throw new AgentOSError('请求已被取消', ErrorCode.TIMEOUT);
    }

    const config = this.buildRequestConfig(method, path, body, options);
    return this.executeWithRetry<T>(config, options);
  }

  /**
   * 处理请求错误，转换为 SDK 错误类型
   * 使用策略映射表降低圈复杂度
   * @param error - 原始错误
   */
  private handleError(error: Error): AgentOSError {
    if (error instanceof AgentOSError) {
      return error;
    }

    if (axios.isAxiosError(error)) {
      const axiosError = error as AxiosError;
      return this.handleAxiosError(axiosError);
    }

    return new AgentOSError(error.message || '未知错误', ErrorCode.UNKNOWN);
  }

  /**
   * 处理 Axios 特定错误
   * @param axiosError - Axios 错误对象
   */
  private handleAxiosError(axiosError: AxiosError): AgentOSError {
    // 网络层错误映射表
    const networkErrors: Record<string, () => AgentOSError> = {
      ECONNABORTED: () => new TimeoutError('请求超时'),
      ETIMEDOUT: () => new TimeoutError('连接超时'),
      ERR_NETWORK: () => new NetworkError('网络错误'),
      ECONNREFUSED: () => new NetworkError('连接被拒绝'),
    };

    // 检查网络层错误
    const networkHandler = networkErrors[axiosError.code || ''];
    if (networkHandler) {
      return networkHandler();
    }

    // HTTP 响应错误
    if (axiosError.response) {
      const status = axiosError.response.status;
      const message = this.extractErrorMessage(axiosError);
      return new HttpError(message, status);
    }

    return new NetworkError('网络请求失败');
  }

  /**
   * 从 Axios 响应中提取错误消息
   * @param axiosError - Axios 错误对象
   */
  private extractErrorMessage(axiosError: AxiosError): string {
    if (!axiosError.response?.data) {
      return '服务端返回错误';
    }

    const data = axiosError.response.data;
    if (typeof data === 'string') {
      return data;
    }
    
    if (typeof data === 'object' && data !== null) {
      const obj = data as Record<string, unknown>;
      return String(obj.message || obj.error || JSON.stringify(data).substring(0, 200));
    }
    
    return '服务端返回错误';
  }

  /**
   * 生成唯一的请求 ID
   */
  private generateRequestID(): string {
    const timestamp = Date.now() * 1000;
    const random = Math.floor(Math.random() * 1000000);
    return `req-${timestamp}-${random.toString().padStart(6, '0')}`;
  }

  /**
   * 计算指数退避延迟（含抖动）
   * @param baseDelay - 基础延迟（毫秒）
   * @param attempt - 当前尝试次数
   */
  private calculateBackoff(baseDelay: number, attempt: number): number {
    const backoff = baseDelay * Math.pow(2, attempt - 1);
    const jitter = Math.random() * backoff;
    return Math.floor(backoff + jitter);
  }

  /**
   * 延迟函数
   * @param ms - 延迟毫秒数
   */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * 执行 HTTP GET 请求
   */
  async get<T = APIResponse>(path: string, opts?: RequestOption[]): Promise<T> {
    return this.request<T>('GET', path, undefined, opts);
  }

  /**
   * 执行 HTTP POST 请求
   */
  async post<T = APIResponse>(path: string, body?: unknown, opts?: RequestOption[]): Promise<T> {
    return this.request<T>('POST', path, body, opts);
  }

  /**
   * 执行 HTTP PUT 请求
   */
  async put<T = APIResponse>(path: string, body?: unknown, opts?: RequestOption[]): Promise<T> {
    return this.request<T>('PUT', path, body, opts);
  }

  /**
   * 执行 HTTP DELETE 请求
   */
  async delete<T = APIResponse>(path: string, opts?: RequestOption[]): Promise<T> {
    return this.request<T>('DELETE', path, undefined, opts);
  }

  /**
   * 以 JSON-RPC 2.0 调用 daemon 方法（POST /）
   *
   * 网关对 JSON-RPC 错误仍回 HTTP 200，因此必须检查响应信封的 error 字段，
   * 否则调用方会把失败当成功。result 为 null 是合法返回（如 tool.register）。
   */
  async rpc<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    opts?: RequestOption[],
  ): Promise<T> {
    const envelope = {
      jsonrpc: '2.0',
      id: this.generateRequestID(),
      method,
      params,
    };
    const resp = await this.request<JsonRpcResponse<T>>('POST', '/', envelope, opts);
    if (!resp || typeof resp !== 'object') {
      throw new AgentOSError('JSON-RPC 响应为空', ErrorCode.INVALID_RESPONSE);
    }
    if (resp.error) {
      throw new AgentOSError(
        resp.error.message || `JSON-RPC ${method} 调用失败`,
        jsonRpcErrorCode(resp.error.code),
      );
    }
    return resp.result as T;
  }
}

/**
 * JSON-RPC 错误码 → SDK 错误码
 *
 * 服务端错误码定义见 commons/utils/ipc/jsonrpc_helpers.h：-32700 解析失败、
 * -32600 非法请求、-32601 方法不存在、-32602 参数无效、-32603 内部错误、
 * -32005 资源未找到（daemon 自定义）。
 */
function jsonRpcErrorCode(code: number): ErrorCodeType {
  switch (code) {
    case -32700:
      return ErrorCode.PARSE_ERROR;
    case -32600:
      return ErrorCode.INVALID_PARAMETER;
    case -32601:
      return ErrorCode.NOT_SUPPORTED;
    case -32602:
      return ErrorCode.INVALID_PARAMETER;
    case -32005:
      return ErrorCode.NOT_FOUND;
    default:
      return ErrorCode.SERVER_ERROR;
  }
}

/**
 * 递归展平嵌套对象中的数值叶子（保留最后一个同名键），用于把按模块
 * 分组的 /metrics 快照映射回扁平指标；非数值项直接忽略。
 */
function flattenNumbers(input: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  const walk = (value: unknown): void => {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return;
    }
    if (!value || typeof value !== 'object') {
      return;
    }
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (typeof child === 'number' && Number.isFinite(child)) {
        out[key] = child;
      } else if (child && typeof child === 'object') {
        walk(child);
      }
    }
  };
  walk(input);
  return out;
}
