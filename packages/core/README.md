# @auditr/core

Modèle d'audit et règles métier, communs à l'API, au serveur MCP et à l'interface. Tout passe par `AuditService` : mêmes validations et mêmes calculs, que l'appel vienne d'une IA ou d'un humain.

```ts
import { AuditService, FileStore } from '@auditr/core';

const audits = new AuditService(new FileStore('./audits'));
const audit = await audits.createAudit({ name: 'Site mairie', referential: 'rgaa', sample: [{ name: 'Accueil', url: '…' }] });

// Un outil propose…
const p = await audits.recordResult(audit.id, {
  criterionId: '1.1', testId: '1.1.1', sampleId: audit.sample[0].id, status: 'NC',
  author: { origin: 'tool', name: 'axe-core' }, confidence: 0.9,
  evidence: [{ kind: 'selector', value: 'img.logo' }],
});
// …un humain valide.
await audits.reviewResult(audit.id, p.id, { decision: 'validated', by: { origin: 'human', name: 'Alice' } });

(await audits.getSummary(audit.id)).scores; // taux RGAA, conformité WCAG-EM ou score RGESN selon le référentiel
```

## Modèle

- **Audit** : il est figé sur une version d'un référentiel (`rgaa@4.1.2`…). Il peut avoir un niveau visé et un sous-ensemble de critères (pour un audit rapide).
- **Échantillon** : des pages (RGAA, WCAG), des écrans (RAAM) ou un élément « service » unique (RGESN), selon la portée du référentiel.
- **Résultat** : un statut sur un critère, ou sur un test d'un critère, pour un élément de l'échantillon. Chaque résultat garde son **auteur** (`human`, `ai` ou `tool`), sa confiance, ses preuves et sa **revue**. Un résultat n'est jamais écrasé : l'historique est complet.
- **Non-conformité** : constat, impact, recommandation, gravité et effort. Elle est reliée à *n* critères ou tests et à *n* éléments de l'échantillon.

## Règles de calcul (`evaluate.ts`, `scoring.ts`)

1. Un résultat compte s'il est saisi par un humain ou **validé** par un humain. Les propositions d'outils ou d'IA restent visibles (`pending`) mais ne comptent pas. Seul un humain peut valider ou rejeter.
2. Pour un même point, c'est le dernier résultat qui compte qui l'emporte. Pour une proposition, la date retenue est celle de sa validation.
3. Pour un critère sur un élément, le statut posé directement sur le critère l'emporte. Si des tests ont été évalués depuis, on reprend l'agrégation des tests.
4. Agrégation, des tests vers le critère puis des éléments vers l'échantillon : un échec l'emporte, puis un statut partiel, puis un point non testé. Sinon le critère est conforme s'il y a au moins un « conforme », et non applicable sinon.
5. Scores par méthode :
   - **RGAA / RAAM** : taux global = C / (C + NC) sur les critères agrégés ; taux moyen = moyenne des taux par élément. Audit terminé : c'est exactement la méthode officielle.
     - En cours d'audit, les deux taux sont **provisoires** et ne portent que sur les critères évalués sur toutes les pages (`global.criteria.complete`). Sans cette règle, un critère conforme sur les pages faites serait exclu (non testé ailleurs) alors qu'un critère non conforme sur une seule page compterait déjà, ce qui fausse le taux vers le bas.
     - `global.counts` garde l'agrégation officielle de tous les critères, et `bySample[].rate` le taux de chaque page sur ce qu'elle a d'évalué.
   - **WCAG-EM** : conformité au niveau visé (`null` tant que l'évaluation est incomplète), avec la liste des critères en échec et les comptes par niveau.
   - **RGESN** : Σ des poids validés / Σ des poids applicables, global et par thématique. C'est la même formule que le tableur Arcep (dénominateur 100,25).

## Stockage

`FileStore` enregistre un audit par fichier JSON lisible, avec une écriture atomique. C'est diffable, versionnable avec git et lisible par une IA dans l'éditeur. Les écritures sont sérialisées par audit dans le processus. `MemoryStore` sert aux tests.

## Captures et scans

`recordScan` enregistre en une seule écriture le passage d'un outil sur un élément :
- la capture : l'image est rangée dans `<audit>.assets/`, à côté du JSON ;
- les mesures et les points à vérifier ;
- les propositions de l'outil. Leurs preuves peuvent viser une zone de la capture (`captureId` + `box`).

Les propositions encore non revues du même outil sur le même élément passent à l'état `superseded`. Elles restent dans l'historique, ne comptent plus et ne sont plus « en attente ».

Un point déjà évalué (résultat validé ou posé par un humain, sur le test ou sur le critère entier) n'est pas reproposé : `recordScan` ignore la proposition et la compte dans `alreadyDone`. Un point rejeté peut être reproposé.
