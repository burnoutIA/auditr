import { promises as dns } from 'node:dns';
import tls from 'node:tls';
import { assertWebUrl } from './scan.ts';
import { siteOf } from './network.ts';

/**
 * Faits publics sur l'hébergement d'un service : adresses, noms inverses,
 * serveurs de noms, en-têtes HTTP de la page. Ils aident à identifier
 * l'hébergeur et le CDN (critères 8.x), avant de chercher ses engagements
 * publiés ou d'interroger le commanditaire. Des faits, sans jugement : en
 * déduire l'hébergeur reste le travail de l'agent.
 */
export interface HostingFacts {
  url: string;
  finalUrl?: string;
  host: string;
  site: string;
  cname: string[];
  addresses: { ip: string; family: 4 | 6; reverse: string[] }[];
  nameServers: string[];
  status?: number;
  /** En-têtes qui trahissent serveur, CDN, cache et protocoles (server, via, x-cache, cf-ray, alt-svc…). */
  headers: Record<string, string>;
  /** `alt-svc` annonce HTTP/3. */
  http3: boolean;
  errors: string[];
}

const TELLING = /^(server|via|x-powered-by|x-cache|x-cache-hits|x-served-by|cf-ray|cf-cache-status|x-amz-cf-id|x-amz-cf-pop|x-azure-ref|x-vercel-id|x-vercel-cache|x-nf-request-id|x-github-request-id|x-fastly-request-id|x-akamai-transformed|x-iinfo|x-sucuri-id|x-ovh-[a-z-]+|x-cdn|x-hosted-by|x-generator|alt-svc|strict-transport-security|content-encoding|cache-control|age|server-timing)$/i;

const settle = async <T>(p: Promise<T>, errors: string[], what: string): Promise<T | undefined> => {
  try {
    return await p;
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code !== 'ENODATA' && code !== 'ENOTFOUND') errors.push(`${what} : ${code ?? (e instanceof Error ? e.message : e)}`);
    return undefined;
  }
};

/** IPv6 et TLS 1.3 d'un domaine : le critère 3.3 exclut les services tiers en IPv4 seul. */
export interface HostProtocols {
  host: string;
  ipv6: boolean;
  /** Négociation forcée en TLS 1.3 : `true` si le serveur l'accepte. */
  tls13: boolean | null;
}

export async function hostProtocols(hosts: string[], timeoutMs = 5_000): Promise<HostProtocols[]> {
  const one = async (host: string): Promise<HostProtocols> => {
    const ipv6 = await dns.resolve6(host).then((a) => a.length > 0, () => false);
    const tls13 = await new Promise<boolean | null>((resolve) => {
      const s = tls.connect({ host, port: 443, servername: host, minVersion: 'TLSv1.3' }, () => {
        resolve(s.getProtocol() === 'TLSv1.3');
        s.end();
      });
      s.on('error', (e: NodeJS.ErrnoException) => resolve(/ENOTFOUND|ECONNREFUSED|EHOSTUNREACH/.test(e.code ?? '') ? null : false));
      s.setTimeout(timeoutMs, () => {
        resolve(null);
        s.destroy();
      });
    });
    return { host, ipv6, tls13 };
  };
  return Promise.all([...new Set(hosts)].slice(0, 40).map(one));
}

export async function hostingFacts(url: string, opts: { timeoutMs?: number } = {}): Promise<HostingFacts> {
  const u = assertWebUrl(url);
  const host = u.hostname;
  const site = siteOf(host);
  const errors: string[] = [];

  const [v4, v6, cname, ns] = await Promise.all([
    settle(dns.resolve4(host), errors, 'DNS A'),
    settle(dns.resolve6(host), errors, 'DNS AAAA'),
    settle(dns.resolveCname(host), errors, 'DNS CNAME'),
    settle(dns.resolveNs(site), errors, 'DNS NS'),
  ]);
  const ips = [...(v4 ?? []).map((ip) => ({ ip, family: 4 as const })), ...(v6 ?? []).map((ip) => ({ ip, family: 6 as const }))].slice(0, 6);
  const addresses = await Promise.all(ips.map(async (a) => ({ ...a, reverse: (await settle(dns.reverse(a.ip), [], 'reverse')) ?? [] })));

  let status: number | undefined;
  let finalUrl: string | undefined;
  const headers: Record<string, string> = {};
  try {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000), headers: { 'accept-encoding': 'gzip, br' } });
    status = res.status;
    finalUrl = res.url;
    res.headers.forEach((v, k) => {
      if (TELLING.test(k)) headers[k] = v.length > 300 ? `${v.slice(0, 300)}…` : v;
    });
    await res.body?.cancel();
  } catch (e) {
    errors.push(`HTTP : ${e instanceof Error ? e.message : e}`);
  }

  return {
    url,
    finalUrl,
    host,
    site,
    cname: cname ?? [],
    addresses,
    nameServers: ns ?? [],
    status,
    headers,
    http3: /\bh3\b/.test(headers['alt-svc'] ?? ''),
    errors,
  };
}
