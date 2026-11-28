import type { Referential } from '@auditr/referentiels';
import type { Audit } from './model.ts';

/**
 * Questionnaire au commanditaire, en Markdown : les questions encore sans
 * réponse, regroupées par thématique du référentiel, avec la preuve attendue.
 * Il s'envoie tel quel ; les réponses se saisissent ensuite dans auditr.
 */
export function questionnaireMarkdown(audit: Audit, ref: Referential): string {
  const open = audit.questions.filter((q) => !q.answer);
  const service = audit.declaration?.service ?? audit.name;
  const lines = [
    `# Questionnaire : ${service}`,
    '',
    `Audit ${ref.shortName} ${ref.version}. Certaines exigences portent sur l’organisation du service (stratégie, contrats, hébergement, données) : la page ne permet pas de les vérifier. Merci de répondre à chaque question et de joindre, quand c’est possible, un document ou un lien qui l’atteste.`,
    '',
  ];
  if (!open.length) {
    lines.push('Aucune question en attente.');
    return lines.join('\n') + '\n';
  }
  const themeOf = (cid: string) => ref.criteria.find((c) => c.id === cid)?.themeId;
  const byTheme = new Map<string, typeof open>();
  for (const q of open) {
    const t = themeOf(q.criterionIds[0]!) ?? '';
    byTheme.set(t, [...(byTheme.get(t) ?? []), q]);
  }
  let n = 0;
  for (const theme of [...ref.themes.filter((t) => byTheme.has(t.id)), ...(byTheme.has('') ? [{ id: '', title: 'Autres' }] : [])]) {
    lines.push(`## ${theme.title}`, '');
    for (const q of byTheme.get(theme.id)!) {
      n++;
      lines.push(`### ${n}. ${q.question}`, '');
      lines.push(`*Critère${q.criterionIds.length > 1 ? 's' : ''} ${q.criterionIds.join(', ')}*`, '');
      if (q.expected) lines.push(`Preuve attendue : ${q.expected}`, '');
      lines.push('Réponse :', '', '> ', '', 'Documents ou liens :', '', '> ', '');
    }
  }
  return lines.join('\n');
}
