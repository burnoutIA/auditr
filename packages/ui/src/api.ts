import type {
  AddSampleInput,
  AddScreenInput,
  Audit,
  AuditSummary,
  BoardCriterion,
  BoardView,
  Capture,
  CreateAuditInput,
  CriterionView,
  DeclarationInfo,
  PageType,
  Deliverables,
  Evidence,
  Finding,
  Handoff,
  Result,
  SampleItem,
  Question,
  RgesnDeliverables,
  WcagDeliverables,
  Screen,
  Sobriety,
} from '@auditr/core';

export type { RgesnDeliverables, WcagDeliverables, Question, Screen, Sobriety, PageType, DeclarationInfo, Deliverables, CriterionView, Audit, AuditSummary, BoardCriterion, BoardView, Capture, Evidence, Finding, Handoff, Result, SampleItem };
export type StatusKind = 'pass' | 'fail' | 'partial' | 'inapplicable' | 'untested';
export type Status = BoardView['referential']['statuses'][number];

export interface ReferentialInfo {
  id: string;
  version: string;
  name: string;
  shortName: string;
  defaultScope: 'page' | 'screen' | 'service';
  domain: string;
}

export interface CriterionDetail {
  theme?: { id: string; title: string };
  criterion: {
    id: string;
    number: string;
    title: string;
    description?: string;
    level?: string;
    tests: { id: string; number: string; statement: string; conditions: string[]; methodology?: string }[];
    methodology?: string;
    particularCases: string[];
    technicalNotes: string[];
    url?: string;
  };
  wcag: { id: string; title: string; level?: string }[];
  automation: { tool: string; rule: string; origin: string }[];
  glossary: { id: string; term: string; definition: string }[];
}

export interface ScanJob {
  id: string;
  state: 'running' | 'done' | 'failed';
  total: number;
  done: number;
  error?: string;
  items: { sampleId: string; screenId?: string; name: string; ok: boolean; error?: string; proposed?: number }[];
}

export interface MissingTool {
  name: string;
  descriptions: string[];
  criteria: string[];
  count: number;
}

export class ApiError extends Error {}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(data?.message ?? `Erreur ${res.status}`);
  return data as T;
}

export type Human = { origin: 'human'; name: string };

