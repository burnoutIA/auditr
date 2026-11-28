# @auditr/referentiels

Référentiels d'audit (accessibilité et écoconception) importés depuis leurs **sources officielles** et ramenés à un modèle commun.

| Référentiel | Version | Éditeur | Source | Critères | Tests | Portée |
|---|---|---|---|---|---|---|
| RGAA | 4.1.2 | DINUM | [DISIC/accessibilite.numerique.gouv.fr](https://github.com/DISIC/accessibilite.numerique.gouv.fr/tree/main/RGAA) (JSON) | 106 | 258 | page |
| WCAG | 2.2 | W3C | [wcag.json](https://www.w3.org/WAI/WCAG22/wcag.json) | 86 (+ 4.1.1 obsolète) | — | page |
| RAAM | 1.1 | SIP Luxembourg | [ReferentielAccessibiliteMobile](https://github.com/accessibility-luxembourg/ReferentielAccessibiliteMobile) (JSON) | 108 | 73 | écran |
| RGESN | 2024 | Arcep / Arcom | [tableur officiel de déclaration](https://www.arcep.fr/mes-demarches-et-services/entreprises/fiches-pratiques/referentiel-general-ecoconception-services-numeriques.html) (xlsx) | 78 | — | service |

## Utilisation

```bash
npm run fetch          # télécharge les sources officielles → sources/<id>/ (+ manifest sha256)
npm run fetch -- rgaa  # une seule source
npm run build          # sources/ → data/*.json (validé par le schéma)
npm test               # comptes officiels, intégrité, correspondances
```

`fetch` indique pour chaque fichier s'il est **nouveau**, **inchangé** ou **MIS À JOUR**. Une mise à jour en amont se voit donc dans le diff de `sources/` et de `data/`, et les tests de comptes cassent si la structure change.

```ts
import { getReferential, getCriterion, linksFrom } from '@auditr/referentiels';

getCriterion('rgaa', '1.1');            // critère + 8 tests + méthodologies
linksFrom('rgaa:1.1', 'automatable-by'); // règles axe-core candidates (via WCAG 1.1.1)
```

## Modèle commun (`src/schema.ts`)

- **Référentiel** : métadonnées, licence, sources (URL + sha256 + date), portée par défaut, **vocabulaire de statuts propre** (rattaché à un `kind` commun : `pass`, `fail`, `partial`, `inapplicable`, `untested`), méthode de score.
- **Thème** : hiérarchie libre via `parentId` (WCAG : principe → règle).
- **Critère** : l'**unité d'évaluation**, celle qui reçoit un statut. Il porte : niveau ou priorité pondérée, portée, méthodologie, cas particuliers, notes techniques, références (WCAG, EN 301 549, techniques) et renvois au glossaire.
- **Test** : un **point de contrôle** concret pour statuer sur le critère (énoncé, conditions, méthodologie pas à pas). Les tests sont facultatifs.
- **Glossaire** : les textes sont en Markdown, avec des liens réécrits en `glossary:<id>`, `criterion:<id>`, `test:<id>` et `theme:<id>`.

### Correspondances (`data/crosswalk.json`)

Liens `from → to` typés (`implements`, `automatable-by`) :

- **officiels** : publiés par la source (RGAA → WCAG, RAAM → WCAG / EN 301 549, axe-core → WCAG via ses tags) ;
- **dérivés** : obtenus par transitivité (RGAA → axe via WCAG, avec `via`). Ce sont des **pistes** d'automatisation, pas des équivalences.

## Limites connues

- **RGAA** : la DINUM ne publie pas de niveau par critère. Le niveau est déduit du critère WCAG le plus exigeant qu'il implémente. La source contient aussi un renvoi cassé, `table-descriptions-techniques`.
- **WCAG** : le texte est en anglais. La traduction française autorisée n'est pas encore importée.
- **RGESN** : le tableur ne contient que le libellé, la priorité, l'applicabilité, une synthèse du moyen de test et un modèle de déclaration. L'objectif et la mise en œuvre détaillés n'existent qu'en PDF.
- **RAAM** : la méthodologie est un bloc Markdown par critère, avec des sections iOS et Android qui ne sont pas encore séparées.

## Licences des données

RGAA et RGESN : Licence Ouverte 2.0. RAAM : CC BY 3.0 LU. WCAG : W3C Document License. Chaque fichier `data/*.json` reprend sa licence et ses sources.
