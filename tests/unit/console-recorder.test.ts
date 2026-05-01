/**
 * Unit tests for ConsoleRecorder.
 * Covers: RemoteObject serialization caps, exception stack preserved,
 * counter monotone, level mapping.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { ConsoleRecorder } from '../../src/main/capture/ConsoleRecorder.js';
import { CaptureStore } from '../../src/main/capture/CaptureStore.js';

// ─── Minimal CDPClient mock ───────────────────────────────────────────────────

class MockCDPClient extends EventEmitter {}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('ConsoleRecorder', () => {
  let cdp: MockCDPClient;
  let store: CaptureStore;
  let recorder: ConsoleRecorder;
  let navId: string;

  beforeEach(() => {
    cdp = new MockCDPClient();
    store = new CaptureStore();
    navId = 'nav_1';
    recorder = new ConsoleRecorder(
      cdp as unknown as import('../../src/main/cdp/CDPClient.js').CDPClient,
      store,
      () => navId,
    );
    recorder.start();
  });

  // ─── Basic consoleAPICalled ───────────────────────────────────────────────

  it('captures a console.log call', () => {
    cdp.emit('Runtime.consoleAPICalled', {
      type: 'log',
      args: [{ type: 'string', value: 'hello world' }],
      executionContextId: 1,
      timestamp: 1000,
    });

    const msgs = store.listConsoleMessages({});
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.text).toBe('hello world');
    expect(msgs[0]!.level).toBe('info');
    expect(msgs[0]!.type).toBe('log');
    expect(msgs[0]!.source).toBe('cdp-runtime');
  });

  it('maps console.error to level "error"', () => {
    cdp.emit('Runtime.consoleAPICalled', {
      type: 'error',
      args: [{ type: 'string', value: 'something failed' }],
      executionContextId: 1,
      timestamp: 1000,
    });

    const msgs = store.listConsoleMessages({});
    expect(msgs[0]!.level).toBe('error');
  });

  it('maps console.warn to level "warning"', () => {
    cdp.emit('Runtime.consoleAPICalled', {
      type: 'warning',
      args: [{ type: 'string', value: 'a warning' }],
      executionContextId: 1,
      timestamp: 1000,
    });

    const msgs = store.listConsoleMessages({});
    expect(msgs[0]!.level).toBe('warning');
  });

  it('maps console.debug to level "verbose"', () => {
    cdp.emit('Runtime.consoleAPICalled', {
      type: 'debug',
      args: [{ type: 'string', value: 'debug info' }],
      executionContextId: 1,
      timestamp: 1000,
    });

    const msgs = store.listConsoleMessages({});
    expect(msgs[0]!.level).toBe('verbose');
  });

  it('tags message with navigationId', () => {
    navId = 'nav_xyz';
    cdp.emit('Runtime.consoleAPICalled', {
      type: 'log',
      args: [{ type: 'string', value: 'tagged' }],
      executionContextId: 1,
      timestamp: 1000,
    });

    const msgs = store.listConsoleMessages({});
    expect(msgs[0]!.navigationId).toBe('nav_xyz');
  });

  // ─── Counter monotone ─────────────────────────────────────────────────────

  it('generates monotonically increasing IDs', () => {
    for (let i = 0; i < 5; i++) {
      cdp.emit('Runtime.consoleAPICalled', {
        type: 'log',
        args: [{ type: 'string', value: `msg ${i}` }],
        executionContextId: 1,
        timestamp: 1000 + i,
      });
    }

    const msgs = store.listConsoleMessages({});
    expect(msgs).toHaveLength(5);
    const ids = msgs.map((m) => m.id);
    expect(ids).toEqual(['msg_1', 'msg_2', 'msg_3', 'msg_4', 'msg_5']);
    expect(recorder.getCounter()).toBe(5);
  });

  // ─── exceptionThrown ──────────────────────────────────────────────────────

  it('captures exceptionThrown with stack trace', () => {
    cdp.emit('Runtime.exceptionThrown', {
      timestamp: 2000,
      exceptionDetails: {
        exceptionId: 1,
        text: 'Uncaught TypeError',
        lineNumber: 42,
        columnNumber: 7,
        url: 'https://example.com/app.js',
        stackTrace: {
          callFrames: [
            { functionName: 'onClick', scriptId: '1', url: 'app.js', lineNumber: 42, columnNumber: 7 },
          ],
        },
        exception: {
          type: 'object',
          subtype: 'error',
          className: 'TypeError',
          description: 'TypeError: Cannot read property',
        },
      },
    });

    const msgs = store.listConsoleMessages({});
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.type).toBe('exception');
    expect(msgs[0]!.level).toBe('error');
    expect(msgs[0]!.stackTrace).toBeDefined();
    expect(msgs[0]!.url).toBe('https://example.com/app.js');
    expect(msgs[0]!.lineNumber).toBe(42);
    // Exception text should come from description
    expect(msgs[0]!.text).toContain('TypeError');
  });

  // ─── RemoteObject serialization caps ─────────────────────────────────────

  it('serializes primitive value RemoteObject', () => {
    const obj = { type: 'number', value: 42 };
    const result = recorder.serializeRemoteObject(obj);
    expect(result.value).toBe(42);
    expect(result.type).toBe('number');
  });

  it('uses description when value is absent', () => {
    const obj = { type: 'object', className: 'Error', description: 'Error: something went wrong' };
    const result = recorder.serializeRemoteObject(obj);
    expect(result.description).toBe('Error: something went wrong');
  });

  it('caps oversized serialized arg at 8 KB', () => {
    const largeDescription = 'x'.repeat(10 * 1024); // 10 KB
    const obj = { type: 'object', className: 'Object', description: largeDescription };
    const result = recorder.serializeRemoteObject(obj);
    // Should be truncated
    expect(JSON.stringify(result).length).toBeLessThan(9 * 1024);
    expect(result.description).toContain('[truncated]');
  });

  it('preserves preview on RemoteObject', () => {
    const obj = {
      type: 'object',
      className: 'Array',
      description: 'Array(3)',
      preview: {
        type: 'object',
        subtype: 'array',
        description: 'Array(3)',
        overflow: false,
        properties: [
          { name: '0', type: 'number', value: '1' },
        ],
      },
    };
    const result = recorder.serializeRemoteObject(obj);
    expect(result.preview).toBeDefined();
  });

  // ─── Multiple args text concatenation ─────────────────────────────────────

  it('concatenates multiple args into text with space separator', () => {
    cdp.emit('Runtime.consoleAPICalled', {
      type: 'log',
      args: [
        { type: 'string', value: 'hello' },
        { type: 'number', value: 42 },
        { type: 'object', description: '[object Object]' },
      ],
      executionContextId: 1,
      timestamp: 1000,
    });

    const msgs = store.listConsoleMessages({});
    expect(msgs[0]!.text).toBe('hello 42 [object Object]');
  });

  // ─── executionContextsCleared ─────────────────────────────────────────────

  it('handles executionContextsCleared without crashing', () => {
    expect(() => {
      cdp.emit('Runtime.executionContextsCleared', {});
    }).not.toThrow();
  });
});
