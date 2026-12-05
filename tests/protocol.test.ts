// SPDX-FileCopyrightText: 2025-2026 SPHARX Ltd.
// SPDX-License-Identifier: AGPL-3.0-or-later OR Apache-2.0

import axios from 'axios';
import { Readable } from 'stream';
import { ProtocolClient } from '../src/protocol';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

// 网关 SSE 端点（gateway_sse_run_stream.c）逐事件写 "data: <json>\n\n"，
// 没有 event 行与 [DONE]；TCP 分块与帧边界无关。
describe('ProtocolClient.streamRequest', () => {
  let mockAxiosInstance: any;

  beforeEach(() => {
    mockAxiosInstance = {
      post: jest.fn(),
      get: jest.fn(),
      interceptors: {
        request: { use: jest.fn() },
        response: { use: jest.fn() },
      },
    };
    mockedAxios.create.mockReturnValue(mockAxiosInstance);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  function newClient(): ProtocolClient {
    return new ProtocolClient({ endpoint: 'http://gw.local', enableStreaming: true });
  }

  test('reassembles split frames and splits coalesced frames', async () => {
    const stream = new Readable({ read() {} });
    mockAxiosInstance.post.mockResolvedValue({ data: stream });
    const chunks: string[] = [];
    const done = newClient().streamRequest('agent.run', { prompt: 'x' }, (b) => {
      chunks.push(b.toString('utf8'));
    });

    // 半帧 + 粘帧 + 多字节 UTF-8 落在分块中间
    stream.push('data: {"type":"run_st');
    stream.push('art"}\n\ndata: {"type":"text","delta":"中');
    stream.push('文"}\n\ndata: {"type":"result"}\n\n');
    stream.push(null);
    await done;

    expect(mockAxiosInstance.post).toHaveBeenCalledWith(
      '/api/v1/agent/run/stream',
      { method: 'agent.run_stream', params: { prompt: 'x' } },
      expect.objectContaining({ responseType: 'stream' }),
    );
    expect(chunks).toEqual([
      '{"type":"run_start"}',
      '{"type":"text","delta":"中文"}',
      '{"type":"result"}',
    ]);
  });

  test('skips frames without data lines and drops an unterminated tail', async () => {
    const stream = new Readable({ read() {} });
    mockAxiosInstance.post.mockResolvedValue({ data: stream });
    const chunks: string[] = [];
    const done = newClient().streamRequest('task.submit', {}, (b) => {
      chunks.push(b.toString('utf8'));
    });

    stream.push('event: ping\n\n: comment\n\ndata:{ "type" : 1 }\n\ndata: {"type":"trun');
    stream.push(null);
    await done;

    expect(chunks).toEqual(['{ "type" : 1 }']);
  });

  test('rejects when the consumer callback fails', async () => {
    const stream = new Readable({ read() {} });
    mockAxiosInstance.post.mockResolvedValue({ data: stream });
    const sync = newClient().streamRequest('agent.run', {}, () => {
      throw new Error('sync boom');
    });
    stream.push('data: {"type":"run_start"}\n\n');
    stream.push(null);
    await expect(sync).rejects.toThrow('sync boom');

    const stream2 = new Readable({ read() {} });
    mockAxiosInstance.post.mockResolvedValue({ data: stream2 });
    const async = newClient().streamRequest('agent.run', {}, () => {
      return Promise.reject(new Error('async boom'));
    });
    stream2.push('data: {"type":"run_start"}\n\n');
    stream2.push(null);
    await expect(async).rejects.toThrow('async boom');
  });

  test('rejects on transport error', async () => {
    const stream = new Readable({ read() {} });
    mockAxiosInstance.post.mockResolvedValue({ data: stream });
    const done = newClient().streamRequest('agent.run', {}, () => {});
    // 监听器在 post 的 await 之后才挂上，等一拍再模拟传输层错误
    await new Promise((r) => setImmediate(r));
    stream.emit('error', new Error('ECONNRESET'));
    await expect(done).rejects.toThrow('ECONNRESET');
  });
});
