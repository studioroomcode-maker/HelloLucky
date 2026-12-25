import { spawnSync } from 'node:child_process';
if (process.env.EAS_BUILD_PLATFORM === 'android') {
  const result = spawnSync('npm', ['run', 'verify:android'], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(1);
}
