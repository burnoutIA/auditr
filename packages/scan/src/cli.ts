#!/usr/bin/env -S npx tsx
/**
 * Scan ponctuel, sans audit : affiche ce qu'auditr proposerait pour une URL.
 *
 *   npm run scan -w @auditr/scan -- https://example.org [--ref rgaa|wcag] [--out capture.png]
 */
import { writeFile } from 'node:fs/promises';
import { getReferential, type ReferentialId } from '@auditr/referentiels';
import { toScanInput } from './propose.ts';
import { Scanner } from './scan.ts';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args.splice(i, 2)[1] : undefined;
};
const refId = (flag('ref') ?? 'rgaa') as ReferentialId;
const out = flag('out');
const json = args.includes('--json') && !!args.splice(args.indexOf('--json'), 1);
const url = args[0];
if (!url) {
  console.error('Usage : auditr-scan <url> [--ref rgaa|wcag] [--out capture.png] [--json]');
  process.exit(2);
}

const scanner = new Scanner();
try {
  const scan = await scanner.scan(url);
  const ref = getReferential(refId);
  const { input, unmapped } = toScanInput(scan, ref, { sampleId: 'cli' });
  if (out) await writeFile(out, scan.screenshot);
  if (json) {
    console.log(JSON.stringify(input, null, 2));
  } else {
    console.log(`${scan.title || scan.finalUrl}  ·  axe-core ${scan.axe.version}  ·  ${scan.metrics.requests} requêtes, ${Math.round(scan.metrics.transferBytes / 1024)} Ko`);
    console.log(`\n${(input.results ?? []).length} proposition(s) ${ref.shortName} :`);
    for (const r of input.results ?? []) {
      console.log(`  ${r.status.padEnd(4)} ${r.criterionId}${r.testId ? ` (test ${r.testId})` : ''}  confiance ${r.confidence}  ·  ${r.comment?.split('\n')[0]}`);
    }
    const toReview = input.capture.toReview ?? [];
    if (toReview.length) console.log(`\n${toReview.length} point(s) à vérifier : ${toReview.map((t) => t.rule).join(', ')}`);
    if (unmapped.length) console.log(`Sans correspondance ${ref.shortName} : ${unmapped.join(', ')}`);
  }
} finally {
  await scanner.close();
}
