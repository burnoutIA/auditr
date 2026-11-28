import { describe, expect, it } from 'vitest';
import { axeTagToWcag } from '../src/build/crosswalk.ts';
import { parseWcagRef, maxLevel } from '../src/build/common.ts';
import { plainTitle, richList, rewriteLinks, slugify } from '../src/text.ts';

describe('slugify', () => {
  it('reproduit les ancres du site RGAA', () => {
    expect(slugify('Image porteuse d’information')).toBe('image-porteuse-d-information');
    expect(slugify('Alternative textuelle (image)')).toBe('alternative-textuelle-image');
  });
  it('nettoie les titres balisés du RAAM', () => {
    expect(slugify(plainTitle('Horodatage (<em>time stamp</em>{lang=en})'))).toBe('horodatage-time-stamp');
    expect(slugify(plainTitle('Version alternative&nbsp;« audio seulement »&nbsp;'))).toBe(
      'version-alternative-audio-seulement',
    );
  });
});

describe('rewriteLinks', () => {
  it('distingue glossaire, critères, tests et thèmes', () => {
    const r = rewriteLinks('[a](#captcha) [b](glossaire.md#lien) [c](#crit-1-4) [d](#test-5-1-2) [e](#topic-9)');
    expect(r.text).toBe('[a](glossary:captcha) [b](glossary:lien) [c](criterion:1.4) [d](test:5.1.2) [e](theme:9)');
    expect(r.glossaryRefs).toEqual(['captcha', 'lien']);
  });
});

describe('richList', () => {
  it('rattache une liste à la phrase qui l’introduit', () => {
    expect(richList(['Cas :', { ul: ['- un ;', '- deux.'] }, 'Note.'])).toEqual(['Cas :\n- un ;\n- deux.', 'Note.']);
  });
});

describe('références WCAG', () => {
  it('lit numéro et niveau', () => {
    expect(parseWcagRef('1.4.10 Reflow (AA)')).toEqual({ num: '1.4.10', level: 'AA' });
    expect(maxLevel(['A', 'AA', 'A'])).toBe('AA');
  });
  it('traduit les tags axe', () => {
    expect(axeTagToWcag('wcag1410')).toBe('1.4.10');
    expect(axeTagToWcag('wcag2aa')).toBeUndefined();
  });
});
