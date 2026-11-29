/**
 * Sources officielles des référentiels.
 *
 * `fetch` télécharge ces fichiers tels quels dans `sources/<id>/` et consigne
 * leur empreinte dans `sources/<id>/manifest.json`. `build` ne lit que ces
 * fichiers locaux : la génération est reproductible et ne dépend pas du réseau.
 */
export interface SourceFile {
  name: string;
  url: string;
  /** Absent chez l'éditeur (404) : ignoré au lieu de faire échouer l'import. */
  optional?: boolean;
}

export interface SourceDef {
  id: string;
  files: SourceFile[];
  /** Fichiers dont la liste se lit dans les premiers (une page par critère). */
  derived?: (read: (name: string) => Promise<Buffer>) => Promise<SourceFile[]>;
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
    // Documents « Understanding » du W3C, un par critère de succès : intention, bénéfices,
    // exemples, techniques et règles de test ACT. Ils disent comment le W3C lit la norme.
    derived: async (read) => {
      const src = JSON.parse((await read('wcag.json')).toString('utf8'));
      return src.principles.flatMap((p: any) =>
        p.guidelines.flatMap((g: any) =>
          g.successcriteria.map((sc: { id: string }) => ({
            name: `understanding/${sc.id}.html`,
            url: `https://www.w3.org/WAI/WCAG22/Understanding/${sc.id}.html`,
            optional: true,
          })),
        ),
      );
    },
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
