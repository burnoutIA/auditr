# auditr

Outil d'audit multi-référentiels (RGAA 4.1.2, WCAG 2.2, RAAM 1.1, RGESN 2024) où l'automatisation et l'IA préparent le travail et où l'humain décide.

Une seule **API** sert à la fois un agent IA dans l'éditeur (Claude Code, Copilot… par MCP) et une **interface** soignée pour les auditeurs, souvent des designers.

![Planche : les pages de l'échantillon en vignettes, la capture de la page et les critères en liste](docs/captures/planche.webp)

| | |
|---|---|
| ![Revue des propositions, groupées par confiance, avec « Tout valider » pour les plus sûres](docs/captures/revue.webp) | ![Grille : matrice critères × pages, statuts en couleur, propositions en attente en pointillé](docs/captures/grille.webp) |
| **Revue** : les propositions de l'IA et des outils, groupées par confiance | **Grille** : critères × pages, au clavier |
| ![Restitution : taux, état de conformité et « quick wins » à corriger une fois pour toutes les pages](docs/captures/restitution.webp) | ![Déclaration d'accessibilité au modèle de la DINUM, remplie depuis l'audit](docs/captures/declaration.webp) |
| **Restitution** : taux, état de conformité, corrections les plus rentables | **Déclaration d'accessibilité** au modèle officiel |

## Ce qu'auditr fait

1. **Scan.** axe-core fait les vérifications mécaniques sur chaque page de l'échantillon (environ 30 % du RGAA au mieux) et propose des résultats sur les tests qu'il couvre vraiment, d'après une correspondance prudente faite par auditr ([mapping.ts](packages/scan/src/mapping.ts)).
2. **Passe par critère.** L'agent reçoit chaque critère restant avec sa méthode officielle : tests, méthodologie, cas particuliers, notes techniques, définitions du glossaire, et pour le WCAG le document Understanding du W3C. Il examine la page avec ses instruments et propose un statut, une confiance, un commentaire et des preuves (captures encadrées, sélecteurs).
3. **Revue humaine.** Rien ne compte avant validation. L'auditeur voit, pour chaque proposition, ce que l'agent a cherché, trouvé et jugé en défaut, test par test, et valide, corrige ou rejette.
4. **Livrables.** Une fois l'audit finalisé : grille officielle, rapport, déclaration.

## Principes

1. **Sources officielles uniquement.** Les référentiels sont importés depuis les éditeurs (DINUM, W3C, SIP Luxembourg, Arcep), versionnés et tracés par empreinte.
2. **Un modèle commun qui respecte chaque norme.** Chaque norme garde sa hiérarchie, ses statuts, sa portée (page, écran, service) et sa méthode de score.
3. **Chaque résultat dit d'où il vient.** Outil, IA ou humain, avec quelle confiance, sur quelles preuves, et s'il a été validé. Un outil ne remplace jamais silencieusement un jugement humain.
4. **La méthodologie est imposée, pas conseillée.** Pour un critère RGAA ou RAAM, une proposition d'IA dit, test par test, ce qu'elle a cherché selon l'étape « Retrouver » de la méthodologie, combien d'éléments visés elle a trouvés et combien sont en défaut. Le statut doit en découler (aucun élément visé : non applicable ; un élément en défaut : non conforme…), sinon `@auditr/core` refuse la proposition et dit le statut attendu.
5. **L'agent dit ce qu'il ne sait pas faire.** Passer la main à l'humain est un dernier recours : il faut dire ce qui a été essayé, l'obstacle, ce qu'il faut vérifier, et quel outil aurait manqué. Ces outils manquants, agrégés sur tous les audits, forment la feuille de route de l'automatisation. Une information interne (hébergement, contrats, stratégie) devient une question au commanditaire.
6. **Les livrables réglementaires** de chaque norme, aux modèles officiels.

## Fiabilité mesurée

Nous mesurons l'agent en comparant une passe entièrement automatique à un audit RGAA 4.1.2 réalisé par un cabinet sur un site public : 14 pages, 106 critères, soit 1 483 points (un critère sur une page).

| Ce que fait l'agent seul | Résultat |
|---|---|
| Points où il propose un statut | **94 %** ; il rend les autres à l'auditeur, en disant pourquoi et quoi vérifier |
| Statuts justes | **87 %** |
| Statuts justes quand il se dit sûr (confiance ≥ 0,85, un quart des points) | **99,7 %** |
| Non-conformités trouvées | **80 %** |

Ce que ça veut dire en pratique : l'auditeur valide en lot les propositions sûres et passe son temps sur les autres. Rien ne compte avant sa validation.

Les plus solides sont les scripts, les tableaux, le multimédia, les cadres et les formulaires (92 à 100 %). La présentation de l'information (thème 10) est le point faible, à 66 %.

La référence a été corrigée là où l'auditeur s'était trompé, en relisant les tests et la méthodologie officielle du RGAA : un auditeur humain manque aussi des défauts. Mesures faites avec Claude Opus 5.5, effort de raisonnement moyen (`medium`) ; l'effet du modèle et de l'effort reste à mesurer. Pour mesurer à votre tour : `npm run etalon` ([benchmark.ts](packages/core/src/benchmark.ts)).

## Instruments de l'agent

L'agent travaille dans un vrai navigateur (Chromium, par Playwright), sur la page telle que l'utilisateur la voit, scripts exécutés. Les instruments ([packages/scan/src/inspect/](packages/scan/src/inspect/)) sont génériques, pas des règles par critère :

| Instrument | Pour quoi faire |
|---|---|
| Arbre d'accessibilité | les noms, rôles et états calculés par Chromium, d'où l'agent prédit l'annonce des lecteurs d'écran |
| Parcours clavier | ordre de tabulation, focus visible ou hors écran, pièges, traversée des cadres |
| Variantes | sans CSS, 320 px, zoom 200 %, espacement du texte (WCAG 1.4.12), orientation, appareil lent |
| Écouteurs d'événements | clics sur des éléments non focalisables, survols sans focus, raccourcis clavier |
| Bac à sable des formulaires | envoi intercepté avec réponse simulée (succès, erreur, panne) : rien ne part vraiment |
| Comparaison des pages | navigation au même endroit, mêmes liens, même ordre d'une page à l'autre |
| Validation du code | html-validate hors ligne, sur le code source et le code généré |
| Lecture des médias | transcription locale de la bande son, images clés, sous-titres comparés à ce qui est dit |
| Écoconception | journal réseau, cache, compression, tiers, couverture du code, sobriété, défilement |

Le serveur MCP expose 40 outils et envoie lui-même la démarche d'audit à l'agent ([mcp.ts](packages/api/src/mcp.ts)), quel que soit l'éditeur.

**Pages figées.** Une page peut être rejouée depuis une archive HAR, sans réseau : deux passes voient alors exactement la même page. C'est ce qui rend les mesures de fiabilité reproductibles.

## Livrables

- **RGAA** : la grille officielle de la DINUM remplie, le rapport, la déclaration d'accessibilité au modèle DINUM.
- **WCAG** : un rapport qui suit WCAG-EM, et l'export JSON-LD importable dans le WCAG-EM Report Tool du W3C.
- **RAAM** : le rapport et la déclaration d'accessibilité.
- **RGESN** : le tableur officiel de l'Arcep rempli, la déclaration d'écoconception et un rapport.

Ils ne sont produits que pour un audit finalisé : aucun point non testé, aucune proposition en attente.

## Structure

```
packages/
  referentiels/   import des sources officielles → modèle commun + correspondances
  core/           modèle d'audit (échantillon, résultats, NC, preuves, revue), règles imposées, calculs et livrables par norme
  scan/           axe-core + instruments d'inspection pour l'agent
  api/            API REST + serveur MCP (HTTP) + flux temps réel, sur le même cœur
  ui/             interface (Vite + React) : « Planche », « Grille », revue, questions au commanditaire
```

## Démarrer

Prérequis : Node 22 ou plus récent. Pour lire les vidéos et les sons (`inspect_media`), il faut aussi [ffmpeg](https://ffmpeg.org) et [uv](https://docs.astral.sh/uv/). Le modèle de transcription, Parakeet TDT 0.6B v3 (2,4 Go), se télécharge au premier usage.

```bash
npm install
npx playwright install --only-shell chromium   # navigateur du scan
npm test
npm run dev                              # interface http://127.0.0.1:5173, API + MCP sur http://127.0.0.1:4318
                                         # données dans audits/ à la racine (non suivi par git)
npm run etalon -- <référence.json> <candidat> [rapport.md]   # mesure une passe face à un audit de référence
npm run build -w @auditr/referentiels   # régénère data/ depuis sources/
npm run fetch -w @auditr/referentiels   # met à jour sources/ depuis les sites officiels
```

## Brancher un agent

Le serveur MCP tourne avec l'API sur `http://127.0.0.1:4318/mcp`. La configuration est fournie pour Claude Code (`.mcp.json`) et Copilot (`.vscode/mcp.json`). Les consignes destinées aux agents qui travaillent sur le code sont dans [AGENTS.md](AGENTS.md).
