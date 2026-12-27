import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('.', import.meta.url));
const checks = readdirSync(directory).filter(name => /^verify-psd-.*\.mjs$/.test(name)).sort();
if (!checks.length) throw new Error('No PSD checks found');
for (const name of checks) {
  console.log('Running', name);
  const result = spawnSync(process.execPath, [join(directory, name)], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
console.log(checks.length, 'PSD checks passed');
