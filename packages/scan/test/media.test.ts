import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { asrModelPresent, closeSharedBrowser, coverage, mediaToolsAvailable, PageSession, parseCues, parseJson3, playerAnalysis, words } from '../src/index.ts';

afterAll(() => closeSharedBrowser());

describe('pistes de texte d’un média', () => {
  it('lit WebVTT et SRT, sans balises', () => {
    const vtt = 'WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.500 align:start\n<v Marie>Bonjour <b>à tous</b>\n\n00:01.5 --> 00:03.0\nSuite';
    expect(parseCues(vtt)).toEqual([
      { start: 0, end: 1.5, text: 'Bonjour à tous' },
      { start: 1.5, end: 3, text: 'Suite' },
    ]);
    expect(parseCues('1\n00:00:02,000 --> 00:00:04,250\nLigne un\nligne deux\n')).toEqual([{ start: 2, end: 4.25, text: 'Ligne un ligne deux' }]);
  });

  it('mesure la part des mots prononcés retrouvés dans un texte', () => {
    const spoken = words('Les déchets verts se déposent en déchèterie le samedi');
    expect(coverage(spoken, words('Déposez vos dechets verts en DÉCHÈTERIE'))).toBe(0.5);
    expect(coverage(spoken, words(''))).toBe(0);
  });
});

// Lecture réelle : il faut ffmpeg, uv et le modèle en local (2,4 Go), et une voix de test.
const VOICE = '/usr/share/sounds/alsa/Front_Center.wav';
const ready = (await mediaToolsAvailable()).ok && asrModelPresent() && existsSync(VOICE);

describe.skipIf(!ready)('lecture d’une vidéo de la page', () => {
  it('transcrit la bande son, prend les images clés et compare les sous-titres', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'auditr-media-test-'));
    const mp4 = join(dir, 'v.mp4');
    // Deux plans (rouge puis bleu) et une voix qui dit « Front center ».
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=320x240:d=1.5', '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:d=1.5', '-i', VOICE,
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0,format=yuv420p[v];[2:a]apad[a]', '-map', '[v]', '-map', '[a]', '-t', '3', '-c:v', 'libx264', '-c:a', 'aac', mp4]);
    const files: Record<string, [string, Buffer | string]> = {
      '/': ['text/html; charset=utf-8', '<!doctype html><html lang="fr"><title>Vidéo</title><video controls src="/v.mp4"><track kind="captions" srclang="fr" src="/c.vtt"></video><p>Rien d’autre.</p></html>'],
      '/v.mp4': ['video/mp4', readFileSync(mp4)],
      '/c.vtt': ['text/vtt', 'WEBVTT\n\n00:00.000 --> 00:02.000\nFront\n'],
    };
    const srv = createServer((q, res) => {
      const f = files[q.url ?? '/'] ?? files['/']!;
      res.writeHead(200, { 'content-type': f[0] }).end(f[1]);
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const s = await PageSession.open(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/`);
    try {
      const r = await s.media({ index: 0 });
      if ('thirdParty' in r) throw new Error('lecteur tiers inattendu');
      expect(r.hasAudio).toBe(true);
      expect(r.transcript!.text.toLowerCase()).toMatch(/front/);
      expect(r.transcript!.text.toLowerCase()).toMatch(/cent/);
      expect(r.keyframes.length).toBeGreaterThanOrEqual(2);
      expect(r.tracks[0]).toMatchObject({ kind: 'captions', srclang: 'fr' });
      expect(r.tracks[0]!.speechCoverage).toBe(0.5);
      expect(r.pageTextCoverage).toBe(0);
    } finally {
      await s.close();
      srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 180_000);

});

describe('lecteur tiers', () => {
  it('lit les sous-titres YouTube au format json3', () => {
    const cues = parseJson3({ events: [{ tStartMs: 0, dDurationMs: 2000 }, { tStartMs: 1000, dDurationMs: 1500, segs: [{ utf8: 'bonjour' }, { utf8: ' à\ntous' }] }, { tStartMs: 3000, segs: [{ utf8: '\n' }] }] });
    expect(cues).toEqual([{ start: 1, end: 2.5, text: 'bonjour à tous' }]);
  });

  it('prend les sous-titres automatiques pour ce qui est dit, et y compare les autres', () => {
    const cue = (text: string) => ({ start: 0, end: 1, text });
    const r = playerAnalysis({
      src: 'https://www.youtube.com/embed/x',
      player: { provider: 'youtube', id: 'x' },
      tracks: [
        { kind: 'captions', srclang: 'fr', src: 'a', automatic: false, cues: [cue('Collecte des déchets verts')] },
        { kind: 'captions', srclang: 'fr', src: 'b', automatic: true, cues: [cue('la collecte des déchets verts le samedi')] },
      ],
      pageText: 'Rien sur la collecte.',
      keyframes: [],
      limits: [],
    });
    expect(r.transcript?.text).toBe('la collecte des déchets verts le samedi');
    expect(r.tracks[0]!.speechCoverage).toBe(0.8);
    expect(r.tracks[1]!.speechCoverage).toBeUndefined();
    expect(r.pageTextCoverage).toBe(0.2);
  });

  it('ne lit pas un lecteur qu’il ne connaît pas', async () => {
    const html = '<!doctype html><html lang="fr"><title>Vidéo</title><iframe title="Présentation" src="https://player.vimeo.com/video/123456789"></iframe></html>';
    const srv = createServer((_q, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const s = await PageSession.open(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/`);
    try {
      expect(await s.media({ index: 0 })).toMatchObject({ thirdParty: { provider: 'vimeo', id: '123456789' } });
    } finally {
      await s.close();
      srv.close();
    }
  }, 60_000);
});

// Lecteur YouTube réel : demande le réseau, donc seulement sur demande (AUDITR_TEST_YOUTUBE=1).
describe.skipIf(!process.env.AUDITR_TEST_YOUTUBE)('lecteur YouTube réel', () => {
  it('lit les pistes de l’auteur et automatiques sans télécharger la vidéo', async () => {
    const html = '<!doctype html><html lang="fr"><title>Vidéo</title><iframe width="640" height="360" title="Vidéo" src="https://www.youtube.com/embed/M7lc1UVf-VE"></iframe></html>';
    const srv = createServer((_q, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const s = await PageSession.open(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/`);
    try {
      const r = await s.media({ index: 0, frames: 3 });
      if ('thirdParty' in r) throw new Error('lecteur non lu');
      expect(r.player).toMatchObject({ provider: 'youtube', id: 'M7lc1UVf-VE' });
      expect(r.tracks.some((t) => t.automatic && t.cues.length > 10)).toBe(true);
      expect(r.tracks.some((t) => !t.automatic && (t.speechCoverage ?? 0) > 0.5)).toBe(true);
      expect(r.keyframes.length).toBe(3);
    } finally {
      await s.close();
      srv.close();
    }
  }, 120_000);
});
