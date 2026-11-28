# @auditr/scan

Deux étages :
1. **Le scan** (axe-core) fait les vérifications mécaniques. Elles ne couvrent qu'une petite part du RGAA.
2. **L'inspection** donne à l'agent des instruments sur la page réellement rendue, pour aller plus loin. Le jugement reste celui de l'agent, puis de l'humain.


Ce module passe les pages de l'échantillon dans un vrai navigateur (Playwright, Chromium headless) et lance **axe-core** sur chacune. Pour chaque page, il enregistre :

- **une capture** de la page entière (jusqu'à 8 000 px de haut), avec la position de chaque élément fautif. C'est ce que l'interface encadre ;
- **des mesures** : requêtes et poids par type de ressource, nœuds DOM, temps de chargement. Elles serviront au RGESN ;
- **des propositions** de non-conformité, qui attendent une revue humaine ;
- **des points à vérifier** : ce qu'axe n'a pas su trancher, et les règles sans correspondance dans le référentiel.

```bash
npx playwright install --only-shell chromium      # une fois
npm run scan -w @auditr/scan -- https://exemple.fr [--ref rgaa|wcag] [--out capture.png] [--json]
```

En pratique, on lance un scan depuis l'API (`POST /api/audits/:id/scans`) ou depuis l'IA (`start_scan`).

## Ce qu'un scan propose, et ce qu'il ne propose pas

- **Seuls les échecs deviennent des propositions.** Qu'axe ne trouve rien ne prouve pas la conformité : un scan ne propose jamais « C ».
- **RGAA 4.1.2** : il n'existe pas de correspondance officielle avec axe. Celle qu'on déduit des correspondances WCAG est trop large : `image-alt` y touche 19 critères. [src/mapping.ts](src/mapping.ts) est donc une table d'auditr, prudente et vérifiée par les tests :
  - chaque règle ne vise que le test qu'elle met en défaut ;
  - la confiance est abaissée quand axe ne peut pas trancher seul. Par exemple, une image sans `alt` peut relever du 1.1 comme du 1.2 ;
  - chaque proposition porte une note qui guide la revue.
- **WCAG 2.2** : les correspondances viennent des tags officiels d'axe.
- **RGESN** : la capture et les mesures sont enregistrées, sans proposition pour l'instant.
- **RAAM** : il porte sur des applications natives, le scan web ne s'applique pas.

## Rescanner

Un nouveau scan d'une page remplace les propositions d'axe sur cette page qui n'ont pas encore été revues. Elles passent à l'état `superseded`, gardé dans l'historique. Un problème corrigé entre-temps disparaît donc de la revue. Ce qu'un humain a validé ou rejeté n'est jamais modifié, et un point déjà validé n'est pas reproposé (compté dans `alreadyDone` du bilan).

## Limites

- Les pages sont scannées sans connexion ni cookies. Les pages qui demandent d'être connecté viendront avec un mode « session ».
- Une seule taille de fenêtre (1280 × 800). La vue mobile (zoom, reflow) reste à ajouter.
- Les éléments dans une iframe ou un shadow DOM sont signalés, mais leur position n'apparaît pas sur la capture.

## Inspection (pour l'agent)

`PageSession` garde une page ouverte dans Chromium. JavaScript y est exécuté (Angular, React…) : on voit donc le DOM rendu, pas le source HTML.

| Instrument | Ce qu'il montre |
|---|---|
| `collect(what)` | Inventaires : `page`, `images`, `headings`, `structure`, `links`, `forms`, `tables`, `frames`, `media`. Chaque élément porte sa position et son nœud d'accessibilité (`ax` : rôle, nom calculé, états, ignoré ou non). |
| `accessibilityTree()` | L’arbre d’accessibilité calculé par Chromium (rôle, nom accessible, états, position), dans l’ordre de lecture : ce que reçoivent les lecteurs d’écran. Ce n’est pas une simulation : c’est l’agent qui prédit, à partir de l’arbre et du code, l’annonce de NVDA, JAWS, VoiceOver ou TalkBack. |
| `keyboard()` | Parcours à la touche Tab : ordre, nom, focus visible (la zone change-t-elle à l'écran ?), retours en arrière, pièges, éléments qui rejettent le focus. |
| `variant(v)` | `reflow-320`, `zoom-200`, `text-spacing`, `no-css` : ce qui casse, avec une capture. La page est remise en état ensuite. |
| `query`, `evaluate`, `act`, `screenshot`, `crops` | Accès libre : code rendu et styles calculés, JavaScript dans la page, actions (clic, survol, saisie, touches) pour atteindre un état. |

Il n'y a **pas de test prévu à l'avance par critère**. L'agent fait une passe sur chaque critère restant et se demande s'il peut le tester avec ces instruments. S'il ne le peut pas, ou seulement en partie, il passe la main à l'humain (`defer_to_human`) :
- il dit pourquoi ;
- il dit ce que l'humain doit vérifier concrètement ;
- il décrit l'outil qui lui permettrait de le tester, s'il en voit un.

Agrégés sur tous les audits, ces outils manquants (`list_missing_tools`) forment la feuille de route de l'automatisation.
