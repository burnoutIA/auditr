import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

/**
 * Lecture d'un média de la page (RGAA thème 4) : ce qui est dit, ce qui se voit,
 * et les pistes de texte qui l'accompagnent. Tout se fait en local :
 * - ffmpeg extrait la bande son et des images clés (changements de plan) ;
 * - Parakeet TDT 0.6B v3 (NVIDIA, multilingue, CC-BY 4.0) transcrit le son,
 *   sur le processeur, par `scripts/transcribe.py` lancé avec uv ;
 * - les pistes `<track>` (WebVTT ou SRT) sont lues et comparées à ce qui est dit.
 * La transcription est une machine : elle se trompe sur les noms propres et le
 * bruit. Ce qu'elle établit, c'est ce qui est dit dans les grandes lignes, de quoi
 * juger si sous-titres, transcription et audiodescription le restituent.
 */

const run = promisify(execFile);
const SCRIPT = fileURLToPath(new URL('../../scripts/transcribe.py', import.meta.url));

export interface Cue {
  start: number;
  end: number;
  text: string;
}

export interface MediaTrackText {
  kind: string;
  srclang?: string;
  label?: string;
  src: string;
  /** Sous-titres générés par la reconnaissance vocale du lecteur (YouTube : kind « asr »). */
  automatic?: boolean;
  cues: Cue[];
  /** Part des mots prononcés (transcription) qu'on retrouve dans la piste, 0 à 1. */
  speechCoverage?: number;
  error?: string;
}

export interface MediaAnalysis {
  src: string;
  kind: 'video' | 'audio';
  duration?: number;
  /** Durée réellement analysée (maxSeconds). */
  analysedSeconds?: number;
  hasAudio: boolean;
  transcript?: { model: string; segments: Cue[]; text: string };
  tracks: MediaTrackText[];
  /** Part des mots prononcés qu'on retrouve dans le texte de la page (une transcription publiée ?). */
  pageTextCoverage?: number;
  keyframes: { t: number; png: Uint8Array }[];
  /** Lecteur tiers lu dans la page (sans téléchargement du fichier). */
  player?: { provider: string; id?: string; title?: string };
  limits: string[];
}

async function has(cmd: string) {
  return run('sh', ['-c', `command -v ${cmd}`]).then(
    () => true,
    () => false,
  );
}

/** Les outils externes sont-ils là ? (ffmpeg, ffprobe, uv ; le modèle se télécharge au premier usage.) */
export async function mediaToolsAvailable(): Promise<{ ok: boolean; missing: string[] }> {
  const missing: string[] = [];
  for (const c of ['ffmpeg', 'ffprobe', 'uv']) if (!(await has(c))) missing.push(c);
  return { ok: missing.length === 0, missing };
}

/** Le modèle est-il déjà en local ? (sinon, le premier usage le télécharge : 2,4 Go). */
export function asrModelPresent() {
  const dirs = [process.env.AUDITR_ASR_MODEL_DIR, join(homedir(), '.cache/auditr/models/parakeet-tdt-0.6b-v3-onnx'), join(homedir(), '.cache/pi-voice/models/parakeet-tdt-0.6b-v3-onnx')];
  return dirs.some((d) => d && existsSync(join(d, 'encoder-model.onnx.data')));
}

/** Une piste à comparer : son texte brut, ou l'erreur rencontrée en la lisant. */
export type TrackInput = { kind: string; srclang?: string; label?: string; src: string; text?: string; error?: string };

