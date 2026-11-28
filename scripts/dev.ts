/**
 * `npm run dev` : lance l'API (avec le MCP) et l'interface, puis affiche les
 * trois adresses une fois que les deux répondent.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const apiPort = process.env.AUDITR_PORT ?? '4318';
const uiPort = process.env.AUDITR_UI_PORT ?? '5173';
const dataDir = process.env.AUDITR_DATA ? resolve(process.env.AUDITR_DATA) : join(fileURLToPath(new URL('../', import.meta.url)), 'audits');
const env = { ...process.env, AUDITR_PORT: apiPort, AUDITR_UI_PORT: uiPort, FORCE_COLOR: '1' };

const children: ChildProcess[] = [];
function run(label: string, args: string[]) {
  const child = spawn('npm', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const prefix = `\x1b[2m${label.padEnd(3)}│\x1b[0m `;
  for (const stream of [child.stdout, child.stderr]) {
    let rest = '';
    stream!.on('data', (chunk: Buffer) => {
      const lines = (rest + chunk.toString()).split('\n');
      rest = lines.pop()!;
      for (const line of lines) if (line.trim()) process.stdout.write(prefix + line + '\n');
    });
  }
  child.on('exit', (code) => {
    if (!stopping) {
      console.error(`${label} s’est arrêté (code ${code}).`);
      stop(code ?? 1);
    }
  });
  children.push(child);
}

let stopping = false;
function stop(code = 0) {
  stopping = true;
  for (const c of children) c.kill('SIGTERM');
  setTimeout(() => process.exit(code), 300);
}
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());

run('api', ['run', 'dev', '-w', '@auditr/api', '--silent']);
run('ui', ['run', 'dev', '-w', '@auditr/ui', '--silent', '--', '--logLevel', 'warn']);

async function ready(url: string) {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(url)).ok) return true;
    } catch {
      // pas encore prêt
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

const [api, ui] = await Promise.all([ready(`http://127.0.0.1:${apiPort}/api/health`), ready(`http://127.0.0.1:${uiPort}/`)]);
const b = (s: string) => `\x1b[1m${s}\x1b[0m`;
console.log(`
  ${b('auditr')}
  Interface  ${ui ? b(`http://127.0.0.1:${uiPort}/`) : 'ne répond pas'}
  API        ${api ? `http://127.0.0.1:${apiPort}/api` : 'ne répond pas'}
  MCP        http://127.0.0.1:${apiPort}/mcp
  Données    ${dataDir}
`);
