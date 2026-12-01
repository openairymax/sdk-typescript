**Language:** English | [简体中文](README_zh.md)

# Airymax TypeScript SDK

[![Version](https://img.shields.io/badge/version-0.1.21-5a6b7e)](https://atomgit.com/openairymax/sdk-typescript)
[![License](https://img.shields.io/badge/license-AGPL--3.0+Apache--2.0-4a90d9)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0+-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)

> Official TypeScript development kit for the [Airymax](https://atomgit.com/openairymax/airymaxhub) AI Agent Runtime Platform.
> One of the leaf repositories aggregated by the [sdk](https://atomgit.com/openairymax/sdk) management repo.
> Published as the npm package `@agentrt/sdk`.

---

## Overview

The **Airymax TypeScript SDK** (`@agentrt/sdk`) provides a fully-typed Node.js interface to the Airymax runtime. It shares the same double-layer API architecture as the other language SDKs, ships with first-class type definitions, and is the natural choice for JavaScript/TypeScript agent applications, server-side integrations, and web frontends that talk to the runtime.

Agent applications built on this SDK are **runtime tenants**: they invoke system capabilities through the SDK rather than touching kernel internals directly. The SDK is async/Promise-based, supports streaming over WebSocket (`ws`), and exposes a typed error-code system that mirrors the runtime's response codes.

## API Architecture

The TypeScript SDK provides three layers:

```text
AgentRT                       # 便捷门面（主入口类）
├── tasks      : TaskManager    # 任务管理
├── memories   : MemoryManager  # 记忆管理
├── sessions   : SessionManager # 会话管理
└── skills     : SkillManager   # 技能管理

Client / APIClient            # 传输层（HTTP + 重试 + 超时 + 鉴权）
```

- **Facade**: `AgentRT` (or the `createAgentRT(...opts)` factory) exposes lazy getters `client.tasks`, `client.memories`, `client.sessions`, and `client.skills`, each backed by a domain manager.
- **Transport**: `Client` implements the `APIClient` interface and handles the HTTP transport, retry, timeout, and authentication.
- **Domain managers**: `TaskManager`, `MemoryManager`, `SessionManager`, and `SkillManager` wrap the task, memory, session, and skill planes respectively.

## Directory Structure

```
sdk-typescript/
├── src/
│   ├── index.ts                # Public API exports
│   ├── agentrt.ts              # AgentRT main class + createAgentRT factory
│   ├── agent.ts                # Legacy flat AgentRT client (used by legacy task/memory/session/skill)
│   ├── manager.ts              # Configuration management (options + env)
│   ├── config.ts               # Config type definitions
│   ├── errors.ts               # Error types + error-code constants
│   ├── protocol.ts             # Protocol handling
│   ├── syscall.ts              # Syscall bindings
│   ├── telemetry.ts            # OpenTelemetry tracing
│   ├── plugin.ts               # Plugin system
│   ├── client/
│   │   ├── index.ts            # Client exports
│   │   ├── client.ts           # Client / APIClient implementation
│   │   └── mock.ts             # MockClient for tests
│   ├── modules/                # Domain module managers
│   │   ├── index.ts
│   │   ├── base_manager.ts
│   │   ├── task.ts             # TaskManager
│   │   ├── memory.ts           # MemoryManager / MemoryWriteItem
│   │   ├── session.ts          # SessionManager
│   │   └── skill.ts            # SkillManager / SkillExecuteRequest
│   ├── types/
│   │   ├── index.ts
│   │   ├── enums.ts            # TaskStatus / MemoryLayer / SessionStatus / ...
│   │   ├── models.ts           # Domain models
│   │   └── requests.ts         # Request / response types
│   └── utils/
│       ├── index.ts
│       ├── helpers.ts          # Generic helpers
│       └── logger.ts           # Logger
├── tests/                      # Jest test suite (incl. benchmark)
├── package.json                # npm manifest (@agentrt/sdk)
├── tsconfig.json               # TypeScript compiler config
├── jest.config.js              # Jest config
└── README.md                   # This file
```

## Upstream & Downstream Dependencies

### Upstream

- **Runtime**: Connects to a running Airymax / AgentRT instance (`gateway_d`) over HTTP and JSON-RPC 2.0, with WebSocket streaming for chat.
- **Protocol**: Speaks the AgentsIPC protocol defined in the platform `protocols/` tree.
- **Configuration**: Resolved from constructor options, then environment variables (`AGENTRT_ENDPOINT`, `AGENTRT_TIMEOUT`, `AGENTRT_API_KEY`), then a `http://127.0.0.1:18789` default.

### Downstream

- **Agent applications**: User-written agents import `@agentrt/sdk` to become runtime tenants.
- **Web frontends**: Browser-side dashboards and agent consoles that call the runtime via a gateway.
- **Examples**: Reference agents in the platform `ecosystem/examples/`.

## Installation

```bash
# From npm (when published)
npm install @agentrt/sdk

# From source
cd sdk-typescript
npm install
npm run build
```

**Requirements:** Node.js >= 18. Runtime dependencies: `axios` (HTTP), `ws` (WebSocket streaming). Dev dependencies: `typescript`, `jest`, `ts-jest`, `@types/node`, `eslint`, `prettier`.

## Quick Start

### Create a client

```typescript
import { AgentRT, createAgentRT, withEndpoint } from '@agentrt/sdk';

// Factory with functional options (recommended):
const client = createAgentRT(withEndpoint('http://localhost:18789'));

// Or construct directly — the constructor accepts the same options:
const client2 = new AgentRT([withEndpoint('http://localhost:18789')]);

// Or from environment variables (AGENTRT_ENDPOINT, AGENTRT_API_KEY, ...):
const client3 = AgentRT.fromEnv();
```

### Tasks

```typescript
const task = await client.tasks.submit('analyze this data');
const result = await client.tasks.wait(task.id, 60_000);
console.log('Result:', result.output);
```

### Memory

```typescript
import { MemoryLayer } from '@agentrt/sdk';

const memory = await client.memories.write('important fact', MemoryLayer.L1);
const hits = await client.memories.search('important', 5);
console.log('Hits:', hits.memories);
```

### Configuration

```typescript
import {
  createAgentRT, newConfig, newConfigFromEnv,
  withEndpoint, withTimeout, withMaxRetries,
  withAPIKey, withUserAgent, withDebug,
} from '@agentrt/sdk';

// Options are functions applied in order:
const client = createAgentRT(
  withEndpoint('http://localhost:18789'),
  withTimeout(30_000),
  withAPIKey('your-key'),
  withDebug(true),
);

// Or build a config object explicitly:
const config = newConfig(
  withEndpoint('http://localhost:18789'),
  withTimeout(30_000),
  withMaxRetries(3),
);
const client2 = new AgentRT(config);

const envConfig = newConfigFromEnv();
```

### Syscall bindings (lower-level API)

```typescript
import { HttpSyscallBinding, TaskSyscall } from '@agentrt/sdk';

const binding = new HttpSyscallBinding('http://localhost:18789');
const taskSyscall = new TaskSyscall(binding);
const task = await taskSyscall.submit('Process data');
```

## Build & Test

```bash
# Compile TypeScript
npm run build

# Run the test suite
npm test

# Run a specific test
npm test -- --testPathPattern=client

# Run benchmarks
npm run test:performance

# Lint and format
npm run lint
npm run format
```

## Branch Strategy

This leaf repository is developed on **`develop/hubs-01`**; its `main` is a release snapshot. The aggregating `sdk` management repo develops directly on `main`.

## License

Dual-licensed under **AGPL v3 + Apache 2.0** (SPDX: `AGPL-3.0-or-later OR Apache-2.0`). See [LICENSE](LICENSE) for the full text.

Copyright (c) 2025-2026 **SPHARX Ltd.** All Rights Reserved.
