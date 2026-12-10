import type { FastifyInstance } from 'fastify';
import { q, one } from '../db/index.js';
import { roles } from '../lib/auth.js';
import { llmEnabled, aiOnImport, clearAiCache } from '../lib/llm.js';
import { relearnSoon } from './learning.js';
import { deletePersons, deletePreview } from '../lib/personDelete.js';
import { roleTree, allRoles, reclassifyAll, placeUnplaced, aiClassify, rawCustomRoles, saveCustomRoles, ROLES } from '../lib/roles.js';
import { scanDuplicates, aiReviewPairs, ruleReviewPairs, clusters, mergePlan, mergeCluster, mergeAllSafe, dismissPairs } from '../lib/dedupe.js';
import { refreshProfile, aiProfile, groupExperience, buildResumeProfile, buildAllResumeProfiles, experienceWithDetails } from '../lib/profile.js';
import { searchPersons } from '../lib/search.js';
import { defineTask, startTask, runTaskNow, taskStatus } from '../lib/tasks.js';
import { refreshTags } from '../lib/ingest.js';
import { linkRoleFolders, backfillFolderInfo, submittedRoles } from '../lib/folders.js';
import { linkedinPass, linkedinSummary, linkedinList, decideLinkedIn, findLinkedIn, linkedinEnabled, scanFilesForLinkedIn } from '../lib/linkedin.js';
import { checkQuality, aiQuality, archive, restore, markReal, archiveAllJunk, qualityList } from '../lib/quality.js';

const canRecruit = roles('recruiter', 'account_manager', 'hr_ops');

