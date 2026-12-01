import assert from 'node:assert/strict';
import { verifyDeployment } from './smoke.mjs';

try {
  const site = new URL(process.argv[2] || 'https://shadow.01aiedu.com');
  assert.equal(site.protocol, 'https:');
  console.log(JSON.stringify(await verifyDeployment(site)));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
