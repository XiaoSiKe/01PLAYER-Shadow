import { lookup } from 'node:dns';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { Agent } from 'undici';
import { problem } from './domain-common.mjs';

export const yapiOrigin = 'https://api.01yapi.com';
const benchmark = ipaddr.parseCIDR('198.18.0.0/15');
const benchmarkV6 = ipaddr.parseCIDR('2001:2::/48');
const globalV6 = ipaddr.parseCIDR('2000::/3');
const specialV6 = ipaddr.parseCIDR('2001::/23');

function publicAddress(ip) {
  if (ip.range() !== 'unicast') return false;
  if (ip.kind() === 'ipv4') return !ip.match(benchmark);
  return ip.match(globalV6) && !ip.match(specialV6);
}

export function checkPersonalHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const usable = isIP(host)
    ? publicAddress(ipaddr.parse(host))
    : host.includes('.') && !/\.(?:localhost|local|internal)$/.test(host);
  if (!usable) problem(403, '个人模型接口需要使用公网 HTTPS 地址。');
}

export function allowedModelAddress(address, hostname, yapiTunnel) {
  const ip = ipaddr.parse(address);
  // A transparent VPN can answer this known vendor with an RFC 2544 fake IP.
  // TLS must still authenticate the exact vendor on port 443; redirects stay disabled.
  if (yapiTunnel && hostname === 'api.01yapi.com' && ip.kind() === 'ipv4' && ip.match(benchmark)) return true;
  return publicAddress(ip);
}

export function modelSocketAddresses(records, host, yapiTunnel) {
  // Some VPNs pair their IPv4 tunnel with an unusable IPv6 benchmark address.
  const candidates = yapiTunnel && host === 'api.01yapi.com'
    ? records.filter(({ address, family }) => family !== 6 || !ipaddr.parse(address).match(benchmarkV6))
    : records;
  return candidates.every(({ address }) => allowedModelAddress(address, host, yapiTunnel)) ? candidates : [];
}

function dispatcherFor(yapiTunnel) {
  // This is the socket's actual lookup, so a second resolution cannot substitute a private address.
  return new Agent({ connect: {
    lookup(host, options, callback) {
      lookup(host, { ...options, all: true }, (error, records) => {
        if (error) return callback(error);
        const candidates = modelSocketAddresses(records, host, yapiTunnel);
        if (!candidates.length)
          return callback(new Error('个人模型接口仅允许公网地址。'));
        if (options.all) return callback(null, candidates);
        callback(null, candidates[0].address, candidates[0].family);
      });
    },
  } });
}

export const publicDispatcher = dispatcherFor(false);
const yapiDispatcher = dispatcherFor(true);

export function modelFetch(row, url, options) {
  const request = { ...options, redirect: 'error' };
  if (row.owner_id)
    request.dispatcher = new URL(url).origin === yapiOrigin ? yapiDispatcher : publicDispatcher;
  return fetch(url, request);
}
