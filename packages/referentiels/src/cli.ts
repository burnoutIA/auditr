import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildCrosswalk } from './build/crosswalk.ts';
import { buildRaam } from './build/raam.ts';
import { buildRgaa } from './build/rgaa.ts';
import { buildRgesn } from './build/rgesn.ts';
import { buildWcag } from './build/wcag.ts';
import { fetchSources } from './fetch.ts';
import { DATA_DIR } from './paths.ts';
import { Crosswalk, Referential } from './schema.ts';

const BUILDERS = { rgaa: buildRgaa, wcag: buildWcag, raam: buildRaam, rgesn: buildRgesn };

async function build(): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true });
  const refs: Referential[] = [];
  for (const [id, builder] of Object.entries(BUILDERS)) {
    const ref = Referential.parse(await builder());
    refs.push(ref);
    await writeJson(`${id}.json`, ref);

    const tests = ref.criteria.reduce((n, c) => n + c.tests.length, 0);
    const glossaryIds = new Set(ref.glossary.map((g) => g.id));
    const dangling = new Set(
      ref.criteria.flatMap((c) => [...c.glossaryRefs, ...c.tests.flatMap((t) => t.glossaryRefs)]).filter((g) => !glossaryIds.has(g)),
    );
    console.log(
      `  ${ref.shortName} ${ref.version} : ${ref.themes.length} thèmes, ${ref.criteria.length} critères, ${tests} tests, ${ref.glossary.length} entrées de glossaire` +
        (dangling.size ? ` — ⚠ ${dangling.size} renvoi(s) glossaire non résolu(s) : ${[...dangling].join(', ')}` : ''),
    );
  }

  const crosswalk = Crosswalk.parse(buildCrosswalk(refs));
  await writeJson('crosswalk.json', crosswalk);
  console.log(`  Correspondances : ${crosswalk.edges.length} liens (axe-core ${crosswalk.tools['axe-core']})`);

  await writeJson(
    'index.json',
    refs.map((r) => ({
      id: r.id,
      version: r.version,
      shortName: r.shortName,
      name: r.name,
      domain: r.domain,
      defaultScope: r.defaultScope,
      criteria: r.criteria.filter((c) => !c.obsolete).length,
      file: `${r.id}.json`,
    })),
  );
}

async function writeJson(name: string, data: unknown): Promise<void> {
  await writeFile(join(DATA_DIR, name), JSON.stringify(data, null, 2) + '\n');
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'fetch') {
  console.log('Téléchargement des sources officielles…');
  await fetchSources(args);
} else if (cmd === 'build') {
  console.log('Génération des référentiels…');
  await build();
} else {
  console.error('Usage : referentiels <fetch [id…] | build>');
  process.exit(1);
}
