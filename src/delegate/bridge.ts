// Puente MCP stdio → HTTP para las IAs que solo lanzan servidores MCP por stdio (Gemini, Mistral).
// Uso: node mcp-bridge.js <url>   (en VS Code: el binario de VS Code con ELECTRON_RUN_AS_NODE=1)
// Cada línea JSON-RPC de stdin se envía por POST a <url>; la respuesta se escribe en stdout.

import * as http from 'node:http';
import * as readline from 'node:readline';

const url = new URL(process.argv[2] ?? '');
const agent = new http.Agent({ keepAlive: true });

function post(body: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      { method: 'POST', agent, headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

function write(obj: unknown) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const text = line.trim();
  if (!text) return;
  let id: unknown;
  try {
    id = (JSON.parse(text) as { id?: unknown }).id;
  } catch {
    return;
  }
  post(text).then(
    (r) => {
      if (r.status === 202 || !r.text) return;
      const out = r.text.trim();
      if (out.startsWith('{') || out.startsWith('[')) process.stdout.write(out.replace(/\n/g, ' ') + '\n');
      else if (id !== undefined && id !== null) write({ jsonrpc: '2.0', id, error: { code: -32603, message: `HTTP ${r.status}` } });
    },
    (err: Error) => {
      if (id !== undefined && id !== null) write({ jsonrpc: '2.0', id, error: { code: -32603, message: `Agents Code is not reachable: ${err.message}` } });
    },
  );
});
rl.on('close', () => process.exit(0));
