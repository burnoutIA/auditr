import type { ReactNode } from 'react';

/**
 * Rendu du Markdown des référentiels, limité à ce qu'ils emploient :
 * liens (`glossary:<id>`, `criterion:<id>`, URL), `code`, **gras**, listes.
 */

const INLINE = /\[([^\]]+)\]\(([^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*/g;

/** Texte brut, pour les listes et les infobulles. */
export function plain(md: string): string {
  return md.replace(INLINE, (_m, text, _href, code, bold) => text ?? code ?? bold ?? '');
}

export type Glossary = Map<string, { term: string; definition: string }>;

export function Inline({ text, glossary }: { text: string; glossary?: Glossary }) {
  const out: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const [, label, target, code, bold] = m;
    if (label && target) {
      if (target.startsWith('glossary:')) {
        const g = glossary?.get(target.slice(9));
        out.push(
          <span key={i++} className="gl" title={g ? plain(g.definition).slice(0, 400) : 'Terme du glossaire'}>
            {label}
          </span>,
        );
      } else if (target.startsWith('criterion:')) {
        out.push(<b key={i++}>{label}</b>);
      } else {
        out.push(
          <a key={i++} href={target} target="_blank" rel="noreferrer">
            {label}
          </a>,
        );
      }
    } else if (code) out.push(<code key={i++}>{code}</code>);
    else if (bold) out.push(<strong key={i++}>{bold}</strong>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}

/** Paragraphes et listes (numérotées ou à puces). */
export function Block({ text, glossary }: { text: string; glossary?: Glossary }) {
  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (!list) return;
    const items = list.items.map((it, k) => (
      <li key={k}>
        <Inline text={it} glossary={glossary} />
      </li>
    ));
    blocks.push(list.ordered ? <ol key={blocks.length}>{items}</ol> : <ul key={blocks.length}>{items}</ul>);
    list = null;
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const ordered = /^\d+\.\s+/.exec(line);
    const bullet = /^[-*]\s+/.exec(line);
    if (ordered || bullet) {
      const isOrdered = !!ordered;
      if (list && list.ordered !== isOrdered) flush();
      list ??= { ordered: isOrdered, items: [] };
      list.items.push(line.slice((ordered ?? bullet)![0].length));
    } else if (line) {
      flush();
      blocks.push(
        <p key={blocks.length}>
          <Inline text={line} glossary={glossary} />
        </p>,
      );
    } else flush();
  }
  flush();
  return <div className="md">{blocks}</div>;
}

/**
 * Document complet (livrables) : titres #, ##, ###, tableaux, listes à deux
 * niveaux, paragraphes. Le contenu vient du cœur d'auditr, pas de l'extérieur.
 */
export function Doc({ text }: { text: string }) {
  const lines = text.split('\n');
  const out: ReactNode[] = [];
  let i = 0;
  const key = () => out.length;
  while (i < lines.length) {
    const line = lines[i]!;
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      const level = h[1]!.length;
      const content = <Inline text={h[2]!} />;
      out.push(level === 1 ? <h1 key={key()}>{content}</h1> : level === 2 ? <h2 key={key()}>{content}</h2> : <h3 key={key()}>{content}</h3>);
      i++;
      continue;
    }
    if (line.startsWith('|')) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.startsWith('|')) {
        const cells = lines[i]!.slice(1, -1).split('|').map((c) => c.trim());
        if (!cells.every((c) => /^-+$/.test(c))) rows.push(cells);
        i++;
      }
      const [head, ...body] = rows;
      out.push(
        <div key={key()} className="doc-table">
          <table>
            <thead>
              <tr>{head!.map((c, j) => <th key={j} scope="col"><Inline text={c} /></th>)}</tr>
            </thead>
            <tbody>
              {body.map((r, j) => (
                <tr key={j}>{r.map((c, k) => <td key={k}><Inline text={c} /></td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^- /.test(line)) {
      const items: { text: string; sub: string[] }[] = [];
      while (i < lines.length && /^(- |  - )/.test(lines[i]!)) {
        const l = lines[i]!;
        if (l.startsWith('  - ')) items[items.length - 1]?.sub.push(l.slice(4));
        else items.push({ text: l.slice(2), sub: [] });
        i++;
      }
      out.push(
        <ul key={key()}>
          {items.map((it, j) => (
            <li key={j}>
              <Inline text={it.text} />
              {it.sub.length > 0 && (
                <ul>
                  {it.sub.map((s, k) => (
                    <li key={k}><Inline text={s} /></li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>,
      );
      continue;
    }
    if (line.trim()) out.push(<p key={key()}><Inline text={line} /></p>);
    i++;
  }
  return <article className="doc">{out}</article>;
}
