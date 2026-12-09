'use client';
import Link from 'next/link';
import { KeywordsFound } from '@/components/Highlight';

const COLORS = ['#2f5bd3', '#0f766e', '#7c3aed', '#b45309', '#be123c', '#0369a1', '#4d7c0f', '#9333ea', '#c2410c', '#1d4ed8'];
const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
export const initials = (name?: string | null) => String(name ?? '?').split(/\s+/).filter((t) => /^[A-Za-z]/.test(t)).slice(0, 2).map((t) => t[0].toUpperCase()).join('') || '?';

export function Avatar({ name, size = 48 }: { name?: string | null; size?: number }) {
  return <span className="avatar" style={{ width: size, height: size, fontSize: Math.round(size * 0.36), background: COLORS[hash(name ?? '') % COLORS.length] }}>{initials(name)}</span>;
}

/** Company "logo": a tinted square with the company's initials. */
export function OrgLogo({ name, size = 44 }: { name?: string | null; size?: number }) {
  const c = COLORS[hash((name ?? '').toLowerCase()) % COLORS.length];
  const letters = String(name ?? '?').replace(/\b(pvt|private|ltd|limited|inc|llp|technologies|solutions|services)\b\.?/gi, '').trim().split(/\s+/).slice(0, 2).map((t) => t[0]?.toUpperCase() ?? '').join('') || '?';
  return <span className="logo-sq" style={{ width: size, height: size, background: `${c}18`, color: c, fontSize: Math.round(size * 0.34) }}>{letters}</span>;
}

const yrs = (v?: number | null) => (v == null ? null : `${v} yrs`);

/** LinkedIn-like card for result grids. */
export function ProfileCard({ p, extra, onOpen }: { p: any; extra?: React.ReactNode; onOpen?: () => void }) {
  return (
    <div className="pcard" onClick={onOpen ? (e) => { if (!(e.target as HTMLElement).closest('a,button')) onOpen(); } : undefined} style={onOpen ? { cursor: 'pointer' } : undefined}>
      <div className="pc-banner" />
      <div className="pc-body">
        <Avatar name={p.name} size={64} />
        {onOpen ? <button className="pc-name linkbtn" onClick={onOpen}>{p.name}</button> : <Link href={`/talent/${p.id}`} className="pc-name">{p.name}</Link>}
        <div className="pc-head clamp2">{p.profile_headline ?? [p.current_designation, p.current_organisation].filter(Boolean).join(' at ')}</div>
        <div className="pc-meta">{[p.location, yrs(p.total_exp_years), p.work_mode].filter(Boolean).join(' · ')}</div>
        {p.keyword_hits?.some((h: any) => h.found) ? <div className="pc-kw"><KeywordsFound hits={p.keyword_hits} max={2} /></div>
          : p.top_skills?.length > 0 && <div className="pc-skills">{p.top_skills.slice(0, 5).map((s: string) => <span key={s}>{s}</span>)}</div>}
      </div>
      <div className="pc-foot">
        <span className="muted" style={{ margin: 0 }}>{p.linkedin_url && <><LinkedInLink url={p.linkedin_url} /> </>}{(p.tech_roles ?? [])[0] ?? p.role_family ?? '—'}</span>
        <span>{extra ?? <span className={`pill ${p.availability === 'immediate' || p.status === 'bench' ? 'green' : ''}`} style={{ padding: '1px 8px' }}>{p.status === 'candidate' && p.availability && p.availability !== 'unknown' ? p.availability.replace(/_/g, ' ') : p.status.replace(/_/g, ' ')}</span>}</span>
      </div>
    </div>
  );
}

/** Small LinkedIn badge link. */
export function LinkedInLink({ url }: { url: string }) {
  return <a className="li-in" href={url.startsWith('http') ? url : `https://${url}`} target="_blank" rel="noreferrer" title="LinkedIn profile" onClick={(e) => e.stopPropagation()}>in</a>;
}
