// SPDX-FileCopyrightText: 2025-2026 SPHARX Ltd.
// SPDX-License-Identifier: AGPL-3.0-or-later OR Apache-2.0

// AgentRT TypeScript SDK Comprehensive Tests
// Version: 0.1.21
// Last updated: 2026-03-24

import {
  AgentRT,
  MockClient,
  TaskManager,
  MemoryManager,
  SessionManager,
  SkillManager,
  withEndpoint,
  withAPIKey,
  withTimeout,
  TaskStatus,
  MemoryLayer,
  SessionStatus,
  TaskError,
  MemoryError,
  SessionError,
  SkillError,
  NetworkError,
  TimeoutError,
  ErrorCode,
} from '../src';

describe('AgentRT Client', () => {
  test('should create client with default manager', () => {
    const client = new AgentRT();
    const manager = client.getConfig();
    expect(manager.endpoint).toBe('http://localhost:18789');
    client.close();
  });

  test('should create client with custom endpoint', () => {
    const client = new AgentRT([withEndpoint('http://localhost:9999')]);
    const manager = client.getConfig();
    expect(manager.endpoint).toBe('http://localhost:9999');
    client.close();
  });

  test('should strip trailing slash from endpoint', () => {
    const client = new AgentRT([withEndpoint('http://localhost:9999/')]);
    const manager = client.getConfig();
    expect(manager.endpoint).toBe('http://localhost:9999');
    client.close();
  });

  test('should create client with API key', () => {
    const client = new AgentRT([withAPIKey('test-api-key')]);
    const manager = client.getConfig();
    expect(manager.apiKey).toBe('test-api-key');
    client.close();
  });

  test('should create client with timeout', () => {
    const client = new AgentRT([withTimeout(5000)]);
    const manager = client.getConfig();
    expect(manager.timeout).toBe(5000);
    client.close();
  });
});

describe('TaskManager', () => {
  test('should submit task', async () => {
    const mock = new MockClient();
    mock.setRpcSuccessResponse('sched.schedule_task', { task_id: 'task-123', status: 'pending' });

    const taskManager = new TaskManager(mock);
    const task = await taskManager.submit('test task');

    expect(task.id).toBe('task-123');
    expect(task.status).toBe(TaskStatus.PENDING);
  });

  test('should query task status', async () => {
    const mock = new MockClient();
    mock.setRpcSuccessResponse('sched.get_task', { task_id: 'task-123', status: 'running' });

    const taskManager = new TaskManager(mock);
    const status = await taskManager.query('task-123');

    expect(status).toBe(TaskStatus.RUNNING);
  });

  test('should get task details', async () => {
    const mock = new MockClient();
    mock.setRpcSuccessResponse('sched.get_task', { task_id: 'task-123', status: 'running' });

    const taskManager = new TaskManager(mock);
    const task = await taskManager.get('task-123');

    expect(task.id).toBe('task-123');
    expect(task.status).toBe(TaskStatus.RUNNING);
  });

  test('should cancel task', async () => {
    const mock = new MockClient();
    mock.setRpcSuccessResponse('sched.cancel', {});

    const taskManager = new TaskManager(mock);
    await taskManager.cancel('task-123');

    const log = mock.getRequestLog();
    expect(log.some((r) => r.method === 'RPC' && r.path === 'sched.cancel')).toBe(true);
  });
});

