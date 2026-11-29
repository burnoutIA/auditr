# auditr

Outil d'audit multi-référentiels (RGAA, WCAG, RAAM, RGESN) où l'automatisation et l'IA préparent le travail et où l'humain décide.

Une seule **API** sert à la fois une IA dans l'éditeur (Claude, Copilot, via MCP ou skill) et une **interface** soignée pour les auditeurs, souvent des designers.

## Principes

1. **Sources officielles uniquement.** Les référentiels sont importés depuis les éditeurs (DINUM, W3C, SIP Luxembourg, Arcep), versionnés et tracés par empreinte.
2. **Un modèle commun qui respecte chaque norme.** Chaque norme garde sa hiérarchie, ses statuts, sa portée (page, écran, service) et sa méthode de score.
3. **Chaque résultat dit d'où il vient.** Il indique s'il a été posé par un outil, l'IA ou un humain, avec quelle confiance et sur quelles preuves, et s'il a été validé. Un outil ne remplace jamais silencieusement un jugement humain.
4. **L'agent dit ce qu'il ne sait pas faire.** Sur chaque critère, il teste s'il le peut. Sinon, il passe la main à l'humain : pourquoi, quoi vérifier, et quel outil lui manquerait.
5. **Les livrables réglementaires** de chaque norme : grille, rapport, déclaration d'accessibilité ou d'écoconception.

## Structure

```
packages/
  referentiels/   ✅ import des sources officielles → modèle commun + correspondances
  core/           ✅ modèle d'audit (échantillon, résultats, NC, preuves, revue) + calculs par norme
  scan/           ✅ axe-core (vérifications mécaniques) + instruments d'inspection pour l'agent
  api/            ✅ API REST + serveur MCP (HTTP) + flux temps réel, sur le même cœur
  ui/             ✅ interface (Vite + React) : « Planche » + « Grille », vue dense pour les auditeurs aguerris
```

## Démarrer

Prérequis : Node 22 ou plus récent. Pour lire les vidéos et les sons (`inspect_media`), il faut aussi [ffmpeg](https://ffmpeg.org) et [uv](https://docs.astral.sh/uv/). Le modèle de transcription, Parakeet TDT 0.6B v3 (2,4 Go), se télécharge au premier usage.

```bash
npm install
npx playwright install --only-shell chromium   # navigateur du scan
npm test
npm run dev                              # interface http://127.0.0.1:5173, API + MCP sur http://127.0.0.1:4318
                                         # données dans audits/ à la racine (non suivi par git)
npm run build -w @auditr/referentiels   # régénère data/ depuis sources/
npm run fetch -w @auditr/referentiels   # met à jour sources/ depuis les sites officiels
```
