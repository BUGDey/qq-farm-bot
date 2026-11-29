// Static verification only: no imports of the real QQ runtime.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
for (const file of ['napcat/channel-supervisor.mjs', 'napcat/plugins/qq-miniapp-openauth/index.mjs', 'napcat/plugins/qq-miniapp-openauth/quick-login.mjs']) {
  const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status || 1);
}
const dockerfile = fs.readFileSync('napcat/Dockerfile', 'utf8');
if (!dockerfile.includes('COPY napcat/channel-supervisor.mjs /opt/qq-farm-bot/channel-supervisor.mjs')) throw new Error('Supervisor not packaged');