describe('MemoryManager', () => {
  test('should write memory', async () => {
    const mock = new MockClient();
    mock.setRpcSuccessResponse('mem.write', { record_id: 'mem-123' });

    const memoryManager = new MemoryManager(mock);
    const memory = await memoryManager.write('test content', MemoryLayer.L1);

    expect(memory.id).toBe('mem-123');
    expect(memory.layer).toBe(MemoryLayer.L1);
  });

  test('should search memory', async () => {
    const mock = new MockClient();
    mock.setRpcSuccessResponse('mem.search', {
      results: [{ record_id: 'mem-1', score: 0.9 }],
      total: 1,
    });
    mock.setRpcSuccessResponse('mem.get', {
      data: 'test 1',
      length: 6,
      metadata: JSON.stringify({ layer: MemoryLayer.L1 }),
    });

    const memoryManager = new MemoryManager(mock);
    const result = await memoryManager.search('test query', 5);

    expect(result.memories).toHaveLength(1);
    expect(result.memories[0].id).toBe('mem-1');
    expect(result.memories[0].content).toBe('test 1');
    expect(result.total).toBe(1);
  });

  test('should get memory by ID', async () => {
    const mock = new MockClient();
    mock.setRpcSuccessResponse('mem.get', {
      data: 'test content',
      length: 12,
      metadata: JSON.stringify({ layer: MemoryLayer.L1 }),
    });

    const memoryManager = new MemoryManager(mock);
    const memory = await memoryManager.get('mem-123');

    expect(memory.id).toBe('mem-123');
    expect(memory.content).toBe('test content');
    expect(memory.layer).toBe(MemoryLayer.L1);
  });

  test('should delete memory', async () => {
    const mock = new MockClient();
    mock.setRpcSuccessResponse('mem.delete', {});

    const memoryManager = new MemoryManager(mock);
    await memoryManager.delete('mem-123');

    const log = mock.getRequestLog();
    expect(log.some((r) => r.method === 'RPC' && r.path === 'mem.delete')).toBe(true);
  });
});

describe('SessionManager', () => {
  test('should create session', async () => {
    const mock = new MockClient();

    const sessionManager = new SessionManager(mock);
    const session = await sessionManager.create('user-123');

    expect(session.id).toMatch(/^sess_/);
    expect(session.userId).toBe('user-123');
    expect(session.status).toBe(SessionStatus.ACTIVE);
  });

  test('should set context', async () => {
    const mock = new MockClient();

    const sessionManager = new SessionManager(mock);
    const session = await sessionManager.create('user-123');
    await sessionManager.setContext(session.id, 'key', 'value');

    expect(await sessionManager.getContext(session.id, 'key')).toBe('value');
  });

  test('should close session', async () => {
    const mock = new MockClient();
    mock.setRpcSuccessResponse('agent.cancel', {});

    const sessionManager = new SessionManager(mock);
    const session = await sessionManager.create('user-123');
    await sessionManager.close(session.id);

    const closed = await sessionManager.get(session.id);
    expect(closed.status).toBe(SessionStatus.INACTIVE);

    // 网关 JSON-RPC 面只承载 agent.cancel（run_cancel 是 agent_d 内部方法名）
    const log = mock.getRequestLog();
    expect(log.some((r) => r.method === 'RPC' && r.path === 'agent.cancel')).toBe(true);
  });
});

describe('SkillManager', () => {
  test('should load skill', async () => {
    const mock = new MockClient();
    mock.setRpcSuccessResponse('tool.get_tool', {
      id: 'my-skill',
      name: 'my-skill',
      description: 'Test skill',
      available: true,
    });

    const skillManager = new SkillManager(mock);
    const skill = await skillManager.load('my-skill');

    expect(skill.name).toBe('my-skill');
    expect(skill.description).toBe('Test skill');
  });

  test('should execute skill', async () => {
    const mock = new MockClient();
    mock.setRpcSuccessResponse('tool.execute_tool', {
      success: 1,
      output: { result: 'success' },
      exit_code: 0,
    });

    const skillManager = new SkillManager(mock);
    const result = await skillManager.execute('my-skill', { param: 'value' });

    expect(result.success).toBe(true);
    expect((result.output as any).result).toBe('success');
  });

  test('validate derives required params from tool.list_tools input_schema', async () => {
    const mock = new MockClient();
    // tool.get_tool 的 params 只有 name/schema，不回必填标记；必填口径只在
    // 目录项的 input_schema.required（与执行期 validator 同源）
    mock.setRpcSuccessResponse('tool.list_tools', [
      {
        id: 'my-skill',
        name: 'my-skill',
        available: true,
        params: [{ name: 'q', schema: '{"type":"string"}' }],
        input_schema: {
          type: 'object',
          properties: { q: { type: 'string' } },
          required: ['q'],
        },
      },
    ]);

    const skillManager = new SkillManager(mock);
    const missing = await skillManager.validate('my-skill', {});
    expect(missing.valid).toBe(false);
    expect(missing.errors).toEqual(['缺少必填参数: q']);

    const ok = await skillManager.validate('my-skill', { q: 'x' });
    expect(ok.valid).toBe(true);

    await expect(skillManager.validate('no-such-skill', {})).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    const log = mock.getRequestLog();
    expect(log.some((r) => r.method === 'RPC' && r.path === 'tool.get_tool')).toBe(false);
  });
});

