# @auditr/api

Un seul processus sert l'**API REST**, le **serveur MCP** (`/mcp`, Streamable HTTP) et le **flux temps réel** (`/api/events`, SSE). L'IA et l'interface passent donc par le même `AuditService` et écrivent dans les mêmes fichiers sans se gêner. Quand l'IA propose un résultat, l'interface le reçoit aussitôt.

```bash
npm run dev            # depuis la racine : http://127.0.0.1:4318
AUDITR_DATA=~/audits AUDITR_PORT=4318 npm start
```

| Variable | Défaut | Rôle |
|---|---|---|
| `AUDITR_DATA` | `./audits` | dossier des audits (un JSON par audit) |
| `AUDITR_PORT` | `4318` | port |
| `AUDITR_HOST` | `127.0.0.1` | interface d'écoute. Il n'y a pas d'authentification : en local, seuls `localhost` et `127.0.0.1` sont acceptés (protection contre le DNS rebinding). |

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
| | | `list_missing_tools` |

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
GET    /api/audits/:id/criteria/:cid
POST   /api/audits/:id/sample          PATCH/DELETE /api/audits/:id/sample/:sid
POST   /api/audits/:id/results         (objet ou tableau)
POST   /api/audits/:id/results/:rid/review
POST   /api/audits/:id/findings        PATCH/DELETE /api/audits/:id/findings/:fid
POST   /api/audits/:id/findings/:fid/review

POST   /api/audits/:id/scans           { sampleIds? } → 202, scan en tâche de fond
GET    /api/audits/:id/scans           GET /api/scans/:jobId    (avancement, bilan par page)
GET    /api/audits/:id/captures/:cid/image   (PNG)
POST   /api/audits/:id/handoffs/:hid/close   { by }   (un humain prend la vérification en charge)
GET    /api/missing-tools              (outils manquants signalés par les agents)

GET    /api/events?auditId=            (SSE : created | updated | deleted)
```

Erreurs : `400` pour une donnée invalide (le message explique, par exemple, les statuts attendus), `404` pour une ressource introuvable, `409` quand la version du référentiel ne correspond pas.
