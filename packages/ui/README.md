# @auditr/ui

L'interface d'auditr (Vite + React). Elle passe par la même API que l'IA : quand l'agent propose un résultat par MCP, il apparaît aussitôt ici, en attente de revue.

```bash
npm run dev          # depuis la racine : interface + API
npm run dev:ui       # l'interface seule (l'API doit tourner sur AUDITR_PORT, 4318 par défaut)
npm test -w @auditr/ui   # parcours de bout en bout (API en mémoire, Vite, Chromium) ; chaque vue passe par axe
```

| Variable | Défaut | Rôle |
|---|---|---|
| `AUDITR_UI_PORT` | `5173` | port de l'interface |
| `AUDITR_PORT` | `4318` | port de l'API, vers laquelle Vite relaie `/api` et `/mcp` |

## Vues

- **Audits** : les audits en vignettes (captures des pages), score selon la méthode de la norme, propositions à revoir. Création d'un audit et de son échantillon.
- **Planche** : à gauche les critères façon calques, groupés par thématique et filtrables (à revoir, non conformes, non testés). Au centre, les pages de l'échantillon puis la capture de la page, avec une pastille par critère ayant une proposition située sur la page et les preuves du critère choisi encadrées. À droite, l'inspecteur.
- **Grille** : la matrice critères × pages, au clavier. Flèches pour se déplacer, chiffres pour poser un statut (dans l'ordre du référentiel), `V` / `X` pour valider ou rejeter les propositions de la case, `Entrée` pour la voir sur la planche.
- **Revue** : les propositions en attente, par confiance décroissante, en trois groupes (sûres : confiance de 80 % ou plus ; probables : 60 à 79 % ; à vérifier : sous 60 %, ou confiance non indiquée). Chaque groupe a son « Tout valider », confirmé sur place. Au centre, la page avec les preuves de la proposition encadrées ; à droite, la proposition, Valider / Rejeter, puis « Suivante → » mis en avant une fois la décision prise. Raccourcis : `V`, `X`, `→`, `←`. La file reste figée pendant la revue : une proposition traitée reste à sa place, cochée.
- **Revue**, en plus : un constat repris d'une autre page sans être refait est marqué ↺ ; « Corriger… » pose un autre statut en gardant les preuves ; « À vérifier par toi » liste ce que l'agent a laissé et qui reste non testé.
- **Planche** : « Documenter la non-conformité » (constat, impact, recommandation, gravité, pages) alimente le rapport de restitution.
- **Création d'un audit RGAA** : les pages attendues par la méthode (accueil, contact, mentions légales, déclaration d'accessibilité, plan du site, aide, authentification, recherche), avec leur adresse ou « n'existe pas » ; puis les pages représentatives et les étapes de processus.
- **Livrables** : l'onglet n'apparaît qu'une fois l'audit finalisé (plus de point non testé, plus de proposition en attente).
  - *Restitution* : taux, état de conformité, quick wins (« corriger une fois, gagner partout » pour une même NC sur toutes les pages, en tête quand le même élément est cité partout ; « une seule page en cause »), puis le rapport complet.
  - *Déclaration d'accessibilité* : modèle DINUM. Ce que l'audit sait est rempli ; le reste se complète dans le formulaire (organisme, auteur de l'audit, environnement de test, contact…), et ce qui manque reste entre crochets dans l'aperçu.
  - *Grille d'audit officielle* : le modèle ODS de la DINUM, rempli (échantillon, statut par page et critère, modifications à apporter).
  - *Contre-audit* : un nouvel audit sur le même échantillon ; ses livrables montrent l'évolution (taux avant / après, NC corrigées, nouvelles, restantes) et la déclaration est datée « mise à jour le ».
  - Le rapport inclut la correspondance WCAG, déduite des références officielles du RGAA.
  - Les deux s'impriment (ou s'enregistrent en PDF depuis l'impression) et se téléchargent en Markdown.
- **Inspecteur** (Planche et Grille, propositions triées par confiance) : statut de la page, propositions à revoir avec leurs preuves et leur confiance, passages de main de l'agent (« Je m'en charge »), non-conformités, tests avec leur méthodologie officielle, historique.
- **Outils manquants** : ce que les agents disent leur manquer, tous audits confondus.

Une proposition d'outil ou d'IA ne compte qu'une fois validée par un humain ; le nom de la personne qui revoit est demandé une fois et enregistré avec chaque décision.
