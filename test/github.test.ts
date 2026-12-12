// gh as githor reads it for agents: the logs of failed checks stay small enough for a prompt.
import assert from 'node:assert/strict';
import test from 'node:test';

import type { RunResult, Runner } from '../src/server/exec.js';
import { GitHub, LOGS_KEEP } from '../src/server/github.js';

const ok = (stdout: string, code = 0): RunResult => ({ code, stdout, stderr: '', timedOut: false });

test('failed logs: the end of each failed run, a few runs, and never more than LOGS_KEEP in all', async () => {
  const runs = Array.from({ length: 12 }, (_, i) => ({ name: `job ${i}`, state: 'FAILURE', link: `https://github.com/acme/api/actions/runs/${100 + i}/job/1` }));
  const viewed: string[] = [];
  const runner: Runner = {
    async run(_cmd, args) {
      if (args[1] === 'checks') return ok(JSON.stringify(runs), 1);
      viewed.push(args[2]!);
      return ok(`${'x'.repeat(5000)}\n`.repeat(400));
    },
  };
  const logs = await new GitHub({ runner, cwd: '/', accountsStamp: async () => 'a' }).failedLogs({ owner: 'acme', repo: 'api', number: 1 });
  assert.ok(logs.length <= LOGS_KEEP, `${logs.length} characters`);
  assert.ok(viewed.length < runs.length, 'not every run is read');
  assert.match(logs, /more failed runs left out/);
});
