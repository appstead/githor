#!/usr/bin/env node
// githor [--root <folder>] [--port <n>] [--no-open]   serves the page and opens it in the browser
// githor serve --embed [--root <folder>]               for Claudestrator: prints {"port","token"} and lives until stdin closes
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Tools } from './shared/api.js';
import { Agents } from './server/agents.js';
import { Authoring } from './server/authoring.js';
import { handlers } from './server/api.js';
import { Checkouts } from './server/checkouts.js';
import { Claudestrator, findClaudestrator } from './server/claudestrator.js';
import { processRunner, processSpawner } from './server/exec.js';
import { GitHub } from './server/github.js';
import { serve } from './server/http.js';
import { NewsReader } from './server/news.js';
import { Opener } from './server/opener.js';
import { PrefsStore } from './server/prefs.js';
import { Writer } from './server/writer.js';

const USAGE = `githor: git across the repositories of a folder, with AI agents.

  githor [--root <folder>] [--port <n>] [--no-open]
  githor serve --embed [--root <folder>]

  --root   the folder whose subfolders are the checkouts (default: $GITHOR_ROOT, else Claudestrator's workspace
           when it runs githor, else the current folder)
  --port   the local port (default: any free one)
  --embed  for Claudestrator: print {"port","token"} as one JSON line, and stop when stdin closes`;

interface Args {
  root: string;
  port: number;
  open: boolean;
  embed: boolean;
}

function parse(argv: readonly string[]): Args | string {
  const a: Args = { root: process.env['GITHOR_ROOT'] || process.env['CLAUDESTRATOR_WORKSPACE'] || process.cwd(), port: 0, open: true, embed: false };
  const words = [...argv];
  if (words[0] === 'serve') words.shift();
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === '--root') a.root = words[++i] ?? '';
    else if (w === '--port') a.port = Number(words[++i]);
    else if (w === '--no-open') a.open = false;
    else if (w === '--embed') a.embed = true;
    else if (w === '--help' || w === '-h') return USAGE;
    else return `unknown argument ${w}\n\n${USAGE}`;
  }
  if (!a.root) return '--root needs a folder';
  if (!Number.isInteger(a.port) || a.port < 0 || a.port > 65535) return '--port needs a port number';
  a.root = path.resolve(a.root);
  return a;
}

async function main(): Promise<number> {
  const args = parse(process.argv.slice(2));
  if (typeof args === 'string') {
    process.stderr.write(`${args}\n`);
    return args === USAGE ? 0 : 2;
  }
  if (!(await fs.promises.stat(args.root).then((s) => s.isDirectory(), () => false))) {
    process.stderr.write(`githor: ${args.root} is not a folder\n`);
    return 2;
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const pkg = JSON.parse(await fs.promises.readFile(path.join(here, '..', '..', 'package.json'), 'utf8')) as { version?: string };
  const runner = processRunner();
  const checkouts = new Checkouts({ root: args.root, runner });
  const github = new GitHub({ runner, cwd: args.root });
  const cli = await findClaudestrator({ env: process.env, root: args.root });
  const claudestrator = cli ? new Claudestrator({ cli, runner, cwd: args.root }) : null;
  const agents = new Agents({ runner, spawner: processSpawner(), checkouts, github, claudestrator, claude: process.env['GITHOR_CLAUDE'] || 'claude' });
  const opener = new Opener(runner);
  const authoring = new Authoring({ checkouts, github, writer: new Writer({ runner, claude: process.env['GITHOR_CLAUDE'] || 'claude' }) });
  const log = (l: string): void => void process.stderr.write(`${l}\n`);
  void agents.sweep().catch((e: unknown) => log(`githor.sweep: ${e instanceof Error ? e.message : String(e)}`));

  let tools: { at: number; value: Promise<Tools> } | null = null;
  const readTools = async (): Promise<Tools> => {
    const [git, gh, claude] = await Promise.all([runner.run('git', ['--version'], { cwd: args.root }), github.status(), runner.run(process.env['GITHOR_CLAUDE'] || 'claude', ['--version'], { cwd: args.root })]);
    return { git: git.code === 0, gh, claude: claude.code === 0, claudestrator: cli };
  };
  const toolsNow = (refresh: boolean): Promise<Tools> => {
    if (refresh || !tools || Date.now() - tools.at > 60_000) tools = { at: Date.now(), value: readTools() };
    return tools.value;
  };

  const news = new NewsReader({
    runs: () => agents.list(),
    asked: async () => {
      await checkouts.ensureRead();
      return github.pulls({ tab: 'review', owners: checkouts.githubOwners(), refresh: false, localOf: (owner, name) => checkouts.localOf(owner, name) });
    },
  });
  const token = randomBytes(24).toString('base64url');
  const server = await serve({
    handlers: handlers({ root: args.root, version: pkg.version ?? '0.0.0', checkouts, github, agents, authoring, opener, tools: toolsNow, prefs: new PrefsStore(), news }),
    uiDir: path.join(here, '..', 'ui'),
    news: () => news.read(),
    token,
    port: args.port,
    log,
  });
  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    // The agents' programs end and their worktrees go with githor; one that will not end in time is the next sweep's.
    const ended = Promise.race([agents.shutdown(), new Promise<void>((done) => setTimeout(done, 10_000).unref())]);
    void ended.then(() => server.close()).finally(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  if (args.embed) {
    process.stdout.write(`${JSON.stringify({ port: server.port, token })}\n`);
    process.stdin.on('end', stop);
    process.stdin.resume();
    return -1;
  }
  // The token rides in the fragment: a browser sends it in no request and no Referer, and the page removes it.
  const page = `http://127.0.0.1:${server.port}/`;
  const url = `${page}#token=${token}`;
  process.stdout.write(`githor: ${args.root}\n`);
  if (!args.open) {
    process.stdout.write(`${url}\n`);
    return -1;
  }
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
  void runner.run(cmd, [url], { cwd: args.root, timeoutMs: 15_000 }).then((r) => {
    // explorer exits with 1 after it opened the page all the same.
    const opened = r.code === 0 || (cmd === 'explorer' && r.code === 1);
    process.stdout.write(opened ? `opened in your browser: ${page}\n` : `could not open a browser: open ${url}\n`);
  });
  return -1;
}

main().then(
  (code) => {
    if (code >= 0) process.exit(code);
  },
  (e: unknown) => {
    process.stderr.write(`githor: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  }
);
