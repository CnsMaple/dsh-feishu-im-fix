/**
 * Feishu IM compatibility fixes until upstream resolves them.
 *
 * 1) Command parsing: Lark wraps message bodies in a top-level <p>, which the
 *    stock dsh-im parseCommand ignores (it only inspects top-level children).
 *    We flatten that single <p> for command-shaped messages before intake.
 * 2) Workspace registration: IM hosted sessions are not auto-attached to any
 *    workspace, so they never show under a workspace in the Web sidebar.
 *    We attach the dispatcher session to the workspace matching its cwd.
 */

import path from 'node:path';

const TARGET_WORKSPACE = process.env.DSH_IM_WORKSPACE_PATH || '';
const RETRY_MS = Number(process.env.DSH_IM_ATTACH_RETRY_MS || 10000);
const IM_CWD = process.env.DSH_IM_CWD || 'D:\\yingdao';
function recordCwd() { return IM_CWD; }

/** A decorative leading element: a self-mention or blank text run. */
function isDecoration(child, selfId) {
  if (child && child.type === 'at') return child.attrs && child.attrs.id === selfId;
  return !!child && child.type === 'text' && typeof child.attrs?.content === 'string' && child.attrs.content.trim() === '';
}

/** Whether a flattened child list starts with a /command token. */
function startsWithCommand(children, selfId) {
  for (const child of children || []) {
    if (isDecoration(child, selfId)) continue;
    if (!child || child.type !== 'text') return false;
    return /^\/[A-Za-z0-9][A-Za-z0-9_.-]*(?=$|\s)/.test((child.attrs?.content || '').replace(/^\s+/, ''));
  }
  return false;
}

/**
 * Lark puts every message body inside one <p>. dsh-im's parseCommand only
 * looks at content.children, sees a <p> instead of text, and drops the command.
 * For command-shaped messages, lift the <p>'s children to the top level.
 */
function flattenCommandParagraph(session) {
  const message = session && session.message;
  if (!message || !message.content) return;
  const children = message.content.children;
  if (!Array.isArray(children) || children.length !== 1) return;
  const wrapper = children[0];
  if (!wrapper || wrapper.type !== 'p' || !Array.isArray(wrapper.children)) return;
  const selfId = session.bot && session.bot.selfId;
  if (!startsWithCommand(wrapper.children, selfId)) return;
  // Only flatten when the flattened run is a command; leave all other messages intact.
  message.content = { ...message.content, children: wrapper.children };
}

/** Attach the IM dispatcher session to the workspace whose path equals its cwd. */
async function attachImSession(ctx) {
  const registry = ctx.workspaceRegistry;
  const im = ctx.im;
  if (!registry || !im || !im.sessions) return;
  let sessions;
  try { sessions = im.sessions.list(); } catch { return; }
  for (const record of sessions || []) {
    if (record.owner !== 'dispatcher') continue;
    const cwd = record.composition && record.composition.cwd;
    if (!cwd) continue;
    if (TARGET_WORKSPACE && path.resolve(TARGET_WORKSPACE) !== path.resolve(cwd)) continue;
    try {
      const workspace = await registry.resolveByPath(cwd);
      if (!workspace) continue;
      if (!workspace.sessionIds.includes(record.sessionId)) {
        await workspace.attachSession(record.sessionId);
        ctx.logger.info('[im-fix] attached IM session %s to workspace %s', record.sessionId, workspace.path);
      }
    } catch (error) {
      ctx.logger.warn('[im-fix] attach failed for %s: %s', record.sessionId, String(error));
    }
  }
}

export const name = 'im-fix';
export const inject = ['im', 'workspaceRegistry', 'storageDomain'];

/** One-time cleanup of the legacy shared dispatcher session (no longer used after per-bot routing). */
let legacyCleanupDone = false;
async function cleanupLegacySession(ctx) {
  if (legacyCleanupDone) return;
  legacyCleanupDone = true;
  const facility = ctx.storageDomain;
  if (!facility) return;
  const domain = facility.get('im_sessions');
  if (!domain) return;
  try {
    const sessions = domain.table('sessions');
    const legacy = sessions.get('im:dispatcher');
    if (!legacy) return;
    const oldId = legacy.sessionId;
    const deliveries = domain.table('deliveries');
    const stale = [...deliveries.entries()].filter(([, v]) => v && v.session === oldId).map(([k]) => k);
    if (stale.length) await deliveries.deleteMany(stale);
    await sessions.delete('im:dispatcher');
    ctx.logger.info('[im-fix] removed legacy shared session %s and %d deliveries', oldId, stale.length);
  } catch (error) {
    ctx.logger.warn('[im-fix] legacy session cleanup failed: %s', String(error));
  }
}
export async function apply(ctx) {
  // 1) Flatten Lark's command paragraph before dsh-im stores the frame.
  //    prepend runs this listener before dsh-im's own satori/receive handler.
  ctx.on('satori/receive', (session) => { flattenCommandParagraph(session); }, { prepend: true });

  // 2) Register the dispatcher session with its workspace, now and on new frames.
  const tryAttach = () => { void attachImSession(ctx); };
  ctx.on('satori/receive', tryAttach);
  // Route each bot to its own hosted session (independent context), using the ptc preset.
  // This listener handles addressed messages so the shared defaultDispatch never sees them.
  ctx.on('im/message', async (event, next) => {
    void attachImSession(ctx);
    const message = event.message;
    if (message.sender.self || !message.addressed) return next();
    const im = ctx.im;
    if (!im || !im.sessions) return next();
    const botId = event.bot && event.bot.id ? event.bot.id : String(message.chat.bot);
    const key = 'im:bot:' + botId;
    const chat = message.chat.key;
    try {
      const known = im.sessions.get(key);
      const bindings = known ? [...known.bindings] : [];
      const idx = bindings.findIndex(b => b.chat === chat);
      const binding = { chat, writable: event.source.writable !== false, ...(idx < 0 && bindings.length === 0 ? { home: true } : {}) };
      if (idx < 0) bindings.push(binding); else bindings[idx] = { ...bindings[idx], writable: binding.writable };
      const record = await im.sessions.ensure({
        key,
        owner: 'dispatcher',
        composition: {
          agentPreset: 'ptc',
          cwd: recordCwd(),
          provider: 'magpie',
          model: 'workbuddy/hy4flash-free',
        },
        bindings,
        output: 'none',
      });
      const prior = im.sessions.deliveredTo(key, message.key);
      if (prior !== undefined) return { kind: 'handled', by: 'im-bot-router', sessions: [prior] };
      const header = `<im-chat key="${chat}" source="${String(message.chat.source || '')}" type="${message.chat.ref?.type || ''}" />`;
      await event.deliver(record.sessionId, { mode: 'steer', media: true, header });
      return { kind: 'handled', by: 'im-bot-router', sessions: [record.sessionId] };
    } catch (error) {
      ctx.logger.warn('[im-fix] route failed for %s: %s', key, String(error));
      return next();
    }
  });
  const timer = setInterval(tryAttach, RETRY_MS);
  timer.unref?.();
  ctx.effect(() => () => clearInterval(timer));
  tryAttach();
  void cleanupLegacySession(ctx);
}