// ---------------------------------------------------------------- background tasks
defineTask('dedupe_scan', async (args) => {
  // 1. a file copied into several role folders was staged before its twin was read: give it the twin's person
  await q(`UPDATE documents d SET person_id = o.person_id FROM documents o WHERE d.status = 'duplicate' AND d.person_id IS NULL
    AND o.sha256 = d.sha256 AND o.person_id IS NOT NULL AND o.id <> d.id`);
  // 2. repurposed resumes join the original in their role folder
  const folders = await linkRoleFolders(args?.importJobId ? { importJobId: args.importJobId } : {});
  let ids: number[] | undefined;
  if (args?.importJobId) ids = (await q('SELECT DISTINCT person_id FROM documents WHERE import_job_id = $1 AND person_id IS NOT NULL', [args.importJobId])).map((r) => r.person_id);
  const r: any = await scanDuplicates(ids?.length ? ids : undefined, { reconsiderDismissed: !!args?.reconsiderDismissed, redoAi: !!args?.redoAi });
  r.role_folders = folders;
  // built-in review of every look-alike pair (free); AI only when asked from the Duplicates page, or after an import when switched on in Settings
  Object.assign(r, { rules_review: await ruleReviewPairs() });
  const useAi = args?.ai === true || (args?.importJobId && args?.ai !== false && (await aiOnImport()));
  if (llmEnabled() && useAi) Object.assign(r, await aiReviewPairs(Number(args?.aiLimit ?? 60)).catch((e) => ({ ai_error: e.message })));
  return r;
});
defineTask('dedupe_ai', async (args) => aiReviewPairs(Number(args?.limit ?? 200)));
defineTask('dedupe_merge_safe', async (args) => mergeAllSafe(args?.userId));
defineTask('roles_reclassify', async (args) => reclassifyAll(!!args?.force));
defineTask('roles_place_rules', async () => placeUnplaced());
defineTask('roles_ai', async (args) => {
  const ids = (await q(`SELECT id FROM persons WHERE status <> 'do_not_engage' ${args?.all ? '' : "AND tech_roles = '{}'"} ORDER BY id LIMIT $1`, [Number(args?.limit ?? 2000)])).map((r) => r.id);
  return aiClassify(ids);
});
defineTask('profiles_refresh', async () => {
  const ids = (await q(`SELECT id FROM persons WHERE coalesce(profile_source, 'auto') = 'auto' ORDER BY id`)).map((r) => r.id);
  for (const id of ids) await refreshProfile(id);
  return { refreshed: ids.length };
});
defineTask('resume_profiles', async (_args, progress) => buildAllResumeProfiles(progress));
defineTask('profiles_ai', async (args) => {
  const ids = (await q(`SELECT id FROM persons WHERE coalesce(profile_source, 'auto') = 'auto' ${args?.role ? 'AND $2 = ANY(tech_roles)' : ''} ORDER BY resume_date DESC NULLS LAST LIMIT $1`,
    args?.role ? [Number(args?.limit ?? 200), args.role] : [Number(args?.limit ?? 200)])).map((r) => r.id);
  let done = 0, failed = 0;
  for (const id of ids) { try { await aiProfile(id); done++; } catch { failed++; } }
  return { written: done, failed };
});
defineTask('quality_scan', async (args) => {
  let ids: number[] | undefined;
  if (args?.importJobId) ids = (await q('SELECT DISTINCT person_id FROM documents WHERE import_job_id = $1 AND person_id IS NOT NULL', [args.importJobId])).map((r) => r.person_id);
  const r: any = await checkQuality(ids, !!args?.force);
  if (args?.ai && llmEnabled()) Object.assign(r, { ai: await aiQuality({ ids, limit: 2000 }).catch((e) => ({ error: e.message })) });
  return r;
});
// web search lookups only run when someone asks for them (selected people, one import, or everyone still missing)
defineTask('linkedin_find', async (args, progress) => {
  let ids: number[] | undefined = Array.isArray(args?.ids) && args.ids.length ? args.ids.map(Number) : undefined;
  if (!ids && args?.importJobId) ids = (await q('SELECT DISTINCT person_id FROM documents WHERE import_job_id = $1 AND person_id IS NOT NULL', [args.importJobId])).map((r) => r.person_id);
  if ((args?.ids || args?.importJobId) && !ids?.length) return { total: 0 };
  return linkedinPass({ ids, retryNotFound: !!args?.retryNotFound || !!args?.ids, limit: args?.limit ? Number(args.limit) : undefined, onProgress: progress });
});
defineTask('linkedin_scan_files', async (args, progress) => scanFilesForLinkedIn(args?.ids, progress));
// candidate names: replace headings / file names / sentences with the real name, then re-check junk and duplicates
defineTask('names_fix', async (_args, progress) => {
  const { fixNames } = await import('../lib/names.js');
  const r = await fixNames(progress);
  await checkQuality(undefined, false);
  await startTask('dedupe_scan', { ai: false });
  return r;
});
// once, for archives imported before role folders were understood
defineTask('folders_relink', async () => {
  const b = await backfillFolderInfo();
  await q(`UPDATE documents d SET person_id = o.person_id FROM documents o WHERE d.status = 'duplicate' AND d.person_id IS NULL AND o.sha256 = d.sha256 AND o.person_id IS NOT NULL AND o.id <> d.id`);
  const l = await linkRoleFolders();
  for (const { id } of await q(`SELECT DISTINCT person_id AS id FROM documents WHERE role_folder IS NOT NULL AND person_id IS NOT NULL`)) await refreshTags(id);
  return { ...b, ...l };
});
defineTask('quality_ai', async (args) => aiQuality({ all: !!args?.all, limit: Number(args?.limit ?? 2000) }));
defineTask('quality_archive_junk', async (args) => archiveAllJunk(args?.userId));
const TASKS = ['learn_rules', 'learn_and_apply', 'roles_place_rules', 'resume_profiles', 'names_fix', 'folders_relink', 'linkedin_find', 'linkedin_scan_files', 'quality_scan', 'quality_ai', 'quality_archive_junk', 'dedupe_scan', 'dedupe_ai', 'dedupe_merge_safe', 'roles_reclassify', 'roles_ai', 'profiles_refresh', 'profiles_ai'];

