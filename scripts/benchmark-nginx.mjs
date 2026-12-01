import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { join } from 'node:path';
import tls from 'node:tls';
import { setTimeout as sleep } from 'node:timers/promises';

export async function startBenchmarkNginx(sandbox, upstream) {
  const dir = join(sandbox, 'nginx');
  await mkdir(dir);
  const cert = join(dir, 'loopback.crt'), key = join(dir, 'loopback.key');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert,
  ], { stdio: 'pipe' });
  const previousCerts = tls.getCACertificates();
  const localCert = await readFile(cert, 'utf8');
  const socket = net.createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  const origin = 'https://127.0.0.1:' + port;
  const config = await readFile(new URL('../deploy/nginx/api-location.conf', import.meta.url), 'utf8');
  const limits = await readFile(new URL('../deploy/nginx/limits.conf', import.meta.url), 'utf8');
  // The only change to the shipped API rules targets this run's private Node process.
  const upstreamDirective = 'proxy_pass http://127.0.0.1:4186;';
  const proxyLines = config.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.startsWith('proxy_pass '));
  if (proxyLines.length !== 1 || proxyLines[0] !== upstreamDirective)
    throw Error('无法将全部反向代理流量限制在本轮独立上游服务');
  await writeFile(join(dir, 'server.conf'), [
    'daemon off;', 'worker_processes 1;', 'worker_rlimit_nofile 4096;', 'pid bench.pid;',
    'error_log stderr crit;', 'events { worker_connections 2048; }', 'http {',
    'access_log off;', 'client_body_temp_path client-temp;', 'proxy_temp_path proxy-temp;',
    'fastcgi_temp_path fastcgi-temp;', 'uwsgi_temp_path uwsgi-temp;', 'scgi_temp_path scgi-temp;',
    limits, 'server {', 'listen 127.0.0.1:' + port + ' ssl;', 'server_name localhost;',
    'ssl_certificate loopback.crt;', 'ssl_certificate_key loopback.key;',
    'location = /bench-ready { return 204; }',
    config.replace(/^\s*proxy_pass\s+[^;]+;/m, '    proxy_pass ' + upstream + ';'), '} }',
  ].join('\n'));
  execFileSync('nginx', ['-p', dir, '-c', 'server.conf', '-t'], { stdio: 'pipe' });
  const child = spawn('nginx', ['-p', dir, '-c', 'server.conf'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let errors = '';
  child.stderr.on('data', (data) => { errors = (errors + data).slice(-1500); });
  const exited = once(child, 'exit');
  async function stop() {
    try {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      await exited;
    } finally { tls.setDefaultCACertificates(previousCerts); }
  }
  try {
    tls.setDefaultCACertificates([...previousCerts, localCert]);
    let lastError;
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null || child.signalCode !== null) throw Error('Nginx 启动失败 ' + errors);
      try {
        const ready = await fetch(origin + '/bench-ready', { redirect: 'error', signal: AbortSignal.timeout(1000) });
        if (ready.status === 204) return { origin, stop };
      } catch (error) { lastError = error; }
      await sleep(50);
    }
    throw Error('Nginx 无法就绪 ' + (lastError?.cause?.message || errors));
  } catch (error) {
    await stop();
    throw error;
  }
}
