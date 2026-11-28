/**
 * Sources officielles des référentiels.
 *
 * `fetch` télécharge ces fichiers tels quels dans `sources/<id>/` et consigne
 * leur empreinte dans `sources/<id>/manifest.json`. `build` ne lit que ces
 * fichiers locaux : la génération est reproductible et ne dépend pas du réseau.
 */
export interface SourceDef {
  id: string;
  files: { name: string; url: string }[];
}

export const SOURCES: SourceDef[] = [
  {
    id: 'rgaa',
    files: [
      {
        name: 'criteres.json',
        url: 'https://raw.githubusercontent.com/DISIC/accessibilite.numerique.gouv.fr/main/RGAA/criteres.json',
      },
      {
        name: 'methodologies.json',
        url: 'https://raw.githubusercontent.com/DISIC/accessibilite.numerique.gouv.fr/main/RGAA/methodologies.json',
      },
      {
        name: 'glossaire.json',
        url: 'https://raw.githubusercontent.com/DISIC/accessibilite.numerique.gouv.fr/main/RGAA/glossaire.json',
      },
      {
        // Modèle officiel de grille d'audit (kit d'audit DINUM, licence ouverte 2.0) : auditr le remplit pour le livrable « grille ».
        name: 'grille-audit-4.1.2.ods',
        url: 'https://accessibilite.numerique.gouv.fr/doc/rgaa4.1.2.modele-de-grille-d-audit.ods',
      },
    ],
  },
  {
    id: 'wcag',
    files: [{ name: 'wcag.json', url: 'https://www.w3.org/WAI/WCAG22/wcag.json' }],
  },
  {
    id: 'raam',
    files: [
      {
        name: 'package.json',
        url: 'https://raw.githubusercontent.com/accessibility-luxembourg/ReferentielAccessibiliteMobile/main/package.json',
      },
      {
        name: 'criteres.json',
        url: 'https://raw.githubusercontent.com/accessibility-luxembourg/ReferentielAccessibiliteMobile/main/fr/json/criteres.json',
      },
      {
        name: 'methodologies.json',
        url: 'https://raw.githubusercontent.com/accessibility-luxembourg/ReferentielAccessibiliteMobile/main/fr/json/methodologies.json',
      },
      {
        name: 'glossaire.json',
        url: 'https://raw.githubusercontent.com/accessibility-luxembourg/ReferentielAccessibiliteMobile/main/fr/json/glossaire.json',
      },
    ],
  },
  {
    id: 'rgesn',
    files: [
      {
        // Outil officiel de déclaration d'écoconception (Arcep / Arcom).
        // Seule source structurée publiée ; le texte intégral (objectif,
        // mise en œuvre) n'existe qu'en PDF.
        name: 'rgesn_2024_outil_declaration_ecoconception.xlsx',
        url: 'https://www.arcep.fr/fileadmin/user_upload/nos-sujets/environnement/rgesn_2024_outil_declaration_ecoconception.xlsx',
      },
    ],
  },
];
