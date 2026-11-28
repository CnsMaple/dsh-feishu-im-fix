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
export const inject = ['im', 'workspaceRegistry'];

export async function apply(ctx) {
  // 1) Flatten Lark's command paragraph before dsh-im stores the frame.
  //    prepend runs this listener before dsh-im's own satori/receive handler.
  ctx.on('satori/receive', (session) => { flattenCommandParagraph(session); }, { prepend: true });

  // 2) Register the dispatcher session with its workspace, now and on new frames.
  const tryAttach = () => { void attachImSession(ctx); };
  ctx.on('satori/receive', tryAttach);
  // im/message is a waterfall: never swallow it, always continue the chain.
  ctx.on('im/message', (event, next) => { void attachImSession(ctx); return next(); });
  const timer = setInterval(tryAttach, RETRY_MS);
  timer.unref?.();
  ctx.effect(() => () => clearInterval(timer));
  tryAttach();
}