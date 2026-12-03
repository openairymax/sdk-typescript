// SPDX-FileCopyrightText: 2025-2026 SPHARX Ltd.
// SPDX-License-Identifier: AGPL-3.0-or-later OR Apache-2.0

/**
 * AgentRT TypeScript SDK Performance Benchmarks
 *
 * This file contains performance benchmark tests to ensure
 * the SDK meets production performance standards.
 */

import { MockClient } from '../src/client/mock';
import { TaskManager } from '../src/modules/task';
import { MemoryManager } from '../src/modules/memory';
import { SessionManager } from '../src/modules/session';
import { SkillManager } from '../src/modules/skill';
import { MemoryLayer } from '../src/types';

const PERFORMANCE_THRESHOLDS = {
  maxTaskSubmitTime: 100,
  maxTaskGetTime: 50,
  maxTaskListTime: 50,
  maxMemoryWriteTime: 50,
  maxMemoryGetTime: 50,
  maxMemorySearchTime: 50,
  maxSessionCreateTime: 100,
  maxSkillGetTime: 50,
  maxBulkOperationTime: 200,
};

describe('AgentRT Performance Benchmarks', () => {
  describe('Task Operations', () => {
    it('should submit task within threshold', async () => {
      const mock = new MockClient();
      mock.setRpcSuccessResponse('sched.schedule_task', {
        task_id: 'test-task-id',
        status: 'pending',
      });
      const taskManager = new TaskManager(mock);

      const startTime = performance.now();
      await taskManager.submit('Performance test task');
      const endTime = performance.now();
      const duration = endTime - startTime;

      expect(duration).toBeLessThan(PERFORMANCE_THRESHOLDS.maxTaskSubmitTime);
    });

    it('should get task within threshold', async () => {
      const mock = new MockClient();
      mock.setRpcSuccessResponse('sched.get_task', {
        task_id: 'test-task-id',
        status: 'pending',
      });
      const taskManager = new TaskManager(mock);

      const startTime = performance.now();
      await taskManager.get('test-task-id');
      const endTime = performance.now();
      const duration = endTime - startTime;

      expect(duration).toBeLessThan(PERFORMANCE_THRESHOLDS.maxTaskGetTime);
    });

    it('should reject unsupported task list quickly', async () => {
      const mock = new MockClient();
      const taskManager = new TaskManager(mock);

      // 计时只覆盖「不支持的能力被立即拒绝」本身：把 jest 的 rejects
      // 匹配器开销算进来会让阈值在并发负载下失真（匹配器首跑数十毫秒）。
      const startTime = performance.now();
      let rejected: unknown;
      try {
        await taskManager.list();
      } catch (err) {
        rejected = err;
      }
      const endTime = performance.now();
      const duration = endTime - startTime;

      expect(rejected).toBeInstanceOf(Error);
      expect(duration).toBeLessThan(PERFORMANCE_THRESHOLDS.maxTaskListTime);
    });

    it('should handle concurrent task operations', async () => {
      const mock = new MockClient();
      mock.setRpcSuccessResponse('sched.schedule_task', {
        task_id: 'test-task-id',
        status: 'pending',
      });
      const taskManager = new TaskManager(mock);

      const startTime = performance.now();
      await Promise.all([
        taskManager.submit('concurrent task 1'),
        taskManager.submit('concurrent task 2'),
        taskManager.submit('concurrent task 3'),
        taskManager.submit('concurrent task 4'),
        taskManager.submit('concurrent task 5'),
      ]);
      const endTime = performance.now();
      const duration = endTime - startTime;

      expect(duration).toBeLessThan(PERFORMANCE_THRESHOLDS.maxBulkOperationTime);
    });
  });

  describe('Memory Operations', () => {
    it('should write memory within threshold', async () => {
      const mock = new MockClient();
      mock.setRpcSuccessResponse('mem.write', { record_id: 'test-memory-id' });
      const memoryManager = new MemoryManager(mock);

      const startTime = performance.now();
      await memoryManager.write('Test memory content for performance', MemoryLayer.L2);
      const endTime = performance.now();
      const duration = endTime - startTime;

      expect(duration).toBeLessThan(PERFORMANCE_THRESHOLDS.maxMemoryWriteTime);
    });

    it('should get memory within threshold', async () => {
      const mock = new MockClient();
      mock.setRpcSuccessResponse('mem.get', {
        data: 'test',
        length: 4,
        metadata: JSON.stringify({ layer: 'L2' }),
      });
      const memoryManager = new MemoryManager(mock);

      const startTime = performance.now();
      await memoryManager.get('test-memory-id');
      const endTime = performance.now();
      const duration = endTime - startTime;

      expect(duration).toBeLessThan(PERFORMANCE_THRESHOLDS.maxMemoryGetTime);
    });

    it('should search memory within threshold', async () => {
      const mock = new MockClient();
      mock.setRpcSuccessResponse('mem.search', { results: [], total: 0 });
      const memoryManager = new MemoryManager(mock);

      const startTime = performance.now();
      await memoryManager.search('test query');
      const endTime = performance.now();
      const duration = endTime - startTime;

      expect(duration).toBeLessThan(PERFORMANCE_THRESHOLDS.maxMemorySearchTime);
    });
  });

  describe('Session Operations', () => {
    it('should create session within threshold', async () => {
      const mock = new MockClient();
      const sessionManager = new SessionManager(mock);

      const startTime = performance.now();
      await sessionManager.create('test-user');
      const endTime = performance.now();
      const duration = endTime - startTime;

      expect(duration).toBeLessThan(PERFORMANCE_THRESHOLDS.maxSessionCreateTime);
    });

    it('should get session within threshold', async () => {
      const mock = new MockClient();
      const sessionManager = new SessionManager(mock);
      const created = await sessionManager.create('test-user');

      const startTime = performance.now();
      await sessionManager.get(created.id);
      const endTime = performance.now();
      const duration = endTime - startTime;

      expect(duration).toBeLessThan(PERFORMANCE_THRESHOLDS.maxSessionCreateTime);
    });
  });

  describe('Skill Operations', () => {
    it('should get skill within threshold', async () => {
      const mock = new MockClient();
      mock.setRpcSuccessResponse('tool.get_tool', {
        id: 'test-skill-id',
        name: 'test skill',
      });
      const skillManager = new SkillManager(mock);

      const startTime = performance.now();
      await skillManager.get('test-skill-id');
      const endTime = performance.now();
      const duration = endTime - startTime;

      expect(duration).toBeLessThan(PERFORMANCE_THRESHOLDS.maxSkillGetTime);
    });

    it('should list skills within threshold', async () => {
      const mock = new MockClient();
      mock.setRpcSuccessResponse('tool.list_tools', []);
      const skillManager = new SkillManager(mock);

      const startTime = performance.now();
      await skillManager.list();
      const endTime = performance.now();
      const duration = endTime - startTime;

      expect(duration).toBeLessThan(PERFORMANCE_THRESHOLDS.maxSkillGetTime);
    });
  });
});
