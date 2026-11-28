import { HtmlValidate, version, type Message } from 'html-validate';

/**
 * Validation du code HTML (RGAA 8.2) avec html-validate, hors ligne : rien
 * ne quitte la machine. Le préréglage `html-validate:standard` ne garde que
 * les règles qui découlent de la norme HTML (modèle de contenu, attributs
 * autorisés, identifiants en double, fermeture des balises…), pas de règle
 * de style.
 *
 * Ce n'est PAS le validateur du W3C (Nu Html Checker), auquel renvoie le
 * RGAA : un résultat tiré d'ici est une proposition à confirmer, et une page
 * sans erreur ici peut en avoir au validateur du W3C.
 */

export interface HtmlProblem {
  rule: string;
  message: string;
  line: number;
  column: number;
  selector?: string;
  /** Extrait de la ligne en cause. */
  excerpt?: string;
}

export interface HtmlValidation {
  valid: boolean;
  errors: number;
  /** Erreurs par règle, de la plus fréquente à la moins fréquente. */
  byRule: { rule: string; count: number }[];
  problems: HtmlProblem[];
}

export interface PageValidation {
  validator: string;
  /** Le code envoyé par le serveur (fetch de l'URL). */
  source: HtmlValidation;
  /** Le code généré, après exécution des scripts (sérialisation du DOM) : celui que vise le RGAA 8.2. */
  generated: HtmlValidation;
  note: string;
}

/**
 * Écarts connus avec la norme HTML : html-validate rend obligatoires des
 * attributs qu'elle n'exige pas (title d'iframe et d'embed, lang), repris des
 * règles d'accessibilité. Le RGAA les traite ailleurs (2.1, 8.3) : on les
 * retire de la validité du code.
 */
const notRequiredByHtml = (m: Message) => m.ruleId === 'element-required-attributes' && /"(title|lang)"/.test(m.message);

let validator: HtmlValidate | undefined;
const get = () => (validator ??= new HtmlValidate({ extends: ['html-validate:standard'] }));

export async function validateHtml(html: string, limit = 80): Promise<HtmlValidation> {
  const report = await get().validateString(html);
  const messages: Message[] = report.results.flatMap((r) => r.messages).filter((m) => m.severity === 2 && !notRequiredByHtml(m));
  const lines = html.split('\n');
  const counts = new Map<string, number>();
  for (const m of messages) counts.set(m.ruleId, (counts.get(m.ruleId) ?? 0) + 1);
  return {
    valid: messages.length === 0,
    errors: messages.length,
    byRule: [...counts].map(([rule, count]) => ({ rule, count })).sort((a, b) => b.count - a.count),
    problems: messages.slice(0, limit).map((m) => {
      const line = lines[m.line - 1] ?? '';
      const start = Math.max(0, m.column - 60);
      return {
        rule: m.ruleId,
        message: m.message,
        line: m.line,
        column: m.column,
        selector: m.selector ?? undefined,
        excerpt: line.slice(start, start + 160).trim() || undefined,
      };
    }),
  };
}

export const VALIDATOR_NAME = `html-validate ${version} (préréglage standard)`;

export const VALIDATION_NOTE =
  "Validation hors ligne par html-validate, pas par le validateur du W3C auquel renvoie le RGAA : à confirmer sur validator.w3.org/nu pour une décision finale. Le code généré est une sérialisation du DOM : le navigateur y a déjà corrigé les erreurs de syntaxe (balises mal fermées), qui n'apparaissent que dans le code source ; les erreurs de structure (identifiants en double, contenu non permis) apparaissent dans les deux.";
