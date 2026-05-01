# Debug Site Fixture

Minimal static + dynamic HTTP server for AI Web Debugger integration tests.

## Running

```bash
# As a standalone server (default port 4321, or set FIXTURE_PORT)
npm run fixture

# Custom port
FIXTURE_PORT=5000 npm run fixture
```

## Importing in tests

```ts
import { start } from './tests/fixtures/debug-site/server.ts';

const { port, url, stop } = await start({ port: 0 }); // 0 = random port
// ...
await stop();
```

## Routes

| Method | Path | Status | Description |
|--------|------|--------|-------------|
| GET | `/` or `/index.html` | 200 | HTML page |
| GET | `/styles.css` | 200 | CSS |
| GET | `/app.js` | 200 | Client JS (console + fetch handlers) |
| GET | `/error.js` | 200 | Throws uncaught exception on load |
| GET | `/static/api.json` | 200 | Static JSON artifact |
| GET | `/api/ok` | 200 | `{"ok":true,"data":{"id":42}}` |
| GET | `/api/fail` | 500 | `{"error":"bad_things","message":"deliberate 500"}` |
| GET | `/api/slow` | 200 | 2-second delay, `{"slow":true}` |
| GET | `/api/cors` | 200 | `Access-Control-Allow-Origin: https://example.invalid` — cross-origin fetches are blocked |
| GET | `/api/large` | 200 | 3 MB of `a` characters — tests body truncation |
| GET | `/api/binary` | 200 | 1×1 PNG — tests binary `omittedReason` |
| GET | `/api/secret` | 200 | Contains `token`, `apiKey`, `user`, `payment.password` — used by redactor tests |

All responses include `X-Fixture: debug-site`.
