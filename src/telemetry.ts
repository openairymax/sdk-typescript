// SPDX-FileCopyrightText: 2025-2026 SPHARX Ltd.
// SPDX-License-Identifier: AGPL-3.0-or-later OR Apache-2.0

// AgentRT TypeScript SDK Telemetry
// Version: 0.1.21
// Last updated: 2026-03-24
//
// 轻量进程内遥测面：指标点（Meter）与跨度（Tracer）都有界存储，
// 不依赖任何外部 OpenTelemetry 运行时；SpanStatus 复用 types/enums
// 的统一枚举，避免两处定义漂移。

import { SpanStatus } from './types/enums';

export { SpanStatus };

/** 指标点：带时间戳与可选标签的单次观测。 */
export interface MetricPoint {
  name: string;
  value: number;
  timestamp: number;
  tags?: Record<string, string>;
}

/** 跨度：一次被观测操作的起止与状态。 */
export interface Span {
  name: string;
  status: SpanStatus;
  startTime: number;
  endTime?: number;
  duration?: number;
  tags?: Record<string, string>;
}

/** 指标记录器：按名保存最近 N 个数据点，超出即淘汰最旧项。 */
export class Meter {
  private metrics: Map<string, MetricPoint[]> = new Map();
  private maxDataPoints: number;

  /** 构造记录器；maxDataPoints 为每个指标名保留的数据点上限。 */
  constructor(maxDataPoints: number = 1000) {
    this.maxDataPoints = maxDataPoints;
  }

  /** 记录一个指标点。 */
  record(name: string, value: number, tags?: Record<string, string>): void {
    const point: MetricPoint = {
      name,
      value,
      timestamp: Date.now(),
      tags,
    };
    const points = this.metrics.get(name) || [];
    points.push(point);

    if (points.length > this.maxDataPoints) {
      points.splice(0, points.length - this.maxDataPoints);
    }
    this.metrics.set(name, points);
  }

  /** 取某指标名下的数据点快照。 */
  get(name: string): MetricPoint[] {
    return this.metrics.get(name) || [];
  }

  /** 列出已登记的全部指标名。 */
  getAll(): string[] {
    return Array.from(this.metrics.keys());
  }

  /** 清空全部指标。 */
  reset(): void {
    this.metrics.clear();
  }
}

/** 跨度记录器：保存最近 N 个已完成跨度，超出即淘汰最旧项。 */
export class Tracer {
  private spans: Span[] = [];
  private maxSpans: number;

  /** 构造记录器；maxSpans 为保留的已完成跨度上限。 */
  constructor(maxSpans: number = 500) {
    this.maxSpans = maxSpans;
  }

  /** 开始一个跨度（状态默认 OK，结束时间待 finishSpan 填充）。 */
  startSpan(name: string): Span {
    return {
      name,
      status: SpanStatus.OK,
      startTime: Date.now(),
      tags: {},
    };
  }

  /** 结束一个跨度并计入保留窗口。 */
  finishSpan(span: Span): void {
    span.endTime = Date.now();
    span.duration = span.endTime - span.startTime;

    this.spans.push({ ...span });
    if (this.spans.length > this.maxSpans) {
      this.spans.splice(0, this.spans.length - this.maxSpans);
    }
  }

  /** 取已完成跨度快照（浅拷贝，调用方修改不影响内部状态）。 */
  getSpans(): Span[] {
    return this.spans.map((s) => ({ ...s }));
  }

  /** 清空全部跨度。 */
  reset(): void {
    this.spans = [];
  }
}

/** 遥测聚合门面：组合 Meter 与 Tracer，并携带服务名。 */
export class Telemetry {
  private meter: Meter;
  private tracer: Tracer;
  private serviceName: string;

  /** 构造门面；serviceName 用于标识指标与跨度的来源服务。 */
  constructor(serviceName: string = 'agentrt-sdk') {
    this.serviceName = serviceName;
    this.meter = new Meter();
    this.tracer = new Tracer();
  }

  /** 取指标记录器。 */
  getMeter(): Meter {
    return this.meter;
  }

  /** 取跨度记录器。 */
  getTracer(): Tracer {
    return this.tracer;
  }

  /** 取服务名。 */
  getServiceName(): string {
    return this.serviceName;
  }

  /** 清空指标与跨度。 */
  reset(): void {
    this.meter.reset();
    this.tracer.reset();
  }
}
