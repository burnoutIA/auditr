# @auditr/api

Un seul processus sert l'**API REST**, le **serveur MCP** (`/mcp`, Streamable HTTP) et le **flux temps réel** (`/api/events`, SSE). L'IA et l'interface passent donc par le même `AuditService` et écrivent dans les mêmes fichiers sans se gêner. Quand l'IA propose un résultat, l'interface le reçoit aussitôt.

```bash
npm run dev            # depuis la racine : API sur http://127.0.0.1:4318, interface sur :5173
npm run dev:api        # l'API seule
AUDITR_DATA=~/audits AUDITR_PORT=4318 npm start
```

| Variable | Défaut | Rôle |
|---|---|---|
| `AUDITR_DATA` | `audits/` à la racine du dépôt | dossier des audits : un JSON par audit et un dossier `<id>.assets/` pour ses captures. Ignoré par git. Un chemin relatif part du dossier courant. |
| `AUDITR_PORT` | `4318` | port |
| `AUDITR_HOST` | `127.0.0.1` | interface d'écoute. Il n'y a pas d'authentification : en local, seuls `localhost` et `127.0.0.1` sont acceptés (protection contre le DNS rebinding). |

## Sécurité

Pas d'authentification : l'API n'écoute qu'en local. Pour qu'une page web ouverte dans le navigateur ne puisse pas forger de requête (CSRF), tout ce qui modifie (`/api`, `/mcp`) exige `Content-Type: application/json` et refuse une origine non locale. Les outils et agents, qui n'envoient pas d'origine, passent.

## Brancher une IA

Les fichiers de configuration sont à la racine du dépôt, une fois le serveur lancé :

- **Copilot (VS Code)** : `.vscode/mcp.json`
- **Claude Code** : `.mcp.json`, ou `claude mcp add --transport http auditr http://127.0.0.1:4318/mcp`

### Outils MCP

| Consultation | Audit | Proposition |
|---|---|---|
| `list_referentials` | `list_audits`, `get_audit` | `propose_results` (avec preuves et confiance obligatoires) |
| `get_criterion` (texte officiel, tests, glossaire, WCAG, règles axe candidates, statuts) | `create_audit`, `add_sample_item` | `propose_finding` |
| `search_criteria`, `get_glossary_term` | `next_to_evaluate`, `get_audit_criterion` | `start_scan`, `get_scan` (axe-core, tâche de fond) |
| | `get_capture` (l'image de la page, que l'IA peut regarder) | `defer_to_human` (ce que l'agent ne peut pas tester, et l'outil qui lui manquerait) |
| | | `list_missing_tools`, `get_deliverables` (lecture seule, audit finalisé) |

**Inspection** : `inspect_open`, `inspect_collect`, `inspect_accessibility_tree`, `inspect_keyboard`, `inspect_variant`, `inspect_query`, `inspect_evaluate`, `inspect_act`, `inspect_screenshot`, `inspect_save_capture`, `inspect_goto`, `inspect_close`. Voir [scan](../scan/README.md).

Les consignes du serveur MCP décrivent la démarche : un scan axe, puis une passe sur chaque critère restant. Pour chacun, l'agent se demande « puis-je le tester ? ». Selon la réponse, il propose un résultat, propose en partie et passe la main, ou passe la main en disant ce qui lui manquerait.

Par conception, l'IA **ne valide pas et ne supprime pas**. Tout ce qu'elle enregistre est une proposition (`origin: "ai"`) qui attend une revue humaine dans l'interface.

## REST

```
GET    /api/referentials                         GET  /api/search?q=&referential=
GET    /api/referentials/:ref                    GET  /api/crosswalk?from=rgaa:1.1 | ?to=wcag:1.1.1
GET    /api/referentials/:ref/criteria/:id       GET  /api/referentials/:ref/glossary/:term

GET    /api/audits                     POST   /api/audits
GET    /api/audits/:id                 PATCH  /api/audits/:id          DELETE /api/audits/:id
GET    /api/audits/:id/summary         GET    /api/audits/:id/remaining?sampleId=&limit=
GET    /api/audits/:id/board           (vue de l'interface : statut effectif et propositions par critère × page, état de finalisation)
GET    /api/audits/:id/deliverables    (audit finalisé seulement, 409 sinon : taux, quick wins, rapport et déclaration)
GET    /api/audits/:id/deliverables/rapport.md | declaration.md   (téléchargement Markdown)
GET    /api/audits/:id/deliverables/grille.ods   (grille d'audit officielle de la DINUM, remplie ; RGAA 4.1.2)
POST   /api/audits/:id/counter-audit   { name? }   (contre-audit : même échantillon, évolution dans les livrables)
GET    /api/audits/:id/criteria/:cid
POST   /api/audits/:id/sample          PATCH/DELETE /api/audits/:id/sample/:sid
POST   /api/audits/:id/results         (objet ou tableau)
POST   /api/audits/:id/results/:rid/review
POST   /api/audits/:id/results/:rid/correct     { status, by, comment? }   (corriger une proposition : autre statut, mêmes preuves)
POST   /api/audits/:id/results/review      { ids, decision, by }   (revue par lot, une écriture ; ignore ce qui est déjà revu)
POST   /api/audits/:id/findings        PATCH/DELETE /api/audits/:id/findings/:fid
POST   /api/audits/:id/findings/:fid/review

POST   /api/audits/:id/scans           { sampleIds? } → 202, scan en tâche de fond
GET    /api/audits/:id/scans           GET /api/scans/:jobId    (avancement, bilan par page)
GET    /api/audits/:id/captures/:cid/image   (PNG)
POST   /api/audits/:id/handoffs/:hid/close   { by }   (un humain prend la vérification en charge)
GET    /api/sample-guide           (pages que la méthode RGAA demande d'inclure quand elles existent)
GET    /api/missing-tools              (outils manquants signalés par les agents)

GET    /api/events?auditId=            (SSE : created | updated | deleted)
```

Erreurs : `400` pour une donnée invalide (le message explique, par exemple, les statuts attendus), `404` pour une ressource introuvable, `409` quand la version du référentiel ne correspond pas.
