// Shared by the tests that need Redis. They run against a throwaway Redis on a free port, never the one in .env.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const serverPath = fileURLToPath(new URL('../src/server-step6.js', import.meta.url));

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function freePort() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
}

export async function waitFor(description, check, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    assert.ok(Date.now() < deadline, `timed out waiting for: ${description}`);
    await sleep(50);
  }
}

function hasExited(child) {
  return child.exitCode !== null || child.signalCode !== null;
}

/** Stops a child process and waits for it to exit. Does nothing if it never started or has already exited. */
export async function stop(child, signal = 'SIGTERM') {
  if (!child || hasExited(child)) return;
  const exited = once(child, 'exit');
  child.kill(signal);
  await exited;
}

/** Waits until a child prints `text`, failing with its output if it exits or takes too long. */
async function waitForOutput(child, name, text) {
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  try {
    await waitFor(name, () => {
      assert.ok(!hasExited(child) || output.includes(text), `${name} exited early`);
      return output.includes(text);
    });
  } catch (err) {
    await stop(child, 'SIGKILL');
    throw new Error(`${err.message}\n${output}`);
  }
}

/** Starts an empty Redis that saves nothing to disk. */
export async function startRedis(port, extraArgs = []) {
  const child = spawn('redis-server', ['--port', String(port), '--bind', '127.0.0.1', '--save', '', '--appendonly', 'no', ...extraArgs]);
  try {
    await once(child, 'spawn');
  } catch (err) {
    throw new Error(`Could not start redis-server. Is Redis installed and on your PATH? (${err.message})`);
  }
  await waitForOutput(child, 'redis-server', 'Ready to accept connections');
  return child;
}

/** Starts src/server-step6.js against the Redis on redisPort, allowing 20 requests per 10 seconds unless env says otherwise. */
export async function startStep6Server(port, redisPort, env = {}) {
  const child = spawn(process.execPath, [serverPath], {
    // Set every variable, so values in .env can't change the limit or point the server at another Redis
    env: {
      ...process.env,
      PORT: String(port),
      REDIS_URL: '',
      REDIS_HOST: '127.0.0.1',
      REDIS_PORT: String(redisPort),
      REDIS_PASSWORD: '',
      REDIS_FAILURE_MODE: '',
      TRUST_PROXY: '',
      RATE_LIMIT_MAX: '20',
      RATE_LIMIT_WINDOW_SECONDS: '10',
      ...env
    }
  });
  await waitForOutput(child, `server on port ${port}`, 'listening on');
  return child;
}
