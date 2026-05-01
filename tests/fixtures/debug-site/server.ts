import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));

// 1×1 transparent PNG (67 bytes)
const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

// 3 MB body of repeated 'a'
const LARGE_BODY = Buffer.alloc(3 * 1024 * 1024, 'a');

function staticFile(res: ServerResponse, filename: string, contentType: string): void {
  try {
    const data = readFileSync(join(__dirname, filename));
    res.writeHead(200, {
      'Content-Type': contentType,
      'X-Fixture': 'debug-site',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'X-Fixture': 'debug-site', 'Content-Type': 'text/plain' });
    res.end('Not Found');
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'X-Fixture': 'debug-site',
  });
  res.end(payload);
}

function handleRequest(req: IncomingMessage, res: ServerResponse): void {
  const url = req.url ?? '/';
  const method = req.method ?? 'GET';

  // Allow all origins for API routes (except /api/cors which intentionally does not)
  if (url.startsWith('/api/') && url !== '/api/cors') {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }

  if (method === 'OPTIONS') {
    res.writeHead(204, { 'X-Fixture': 'debug-site' });
    res.end();
    return;
  }

  switch (url) {
    case '/':
    case '/index.html':
      staticFile(res, 'index.html', 'text/html; charset=utf-8');
      break;

    case '/styles.css':
      staticFile(res, 'styles.css', 'text/css; charset=utf-8');
      break;

    case '/app.js':
      staticFile(res, 'app.js', 'application/javascript; charset=utf-8');
      break;

    case '/error.js':
      staticFile(res, 'error.js', 'application/javascript; charset=utf-8');
      break;

    case '/api/ok':
      json(res, 200, { ok: true, data: { id: 42 } });
      break;

    case '/api/fail':
      json(res, 500, { error: 'bad_things', message: 'deliberate 500' });
      break;

    case '/api/slow':
      setTimeout(() => {
        json(res, 200, { slow: true });
      }, 2000);
      break;

    case '/api/cors':
      // Non-matching origin so cross-origin fetches hit the CORS gate
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'X-Fixture': 'debug-site',
        'Access-Control-Allow-Origin': 'https://example.invalid',
      });
      res.end(JSON.stringify({ cors: 'blocked' }));
      break;

    case '/api/large':
      res.writeHead(200, {
        'Content-Type': 'text/plain',
        'X-Fixture': 'debug-site',
        'Content-Length': String(LARGE_BODY.byteLength),
      });
      res.end(LARGE_BODY);
      break;

    case '/api/binary':
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'X-Fixture': 'debug-site',
        'Content-Length': String(PNG_1x1.byteLength),
      });
      res.end(PNG_1x1);
      break;

    case '/api/secret':
      json(res, 200, {
        token: 'sk-secret-XYZ123',
        user: 'alice',
        apiKey: 'AKIAEXAMPLE',
        payment: { password: 'plaintext' },
      });
      break;

    case '/static/api.json':
      staticFile(res, 'api.json', 'application/json; charset=utf-8');
      break;

    default:
      res.writeHead(404, { 'X-Fixture': 'debug-site', 'Content-Type': 'text/plain' });
      res.end('Not Found');
  }
}

export interface FixtureHandle {
  port: number;
  url: string;
  stop: () => Promise<void>;
}

export function start(opts: { port?: number } = {}): Promise<FixtureHandle> {
  return new Promise((resolve, reject) => {
    const server = createServer(handleRequest);

    server.once('error', reject);

    const listenPort = opts.port ?? parseInt(process.env['FIXTURE_PORT'] ?? '4321', 10);

    server.listen(listenPort, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Unexpected server address'));
        return;
      }
      const port = addr.port;
      const url = `http://127.0.0.1:${port}`;

      const stop = (): Promise<void> =>
        new Promise((res, rej) => server.close((err) => (err ? rej(err) : res())));

      resolve({ port, url, stop });
    });
  });
}

// Run as script: node server.ts / tsx server.ts
const isMain =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === process.argv[1];

if (isMain) {
  start().then(({ port, url }) => {
    console.log(`Fixture listening on ${url} (port ${port})`);

    const shutdown = (): void => {
      console.log('\nShutting down fixture server…');
      process.exit(0);
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  }).catch((err: unknown) => {
    console.error('Failed to start fixture:', err);
    process.exit(1);
  });
}
