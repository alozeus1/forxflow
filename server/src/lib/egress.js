// Pure egress (SSRF) policy shared by the main process (lib/http.js) and sandboxed children (piece runner).
// No imports from config: callers pass the policy so a child process can enforce exactly the parent's rules.
import net from 'node:net';

const PRIVATE = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) PRIVATE.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) PRIVATE.addSubnet(a, p, 'ipv6');

export function isPrivateIp(ip) {
  const fam = net.isIP(ip);
  if (!fam) return false;
  if (fam === 6 && ip.toLowerCase().startsWith('::ffff:')) return isPrivateIp(ip.slice(7));
  return PRIVATE.check(ip, fam === 6 ? 'ipv6' : 'ipv4');
}

export class EgressError extends Error { constructor(m) { super(m); this.code = 'EGRESS_BLOCKED'; } }

const nameMatch = (host, list) => list.some((n) => (n.startsWith('*.') ? host.endsWith(n.slice(1)) : host === n));

/** policy = { allowPrivate: bool, allowHosts: string[], denyHosts: string[] } → { checkTarget(hostname, ip) } */
export function makeEgressPolicy(policy = {}) {
  const allowPrivate = !!policy.allowPrivate;
  const deny = (policy.denyHosts || []).map((h) => String(h).toLowerCase());
  const cidrs = new net.BlockList(); const names = [];
  for (const h of policy.allowHosts || []) {
    const m = /^(.+)\/(\d+)$/.exec(h);
    if (m && net.isIP(m[1])) cidrs.addSubnet(m[1], Number(m[2]), net.isIP(m[1]) === 6 ? 'ipv6' : 'ipv4');
    else if (net.isIP(h)) cidrs.addAddress(h, net.isIP(h) === 6 ? 'ipv6' : 'ipv4');
    else names.push(String(h).toLowerCase());
  }
  function checkTarget(hostname, ip) {
    const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
    if (nameMatch(host, deny)) throw new EgressError(`Egress to ${host} is denied by policy`);
    if (allowPrivate) return;
    if (nameMatch(host, names)) return;
    const fam = net.isIP(ip);
    if (fam && cidrs.check(ip, fam === 6 ? 'ipv6' : 'ipv4')) return;
    if (isPrivateIp(ip)) throw new EgressError(`Blocked request to private address ${ip} (${host}). Add it to FORXFLOW_EGRESS_ALLOW_HOSTS to permit internal services.`);
  }
  return { checkTarget };
}