/** Analyse d'un fichier média déjà téléchargé. */
export async function analyseMediaFile(file: string, opts: { maxSeconds?: number; frames?: number; tracks?: TrackInput[]; pageText?: string; src?: string; kind?: 'video' | 'audio' } = {}): Promise<MediaAnalysis> {
  const maxSeconds = opts.maxSeconds ?? 900;
  const dir = await mkdtemp(join(tmpdir(), 'auditr-media-'));
  const limits: string[] = [];
  try {
    const probe = JSON.parse((await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', file])).stdout);
    const duration = Number(probe.format?.duration) || undefined;
    const types = new Set<string>((probe.streams ?? []).map((s: any) => s.codec_type));
    const hasAudio = types.has('audio');
    const hasVideo = types.has('video') && opts.kind !== 'audio';
    const analysed = duration ? Math.min(duration, maxSeconds) : maxSeconds;
    if (duration && duration > maxSeconds) limits.push(`Seules les ${maxSeconds} premières secondes sont analysées (média de ${Math.round(duration)} s) : relance avec maxSeconds pour tout lire.`);

    let transcript: MediaAnalysis['transcript'];
    if (hasAudio) {
      const wav = join(dir, 'son.wav');
      await run('ffmpeg', ['-loglevel', 'error', '-y', '-i', file, '-t', String(analysed), '-vn', '-ac', '1', '-ar', '16000', '-sample_fmt', 's16', wav]);
      const out = await new Promise<string>((resolve, reject) => {
        const p = spawn('uv', ['run', '-q', SCRIPT, wav, '--threads', '4'], { stdio: ['ignore', 'pipe', 'pipe'] });
        let o = '';
        let e = '';
        p.stdout.on('data', (d) => (o += d));
        p.stderr.on('data', (d) => (e += d));
        const timer = setTimeout(() => p.kill('SIGKILL'), (analysed * 2 + 600) * 1000);
        p.on('close', (code) => {
          clearTimeout(timer);
          if (code === 0) resolve(o);
          else reject(new Error(`Transcription en échec (${code}) : ${e.split('\n').filter(Boolean).slice(-3).join(' ')}`));
        });
      });
      const t = JSON.parse(out) as { model: string; segments: Cue[] };
      transcript = { model: t.model, segments: t.segments, text: t.segments.map((s) => s.text).join(' ') };
      if (!t.segments.length) limits.push('Aucune parole détectée dans la bande son (musique, bruit ou silence) : la transcription est vide.');
    } else limits.push('Pas de piste son.');

    const keyframes: MediaAnalysis['keyframes'] = [];
    if (hasVideo) {
      const n = opts.frames ?? 8;
      // Changements de plan d'abord ; à défaut (plan fixe), des images régulières.
      const grab = async (filter: string) => {
        await rm(join(dir, 'frames'), { recursive: true, force: true });
        await run('mkdir', ['-p', join(dir, 'frames')]);
        const { stderr } = await run('ffmpeg', ['-y', '-t', String(analysed), '-i', file, '-vf', `${filter},scale=480:-2,showinfo`, '-fps_mode', 'vfr', '-frames:v', String(n), join(dir, 'frames', 'f%03d.png')], { maxBuffer: 64 * 1024 * 1024 });
        const times = [...stderr.matchAll(/pts_time:([\d.]+)/g)].map((m) => Number(m[1]));
        const files = (await readdir(join(dir, 'frames'))).sort();
        return Promise.all(files.map(async (f, i) => ({ t: Math.round((times[i] ?? 0) * 10) / 10, png: new Uint8Array(await readFile(join(dir, 'frames', f))) })));
      };
      let frames = await grab(`select='eq(n\\,0)+gt(scene\\,0.3)'`);
      if (frames.length < Math.min(3, n) && analysed > 2) frames = await grab(`fps=${(Math.min(n, 6) / analysed).toFixed(4)}`);
      keyframes.push(...frames);
    }

    const transcriptWords = transcript ? words(transcript.text) : new Set<string>();
    const tracks = (opts.tracks ?? []).map((t) => {
      if (t.error || t.text === undefined) return { kind: t.kind, srclang: t.srclang, label: t.label, src: t.src, cues: [], error: t.error ?? 'Piste illisible' };
      const cues = parseCues(t.text).filter((c) => c.start < analysed);
      return { kind: t.kind, srclang: t.srclang, label: t.label, src: t.src, cues, speechCoverage: transcriptWords.size ? coverage(transcriptWords, words(cues.map((c) => c.text).join(' '))) : undefined };
    });
    return {
      src: opts.src ?? file,
      kind: opts.kind ?? (hasVideo ? 'video' : 'audio'),
      duration: duration && Math.round(duration * 10) / 10,
      analysedSeconds: Math.round(analysed * 10) / 10,
      hasAudio,
      transcript,
      tracks,
      pageTextCoverage: transcriptWords.size && opts.pageText ? coverage(transcriptWords, words(opts.pageText)) : undefined,
      keyframes,
      limits,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Mots de 3 lettres et plus, sans accents ni casse. */
export function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3),
  );
}

/** Part des mots de `spoken` présents dans `other`. */
export function coverage(spoken: Set<string>, other: Set<string>) {
  if (!spoken.size) return undefined;
  let n = 0;
  for (const w of spoken) if (other.has(w)) n++;
  return Math.round((n / spoken.size) * 100) / 100;
}

/** WebVTT ou SRT : horodatages et texte, sans balises. */
export function parseCues(text: string): Cue[] {
  const time = (s: string) => {
    const p = s.trim().replace(',', '.').split(':').map(Number);
    return p.length === 3 ? p[0]! * 3600 + p[1]! * 60 + p[2]! : p[0]! * 60 + p[1]!;
  };
  const cues: Cue[] = [];
  for (const block of text.replace(/\r/g, '').split(/\n{2,}/)) {
    const lines = block.split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, b] = lines[i]!.split('-->');
    const t = lines
      .slice(i + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .trim();
    if (t) cues.push({ start: time(a!), end: time(b!.trim().split(/\s/)[0]!), text: t });
  }
  return cues;
}

/** Écrit un média reçu en mémoire dans un fichier temporaire, analyse, puis efface. */
export async function analyseMediaBytes(bytes: Uint8Array, opts: Parameters<typeof analyseMediaFile>[1]) {
  const dir = await mkdtemp(join(tmpdir(), 'auditr-media-in-'));
  try {
    const f = join(dir, 'media');
    await writeFile(f, bytes);
    return await analyseMediaFile(f, opts);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Format json3 des sous-titres YouTube : événements horodatés en ms, texte en segments. */
export function parseJson3(data: { events?: { tStartMs?: number; dDurationMs?: number; segs?: { utf8?: string }[] }[] }): Cue[] {
  const cues: Cue[] = [];
  for (const e of data.events ?? []) {
    const text = (e.segs ?? []).map((x) => x.utf8 ?? '').join('').replace(/\s+/g, ' ').trim();
    if (!text || e.tStartMs === undefined) continue;
    cues.push({ start: e.tStartMs / 1000, end: (e.tStartMs + (e.dDurationMs ?? 0)) / 1000, text });
  }
  return cues;
}

/**
 * Analyse d'un média lu dans son lecteur, à partir des pistes que le lecteur
 * charge : les sous-titres automatiques, s'il y en a, tiennent lieu de ce qui
 * est dit ; les autres pistes et le texte de la page leur sont comparés.
 */
export function playerAnalysis(o: {
  src: string;
  player: NonNullable<MediaAnalysis['player']>;
  duration?: number;
  tracks: (Omit<MediaTrackText, 'speechCoverage'> & { automatic: boolean })[];
  pageText: string;
  keyframes: MediaAnalysis['keyframes'];
  limits: string[];
}): MediaAnalysis {
  const asr = o.tracks.find((t) => t.automatic && t.cues.length);
  const spoken = asr ? words(asr.cues.map((c) => c.text).join(' ')) : new Set<string>();
  const limits = [...o.limits];
  if (asr) limits.push(`Ce qui est dit vient des sous-titres automatiques du lecteur (${asr.label ?? asr.srclang}) : une reconnaissance vocale, qui ne compte pas comme sous-titres pertinents, mais suffit à savoir ce qui est dit.`);
  else limits.push("Pas de sous-titres automatiques : ce qui est dit n'est pas connu par l'outil. Les pistes de l'auteur sont données telles quelles, sans comparaison.");
  return {
    src: o.src,
    kind: 'video',
    duration: o.duration,
    hasAudio: true,
    player: o.player,
    transcript: asr ? { model: `sous-titres automatiques du lecteur ${o.player.provider}`, segments: asr.cues, text: asr.cues.map((c) => c.text).join(' ') } : undefined,
    tracks: o.tracks.map((t) => ({ ...t, speechCoverage: !t.automatic && spoken.size ? coverage(spoken, words(t.cues.map((c) => c.text).join(' '))) : undefined })),
    pageTextCoverage: spoken.size ? coverage(spoken, words(o.pageText)) : undefined,
    keyframes: o.keyframes,
    limits,
  };
}
