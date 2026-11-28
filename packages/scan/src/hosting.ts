import { promises as dns } from 'node:dns';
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