export const api = {
  referentials: () => call<ReferentialInfo[]>('GET', '/api/referentials'),
  audits: () => call<AuditSummary[]>('GET', '/api/audits'),
  createAudit: (input: CreateAuditInput) => call<Audit>('POST', '/api/audits', input),
  deleteAudit: (id: string) => call<void>('DELETE', `/api/audits/${id}`),
  sampleGuide: () => call<{ expected: { type: PageType; label: string }[]; types: PageType[] }>('GET', '/api/sample-guide'),
  setAbsentPageTypes: (id: string, absentPageTypes: PageType[]) => call<Audit>('PATCH', `/api/audits/${id}`, { absentPageTypes }),
  correct: (id: string, resultId: string, status: string, by: Human, comment?: string) =>
    call<Result>('POST', `/api/audits/${id}/results/${resultId}/correct`, { status, by, comment }),
  addFinding: (
    id: string,
    f: { title: string; description: string; impact: string; recommendation: string; severity?: 'blocking' | 'major' | 'minor'; criterionIds: string[]; sampleIds: string[]; author: Human },
  ) => call<Finding>('POST', `/api/audits/${id}/findings`, f),
  counterAudit: (id: string) => call<Audit>('POST', `/api/audits/${id}/counter-audit`, {}),
  deliverables: (id: string) => call<Deliverables | RgesnDeliverables | WcagDeliverables>('GET', `/api/audits/${id}/deliverables`),
  wcagEmUrl: (id: string) => `/api/audits/${id}/deliverables/evaluation-wcag-em.json`,
  deliverableUrl: (id: string, doc: 'rapport' | 'declaration') => `/api/audits/${id}/deliverables/${doc}.md`,
  saveDeclaration: (id: string, declaration: DeclarationInfo) => call<Audit>('PATCH', `/api/audits/${id}`, { declaration }),
  board: (id: string) => call<BoardView>('GET', `/api/audits/${id}/board`),
  auditCriterion: (id: string, criterionId: string) => call<CriterionView>('GET', `/api/audits/${id}/criteria/${encodeURIComponent(criterionId)}`),
  criterion: (ref: string, id: string) => call<CriterionDetail>('GET', `/api/referentials/${ref}/criteria/${encodeURIComponent(id)}`),
  addSample: (id: string, input: AddSampleInput) => call<SampleItem>('POST', `/api/audits/${id}/sample`, input),
  updateSample: (id: string, sampleId: string, patch: Partial<AddSampleInput>) => call<SampleItem>('PATCH', `/api/audits/${id}/sample/${sampleId}`, patch),
  removeSample: (id: string, sampleId: string) => call<void>('DELETE', `/api/audits/${id}/sample/${sampleId}`),
  askQuestion: (id: string, q: { criterionIds: string[]; question: string; expected?: string; author: Human }) => call<Question>('POST', `/api/audits/${id}/questions`, q),
  answerQuestion: (id: string, questionId: string, a: { text: string; sources?: string[]; respondent?: string; by: Human }) =>
    call<Question>('POST', `/api/audits/${id}/questions/${questionId}/answer`, a),
  removeQuestion: (id: string, questionId: string) => call<void>('DELETE', `/api/audits/${id}/questions/${questionId}`),
  questionnaireUrl: (id: string) => `/api/audits/${id}/questionnaire.md`,
  addScreen: (id: string, input: AddScreenInput) => call<Screen>('POST', `/api/audits/${id}/screens`, input),
  removeScreen: (id: string, screenId: string) => call<void>('DELETE', `/api/audits/${id}/screens/${screenId}`),
  record: (id: string, input: { criterionId: string; testId?: string; sampleId: string; status: string; author: Human; comment?: string }) =>
    call<Result>('POST', `/api/audits/${id}/results`, input),
  review: (id: string, resultId: string, decision: 'validated' | 'rejected', by: Human, comment?: string) =>
    call<Result>('POST', `/api/audits/${id}/results/${resultId}/review`, { decision, by, comment }),
  reviewMany: (id: string, ids: string[], decision: 'validated' | 'rejected', by: Human) =>
    call<{ reviewed: Result[]; skipped: string[] }>('POST', `/api/audits/${id}/results/review`, { ids, decision, by }),
  reviewFinding: (id: string, findingId: string, decision: 'validated' | 'rejected', by: Human) =>
    call<Finding>('POST', `/api/audits/${id}/findings/${findingId}/review`, { decision, by }),
  closeHandoff: (id: string, handoffId: string, by: Human) => call<Handoff>('POST', `/api/audits/${id}/handoffs/${handoffId}/close`, { by }),
  startScan: (id: string, target: { sampleIds?: string[]; screenIds?: string[] } = {}) => call<ScanJob>('POST', `/api/audits/${id}/scans`, target),
  scans: (id: string) => call<ScanJob[]>('GET', `/api/audits/${id}/scans`),
  missingTools: () => call<MissingTool[]>('GET', '/api/missing-tools'),
  captureUrl: (id: string, captureId: string) => `/api/audits/${id}/captures/${captureId}/image`,
};

/** S'abonne aux changements (SSE). Renvoie la fonction de désabonnement. */
export function subscribe(onChange: (e: { type: string; auditId: string }) => void, auditId?: string): () => void {
  const es = new EventSource(`/api/events${auditId ? `?auditId=${encodeURIComponent(auditId)}` : ''}`);
  const handler = (ev: MessageEvent) => {
    try {
      onChange(JSON.parse(ev.data));
    } catch {
      // ping ou message illisible : rien à faire
    }
  };
  for (const t of ['created', 'updated', 'deleted']) es.addEventListener(t, handler);
  return () => es.close();
}