export default async function talentRoutes(app: FastifyInstance) {
  app.get('/tasks/:name', async (req) => taskStatus((req.params as any).name));
  app.post('/tasks/:name', { preHandler: canRecruit }, async (req, reply) => {
    const name = (req.params as any).name;
    if (!TASKS.includes(name)) return reply.code(404).send({ error: 'Unknown task' });
    if ((/_ai$/.test(name) || name === 'linkedin_find') && !llmEnabled()) return reply.code(400).send({ error: 'AI is not configured. Add ANTHROPIC_API_KEY to the .env file and restart.' });
    const args = { ...(req.body as any ?? {}), userId: req.user?.id };
    return (req.query as any).wait === '1' ? { status: 'done', result: await runTaskNow(name, args) } : startTask(name, args);
  });

  // ---------------- Technical-role navigator
  app.get('/roles/tree', async () => ({ ...(await roleTree()), ai_enabled: llmEnabled() }));
  app.get('/roles/definitions', async () => ({
    builtIn: ROLES.map((r) => ({ name: r.name, category: r.category, title: r.title?.source ?? null, skills: r.skills, without: r.without ?? [] })),
    custom: await rawCustomRoles(),
  }));
  app.put('/roles/custom', { preHandler: roles('account_manager', 'recruiter') }, async (req, reply) => {
    try { const saved = await saveCustomRoles((req.body as any)?.roles ?? []); await startTask('roles_reclassify', {}); return saved; }
    catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  app.post('/roles/people', async (req) => {
    const b = (req.body ?? {}) as any;
    const res: any = await searchPersons({ ...b, techRoles: b.role === '__unplaced' ? undefined : b.role ? [b.role] : undefined, unplaced: b.role === '__unplaced', limit: Math.min(Number(b.limit ?? 24), 60), facets: true });
    return res;
  });
  app.put('/persons/:id/roles', { preHandler: canRecruit }, async (req, reply) => {
    const id = Number((req.params as any).id);
    const names = new Set((await allRoles()).map((r) => r.name));
    const list = ((req.body as any)?.roles ?? []).filter((r: string) => names.has(r)).slice(0, 5);
    if ((req.body as any)?.auto) { await q(`UPDATE persons SET roles_source = 'rules' WHERE id = $1`, [id]); await refreshTags(id); return one('SELECT tech_roles, roles_source FROM persons WHERE id = $1', [id]); }
    if (!list.length && (req.body as any)?.roles?.length) return reply.code(400).send({ error: 'Unknown role' });
    relearnSoon();
    return one(`UPDATE persons SET tech_roles = $2, roles_source = 'manual' WHERE id = $1 RETURNING tech_roles, roles_source`, [id, list]);
  });

  // ---------------- LinkedIn-style profile
  app.get('/persons/:id/profile', async (req, reply) => {
    const id = Number((req.params as any).id);
    const p = await one('SELECT id, profile_headline, profile_about, profile_source, tech_roles, role_scores, roles_source, alt_emails, alt_phones, merged_from, profile_basis FROM persons WHERE id = $1', [id]);
    if (!p) return reply.code(404).send({ error: 'Not found' });
    const jobs = await q('SELECT * FROM employment_entries WHERE person_id = $1 ORDER BY end_date DESC NULLS FIRST, start_date DESC NULLS LAST', [id]);
    const resume = await buildResumeProfile(id);
    const similar = p.tech_roles?.length ? await q(`SELECT id, full_name, profile_headline, current_designation, current_org, city, total_exp_months FROM persons
      WHERE id <> $1 AND tech_roles && $2 AND status <> 'do_not_engage' ORDER BY (tech_roles[1] = $3) DESC, coalesce(resume_date, updated_at) DESC LIMIT 5`, [id, p.tech_roles, p.tech_roles[0]]) : [];
    const dupes = await q(`SELECT CASE WHEN a = $1 THEN b ELSE a END AS other, score, ai_verdict FROM dedupe_pairs WHERE status = 'open' AND (a = $1 OR b = $1) AND score >= 60 ORDER BY score DESC LIMIT 5`, [id]);
    return { ...p, experience: groupExperience(experienceWithDetails(jobs, resume)), resume, similar, possible_duplicates: dupes, submitted_roles: await submittedRoles(id), ai_enabled: llmEnabled() };
  });
  app.patch('/persons/:id/profile', { preHandler: canRecruit }, async (req) => {
    const id = Number((req.params as any).id); const b = req.body as any;
    if (b.reset) { await refreshProfile(id, true); return one('SELECT profile_headline, profile_about, profile_source FROM persons WHERE id = $1', [id]); }
    return one(`UPDATE persons SET profile_headline = $2, profile_about = $3, profile_source = 'edited' WHERE id = $1 RETURNING profile_headline, profile_about, profile_source`,
      [id, String(b.headline ?? '').slice(0, 220), String(b.about ?? '').slice(0, 2600)]);
  });
  // rewrite headline and About with the built-in writer (free), replacing an AI or edited version
  // ---------------- AI use: off during imports unless switched on (built-in rules do the same work for free)
  app.get('/settings/ai', async () => {
    const v = (await q(`SELECT value FROM settings WHERE key = 'ai'`))[0]?.value ?? {};
    return { key_configured: llmEnabled(), on_import: v.on_import === true };
  });
  app.put('/settings/ai', { preHandler: roles('admin') }, async (req) => {
    const b = (req.body ?? {}) as any;
    const value = { on_import: b.on_import === true };
    await q(`INSERT INTO settings (key, value) VALUES ('ai', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify(value)]);
    clearAiCache();
    return { key_configured: llmEnabled(), ...value };
  });
  app.post('/persons/:id/profile/rewrite', { preHandler: canRecruit }, async (req) => {
    const id = Number((req.params as any).id);
    await refreshProfile(id, true);
    return one('SELECT profile_headline AS headline, profile_about AS about FROM persons WHERE id = $1', [id]);
  });
  app.post('/persons/:id/profile/ai', { preHandler: canRecruit }, async (req, reply) => {
    try { return await aiProfile(Number((req.params as any).id)); } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });

  // ---------------- LinkedIn profile URLs
  app.get('/linkedin', async (req) => {
    const { filter, offset, import: imp, q: search, sort } = req.query as any;
    const importJobId = imp ? Number(imp) : undefined;
    const imports = await q(`SELECT id, folder_ref, created_at, status FROM import_jobs ORDER BY id DESC LIMIT 30`);
    return { summary: await linkedinSummary(importJobId), items: await linkedinList(filter ?? 'missing', Number(offset ?? 0), importJobId, search, sort), imports,
      task: await taskStatus('linkedin_find'), scan: await taskStatus('linkedin_scan_files') };
  });
  app.post('/persons/:id/linkedin/find', { preHandler: canRecruit }, async (req, reply) => {
    if (!linkedinEnabled()) return reply.code(400).send({ error: 'AI is not configured (ANTHROPIC_API_KEY)' });
    try { return await findLinkedIn(Number((req.params as any).id), true); } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  app.post('/persons/:id/linkedin', { preHandler: canRecruit }, async (req, reply) => {
    try { return await decideLinkedIn(Number((req.params as any).id), req.body as any); } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });

  // ---------------- Real candidates vs junk
  app.get('/quality', async (req) => { const { filter, offset } = req.query as any; return { ...(await qualityList(filter ?? 'junk', 200, Number(offset ?? 0))), scan: await taskStatus('quality_scan'), ai: await taskStatus('quality_ai') }; });
  app.post('/quality/archive', { preHandler: canRecruit }, async (req) => { relearnSoon(); return archive(((req.body as any).ids ?? []).map(Number), String((req.body as any).reason ?? 'junk'), req.user?.id); });
  app.post('/quality/restore', { preHandler: canRecruit }, async (req) => { relearnSoon(); return restore(((req.body as any).ids ?? []).map(Number)); });
  app.post('/quality/keep', { preHandler: canRecruit }, async (req) => { relearnSoon(); return markReal(((req.body as any).ids ?? []).map(Number)); });
  // permanent removal of archived junk (admin only)
  app.post('/quality/erase', { preHandler: roles() }, async (req) => {
    const asked = ((req.body as any).ids ?? []).map(Number);
    const ids = (await q('SELECT id FROM persons WHERE id = ANY($1) AND archived_at IS NOT NULL', [asked])).map((r) => r.id);
    const r = await deletePersons(ids, { userId: req.user?.id, reason: 'archived junk', blockFiles: true });
    return { erased: r.deleted, kept: asked.length - r.deleted, files_removed: r.files_removed };
  });

  // ---------------- delete candidate profiles (admin)
  app.post('/persons/delete-preview', { preHandler: roles() }, async (req) => deletePreview(((req.body as any)?.ids ?? []).map(Number).filter(Boolean)));
  app.post('/persons/delete', { preHandler: roles() }, async (req, reply) => {
    const b = (req.body ?? {}) as any;
    const ids = (b.ids ?? []).map(Number).filter(Boolean);
    if (!ids.length) return reply.code(400).send({ error: 'Pick at least one profile' });
    if (ids.length > 5000) return reply.code(400).send({ error: 'Delete at most 5,000 profiles at a time' });
    return deletePersons(ids, { userId: req.user?.id, reason: b.reason ? String(b.reason).slice(0, 200) : undefined, blockFiles: b.block_files === true });
  });

  // ---------------- Duplicates
  app.get('/duplicates', async (req) => {
    const { filter, min } = req.query as any;
    return { ...(await clusters({ filter, minConfidence: min ? Number(min) : undefined })), scan: await taskStatus('dedupe_scan'), ai: await taskStatus('dedupe_ai'), merge: await taskStatus('dedupe_merge_safe') };
  });
  app.post('/duplicates/plan', { preHandler: canRecruit }, async (req, reply) => {
    const b = req.body as any;
    try { return await mergePlan(Number(b.primary), (b.ids ?? []).map(Number), !!b.ai); } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  app.post('/duplicates/merge', { preHandler: canRecruit }, async (req, reply) => {
    const b = req.body as any;
    try { const r = await mergeCluster(Number(b.primary), (b.ids ?? []).map(Number), { choices: b.choices, useAi: !!b.ai, userId: req.user?.id }); relearnSoon(); return r; }
    catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  app.post('/duplicates/dismiss', { preHandler: canRecruit }, async (req) => { relearnSoon(); return dismissPairs(((req.body as any).ids ?? []).map(Number), req.user?.id); });
}
