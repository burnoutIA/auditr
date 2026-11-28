/**
 * Correspondance règles axe-core → tests RGAA 4.1.2.
 *
 * Il n'existe pas de table officielle. Celle déduite des correspondances WCAG
 * (référentiels/crosswalk) est trop large pour proposer des résultats : la règle
 * `image-alt` y touche 19 critères RGAA. Cette table est donc un **choix
 * d'auditr**, volontairement prudent :
 *
 * - une règle n'est reliée qu'au test qu'un échec de la règle met en défaut ;
 * - la confiance baisse quand axe ne peut pas trancher seul (ex. une image
 *   sans `alt` peut être porteuse d'information ou décorative) ;
 * - une règle absente de la table ne produit pas de proposition : ses
 *   résultats vont dans « à vérifier ».
 *
 * Chaque identifiant est contrôlé contre le référentiel par les tests.
 */
export interface RuleMapping {
  criterionId: string;
  /** Absent quand le critère se décide sur plusieurs tests (ex. 3.2 selon la taille du texte). */
  testId?: string;
  confidence: number;
  /** Ce que l'humain doit garder en tête en revoyant la proposition. */
  note?: string;
}

const IMG_INFO_OR_DECO = 'Si l’image est décorative, c’est le critère 1.2 qui est en défaut, pas le 1.1.';

export const RGAA_4_1_2: Record<string, RuleMapping[]> = {
  'image-alt': [{ criterionId: '1.1', testId: '1.1.1', confidence: 0.75, note: IMG_INFO_OR_DECO }],
  'role-img-alt': [{ criterionId: '1.1', testId: '1.1.1', confidence: 0.75, note: IMG_INFO_OR_DECO }],
  'area-alt': [{ criterionId: '1.1', testId: '1.1.2', confidence: 0.85 }],
  'input-image-alt': [{ criterionId: '1.1', testId: '1.1.3', confidence: 0.9 }],
  'server-side-image-map': [{ criterionId: '1.1', testId: '1.1.4', confidence: 0.6, note: 'Vérifier qu’aucun mécanisme alternatif n’est proposé.' }],
  'svg-img-alt': [{ criterionId: '1.1', testId: '1.1.5', confidence: 0.75, note: IMG_INFO_OR_DECO }],
  'object-alt': [{ criterionId: '1.1', testId: '1.1.6', confidence: 0.7 }],
  'frame-title': [{ criterionId: '2.1', testId: '2.1.1', confidence: 0.9 }],
  'color-contrast': [{ criterionId: '3.2', confidence: 0.85, note: 'Le test exact (3.2.1 à 3.2.4) dépend de la taille et de la graisse du texte.' }],
  'video-caption': [{ criterionId: '4.3', testId: '4.3.1', confidence: 0.6, note: 'axe ne voit que l’absence de piste ; vérifier les sous-titres incrustés.' }],
  'td-headers-attr': [{ criterionId: '5.7', testId: '5.7.4', confidence: 0.8 }],
  'link-name': [{ criterionId: '6.2', testId: '6.2.1', confidence: 0.85 }],
  'aria-allowed-attr': [{ criterionId: '7.1', testId: '7.1.1', confidence: 0.65 }],
  'aria-required-attr': [{ criterionId: '7.1', testId: '7.1.1', confidence: 0.7 }],
  'aria-required-children': [{ criterionId: '7.1', testId: '7.1.1', confidence: 0.65 }],
  'aria-required-parent': [{ criterionId: '7.1', testId: '7.1.1', confidence: 0.65 }],
  'aria-valid-attr-value': [{ criterionId: '7.1', testId: '7.1.1', confidence: 0.65 }],
  'aria-valid-attr': [{ criterionId: '7.1', testId: '7.1.1', confidence: 0.7 }],
  'aria-roles': [{ criterionId: '7.1', testId: '7.1.1', confidence: 0.65 }],
  'nested-interactive': [{ criterionId: '7.1', testId: '7.1.1', confidence: 0.6 }],
  'scrollable-region-focusable': [{ criterionId: '7.3', testId: '7.3.1', confidence: 0.6 }],
  'html-has-lang': [{ criterionId: '8.3', testId: '8.3.1', confidence: 0.95 }],
  'html-lang-valid': [{ criterionId: '8.4', testId: '8.4.1', confidence: 0.9 }],
  'document-title': [{ criterionId: '8.5', testId: '8.5.1', confidence: 0.95 }],
  'valid-lang': [{ criterionId: '8.8', testId: '8.8.1', confidence: 0.85 }],
  list: [{ criterionId: '9.3', confidence: 0.75 }],
  listitem: [{ criterionId: '9.3', confidence: 0.75 }],
  'definition-list': [{ criterionId: '9.3', testId: '9.3.3', confidence: 0.75 }],
  dlitem: [{ criterionId: '9.3', testId: '9.3.3', confidence: 0.75 }],
  'meta-viewport': [{ criterionId: '10.4', testId: '10.4.1', confidence: 0.7, note: 'Le zoom est bloqué ; vérifier aussi l’agrandissement du texte.' }],
  label: [{ criterionId: '11.1', testId: '11.1.1', confidence: 0.85 }],
  'select-name': [{ criterionId: '11.1', testId: '11.1.1', confidence: 0.85 }],
  'aria-input-field-name': [{ criterionId: '11.1', testId: '11.1.1', confidence: 0.75 }],
  'aria-toggle-field-name': [{ criterionId: '11.1', testId: '11.1.1', confidence: 0.75 }],
  'button-name': [{ criterionId: '11.9', testId: '11.9.1', confidence: 0.8 }],
  'input-button-name': [{ criterionId: '11.9', testId: '11.9.1', confidence: 0.8 }],
  'autocomplete-valid': [{ criterionId: '11.13', testId: '11.13.1', confidence: 0.75 }],
  bypass: [{ criterionId: '12.7', testId: '12.7.1', confidence: 0.6 }],
  'meta-refresh': [{ criterionId: '13.1', confidence: 0.75 }],
  blink: [{ criterionId: '13.8', testId: '13.8.1', confidence: 0.8 }],
  marquee: [{ criterionId: '13.8', testId: '13.8.1', confidence: 0.8 }],
};
