# auditr — consignes pour l'agent

Outil d'audit multi-référentiels (RGAA 4.1.2, WCAG 2.2, RAAM 1.1, RGESN 2024). L'automatisation et l'IA préparent le travail, l'humain décide. Voir [README.md](README.md) pour la structure et les commandes.

## Principes non négociables

- **Sources officielles uniquement.** Les référentiels sont importés depuis les éditeurs : DINUM, W3C, SIP Luxembourg, Arcep (`npm run fetch` / `npm run build -w @auditr/referentiels`). Ne jamais reprendre les données de l'ancien projet `audit-access`.
- **Ce qui vient d'un outil ou d'une IA est une proposition.** Ça ne compte qu'après validation humaine. Cette règle est imposée dans `@auditr/core`, pas seulement dans les consignes : le MCP ne peut ni valider ni supprimer.
- **Une table de correspondance faite par auditr doit être signalée comme telle.** C'est le cas de [packages/scan/src/mapping.ts](packages/scan/src/mapping.ts) (axe → tests RGAA), qui est prudente et vérifiée par les tests. Les correspondances déduites du crosswalk sont trop larges pour proposer des résultats.

## Comment l'agent automatise

- **Pas de test conçu à l'avance par critère.** axe fait les vérifications mécaniques, environ 30 % du RGAA au mieux.
- **Ensuite, une passe par critère restant**, où l'agent se demande « puis-je le tester avec mes instruments ? » :
  - oui : il propose un résultat (`propose_results`) ;
  - en partie : il propose, puis passe la main pour le reste ;
  - non : il passe la main (`defer_to_human`) en disant pourquoi et ce que l'humain doit vérifier.
- **En passant la main, l'agent se demande aussi quel outil lui manquerait** (`missingTool`). Agrégés sur tous les audits (`list_missing_tools`), ces outils forment la feuille de route de l'automatisation.
- **Faire grandir les instruments génériques plutôt que d'ajouter des règles par critère.** Ces instruments (`packages/scan/src/inspect/`) sont l'arbre d'accessibilité, le parcours clavier, les variantes de la page, les inventaires, et JavaScript dans la page.
- **Les lecteurs d'écran ne sont pas simulés.** `accessibilityTree()` donne l'arbre calculé par Chromium, c'est-à-dire les faits. L'agent prédit à partir de là, et du code, l'annonce de NVDA, JAWS, VoiceOver ou TalkBack.

## Interface (à faire : `packages/ui`, Vite)

- Utilisateurs : souvent des designers, donc la qualité visuelle compte.
- Direction retenue : **« Planche »** comme base, avec la matrice de **« Console »** en vue dense pour les auditeurs aguerris. Maquettes : https://claude.ai/code/artifact/fbb99f0c-70c7-433d-9402-d7af5554fba6
  - Planche : pages de l'échantillon en vignettes, pastilles sur la page, preuve encadrée sur la capture, critères en liste façon calques.
  - Console : matrice critères × pages, raccourcis clavier.
- Données déjà prêtes côté API pour l'interface :
  - captures (`/api/audits/:id/captures/:cid/image`), avec les preuves positionnées (`captureId` + `box`) ;
  - flux temps réel (`/api/events`) ;
  - passages de main ouverts ;
  - outils manquants (`/api/missing-tools`).

## Conventions

- TypeScript ESM, Node 22, exécuté par `tsx`, sans étape de build. Workspaces npm : `packages/*`. Validation avec zod 4, tests avec vitest.
- **Textes pour l'utilisateur, documentation et messages d'erreur en français.**
- **Dans les regex, écrire les plages Unicode en échappements** (`/[\u0300-\u036f]/g`), jamais en caractères littéraux.
- **Le code passé à `page.evaluate` peut casser sous `tsx`**, qui y injecte `__name`. Une cale est installée par `addInitScript`. Le code lourd côté page vit en JS pur dans [page-lib.js](packages/scan/src/inspect/page-lib.js).
- Avant de terminer : `npm run typecheck` et `npm test`. Les tests du scan lancent un vrai Chromium : `npx playwright install --only-shell chromium`.

## Pistes ouvertes

- Faire une vraie passe d'agent sur un site connu, pour voir ce qu'il teste, ce qu'il laisse et ce qu'il dit lui manquer.
- Scanner des pages derrière une connexion, et la vue mobile.
- Ajouter des propositions RGESN à partir des mesures (pour l'instant, mesures seules).
- Le RAAM natif n'est pas couvert : il faudrait lire le code de l'app ou inspecter l'arbre d'accessibilité natif.
- Inspection pour l'instant disponible seulement par le MCP, sans route REST.
- Statut d'un critère « non testé » dès qu'une page de l'échantillon l'est : comportement strict actuel, à rediscuter pour l'affichage en cours d'audit.
