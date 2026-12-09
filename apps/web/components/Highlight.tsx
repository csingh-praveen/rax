'use client';
import { createContext, useContext, useMemo } from 'react';

/** Words to highlight anywhere inside a profile (the search keywords as they appear in this resume). */
export const HighlightContext = createContext<RegExp | null>(null);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function HighlightProvider({ words, children }: { words?: string[]; children: React.ReactNode }) {
  const re = useMemo(() => {
    const w = [...new Set((words ?? []).map((x) => x.trim()).filter((x) => x.length > 0))].sort((a, b) => b.length - a.length);
    return w.length ? new RegExp(`(?<![\\w+#])(${w.map(esc).join('|')})(?![\\w+#])`, 'gi') : null;
  }, [(words ?? []).join('|')]); // eslint-disable-line
  return <HighlightContext.Provider value={re}>{children}</HighlightContext.Provider>;
}

/** Text with the current search keywords marked. */
export function HL({ children }: { children?: string | null }) {
  const re = useContext(HighlightContext);
  const text = children ?? '';
  if (!re || !text) return <>{text}</>;
  const parts = text.split(re);
  return <>{parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))}</>;
}

const SECTION_ORDER: Record<string, number> = { headline: 0, 'current role': 1, projects: 2, 'past roles': 3, skills: 4, summary: 5, certifications: 6, education: 7, other: 8, resume: 9 };

/** A "[[term]]" snippet with every other keyword of the line marked too. */
function MarkedSnippet({ text }: { text: string }) {
  const parts = text.split(/\[\[|\]\]/);
  return <span className="snippet">{parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : <HL key={i}>{p}</HL>))}</span>;
}

/** "Where each keyword was found": the place in the profile and a snippet with the keywords highlighted. Keywords found at the same place share a line. */
export function KeywordsFound({ hits, max = 3 }: { hits?: any[]; max?: number }) {
  if (!hits?.length) return null;
  const found = hits.filter((h) => h.found);
  const missing = hits.filter((h) => !h.found);
  type Line = { terms: string[]; where: string; section: string; snippet?: string };
  const byWhere = new Map<string, Line>();
  const order: Line[] = [];
  const placeOf = (h: any) => (h.places?.length ? h.places : h.snippet ? [{ section: h.sections?.[0] ?? 'resume', where: 'Resume', snippet: h.snippet }] : [{ section: 'skills', where: 'Skills list', snippet: '' }]);
  // first place of each keyword, then their second places
  for (const pass of [0, 1]) for (const h of found) {
    const pl = placeOf(h)[pass];
    if (!pl) continue;
    const ex = byWhere.get(pl.where);
    if (ex) { if (!ex.terms.includes(h.term)) ex.terms.push(h.term); continue; }
    if (pass === 1 && order.some((l) => l.terms.includes(h.term) && l.section === pl.section)) continue;
    const line = { terms: [h.term], where: pl.where, section: pl.section, snippet: pl.snippet };
    byWhere.set(pl.where, line); order.push(line);
  }
  const words = found.flatMap((h) => [...(h.words ?? []), h.term]);
  const covered = new Set<string>();
  const shown = order.filter((l) => { const fresh = l.terms.some((t) => !covered.has(t)); l.terms.forEach((t) => covered.add(t)); return fresh; })
    .concat(order.filter((l) => l.terms.every((t) => covered.has(t))))
    .filter((l, i, a) => a.indexOf(l) === i);
  const firstPass = shown.filter((l, i) => i < shown.length && found.some((h) => placeOf(h)[0]?.where === l.where));
  const list = [...firstPass, ...shown.filter((l) => !firstPass.includes(l)).sort((a, b) => (SECTION_ORDER[a.section] ?? 9) - (SECTION_ORDER[b.section] ?? 9))]
    .slice(0, Math.max(max, firstPass.length));
  return (
    <HighlightProvider words={words}>
      <div className="kw-found">
        {list.map((l, i) => (
          <div key={i} className="kw-line">
            {l.terms.map((t) => <span key={t} className="chip hit">{t}</span>)}
            <span className="kw-where">{l.where}</span>
            {l.snippet && <span className="kw-snip"><MarkedSnippet text={l.snippet} /></span>}
          </div>))}
        {missing.length > 0 && <div className="kw-line"><span className="kw-where muted">Not found:</span>{missing.map((h) => <span key={h.term} className="chip miss">{h.term}</span>)}</div>}
      </div>
    </HighlightProvider>
  );
}