describe('Error Handling', () => {
  test('should throw TaskError with correct code', () => {
    const error = new TaskError('Task failed');
    expect(error.code).toBe(ErrorCode.TASK_FAILED);
    expect(error.message).toContain('Task failed');
  });

  test('should throw MemoryError with correct code', () => {
    const error = new MemoryError('Memory not found');
    expect(error.code).toBe(ErrorCode.MEMORY_NOT_FOUND);
    expect(error.message).toContain('Memory not found');
  });

  test('should throw SessionError with correct code', () => {
    const error = new SessionError('Session not found');
    expect(error.code).toBe(ErrorCode.SESSION_NOT_FOUND);
    expect(error.message).toContain('Session not found');
  });

  test('should throw SkillError with correct code', () => {
    const error = new SkillError('Skill not found');
    expect(error.code).toBe(ErrorCode.SKILL_EXECUTION_FAILED);
    expect(error.message).toContain('Skill not found');
  });

  test('should throw NetworkError with correct code', () => {
    const error = new NetworkError('Connection refused');
    expect(error.code).toBe(ErrorCode.NETWORK_ERROR);
    expect(error.message).toContain('Connection refused');
  });

  test('should throw TimeoutError with correct code', () => {
    const error = new TimeoutError('Request timeout');
    expect(error.code).toBe(ErrorCode.TIMEOUT);
    expect(error.message).toContain('Request timeout');
  });
});

describe('Enums', () => {
  test('TaskStatus values', () => {
    expect(TaskStatus.PENDING).toBe('pending');
    expect(TaskStatus.RUNNING).toBe('running');
    expect(TaskStatus.COMPLETED).toBe('completed');
    expect(TaskStatus.FAILED).toBe('failed');
    expect(TaskStatus.CANCELLED).toBe('cancelled');
  });

  test('MemoryLayer values', () => {
    expect(MemoryLayer.L1).toBe('L1');
    expect(MemoryLayer.L2).toBe('L2');
    expect(MemoryLayer.L3).toBe('L3');
    expect(MemoryLayer.L4).toBe('L4');
  });
});

describe('MockClient', () => {
  test('should return mock response', async () => {
    const mock = new MockClient();
    mock.setResponse('GET', '/test', {
      success: true,
      data: { value: 'test' },
      message: 'OK',
    } as any);

    const response = await mock.get('/test');

    expect((response as any).data.value).toBe('test');
  });

  test('should record requests', async () => {
    const mock = new MockClient();
    await mock.get('/test1');
    await mock.post('/test2', { data: 'value' });

    const log = mock.getRequestLog();

    expect(log).toHaveLength(2);
  });

  test('should reset', async () => {
    const mock = new MockClient();
    await mock.get('/test');

    mock.reset();

    expect(mock.getRequestLog()).toHaveLength(0);
  });
});

describe('AgentRT Integration', () => {
  test('should access task manager', () => {
    const client = new AgentRT([withEndpoint('http://localhost:18789')]);
    expect(client.tasks).toBeInstanceOf(TaskManager);
    client.close();
  });

  test('should access memory manager', () => {
    const client = new AgentRT([withEndpoint('http://localhost:18789')]);
    expect(client.memories).toBeInstanceOf(MemoryManager);
    client.close();
  });

  test('should access session manager', () => {
    const client = new AgentRT([withEndpoint('http://localhost:18789')]);
    expect(client.sessions).toBeInstanceOf(SessionManager);
    client.close();
  });

  test('should access skill manager', () => {
    const client = new AgentRT([withEndpoint('http://localhost:18789')]);
    expect(client.skills).toBeInstanceOf(SkillManager);
    client.close();
  });

  test('should return API client', () => {
    const client = new AgentRT([withEndpoint('http://localhost:18789')]);
    expect(client.api).toBeDefined();
    client.close();
  });
});
