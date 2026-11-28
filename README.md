# dsh-feishu-im-fix

Temporary compatibility fixes for DSH v0.2.3-alpha.3's experimental Feishu IM plugin,
until upstream fixes them. Installable directly from GitHub:

```sh
dsh plugin --profile web add github:CnsMaple/dsh-feishu-im-fix
```

## What it fixes

- **Slash commands** (`/new`, `/status`, `/stop`, ...): Lark wraps every message body
  in a top-level `<p>`, but dsh-im's `parseCommand` only inspects top-level children,
  so commands were never recognized. This bundle flattens that single `<p>` for
  command-shaped messages before intake, with no edits to `node_modules`.
- **Workspace registration**: IM hosted sessions were never registered with any
  workspace, so they never appeared under a workspace in the Web sidebar. This bundle
  attaches the dispatcher session to the workspace whose path matches its `cwd`.

## Two bots

The patch registers two Feishu apps against one shared dispatcher/workspace.
Set four environment variables:
`DSH_FEISHU_APP_ID` / `DSH_FEISHU_APP_SECRET` (bot 1) and
`DSH_FEISHU_APP_ID_2` / `DSH_FEISHU_APP_SECRET_2` (bot 2). Both bots use the
same shared session and cwd configured in `cordis.patch.yml`.

## Configuration

The bundle depends on `@deepseek-ai/dsh-im-bundle` and carries the operator patch:
Feishu credentials come from `DSH_FEISHU_APP_ID` / `DSH_FEISHU_APP_SECRET`,
with the tested app id as a fallback. Admission and the shared dispatcher are
configured in `cordis.patch.yml` (bot `lark:cli_...`, writable, cwd `D:\yingdao`).

Optional environment overrides:
- `DSH_IM_WORKSPACE_PATH`: only attach to this workspace path (default: match session cwd).
- `DSH_IM_ATTACH_RETRY_MS`: workspace attach retry/scan interval (default 10000).

## Removal

Once upstream fixes both issues, remove this bundle:

```sh
dsh plugin --profile web remove dsh-feishu-im-fix
```

MIT.