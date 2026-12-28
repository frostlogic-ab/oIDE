import type { CustomServer, InstalledExtension } from '@oide/protocol';
import type { SecretStore } from './interfaces.js';
import { effectiveMcpCommand, PROJECT_PATH_PLACEHOLDER, type LoadedExtension, type ResolvedMcpServer } from './manifest.js';

/**
 * Builds the MCP part of an agent's launch: `mcpServers` for `--mcp-config`, plus the
 * `--allowedTools` / `--disallowedTools` lists and the env that fills `${VAR}` placeholders.
 *
 * Rules (build brief, Risk labels): `read` tools of enabled extensions and custom servers are
 * pre-allowed; `ask` tools are never pre-allowed; turned-off tools are disallowed.
 */

export type McpServerJson =
  | { type: 'stdio'; command: string; args: string[]; env?: Record<string, string>; cwd?: string; /** The CLI loads the tools from the start instead of deferring them. */ alwaysLoad?: true }
  | { type: 'http'; url: string; headers?: Record<string, string> };

export interface AgentMcpConfig {
  mcpServers: Record<string, McpServerJson>;
  allowedTools: string[];
  disallowedTools: string[];
  /** Secret values for `${VAR}` placeholders; add to the agent's env at spawn, never write to disk. */
  env: Record<string, string>;
  /** Text for the agent's system prompt about servers in `mcpServers` (manifest `instructions`, built-ins only). */
  instructions: Array<{ server: string; text: string }>;
  warnings: string[];
}

export interface ProxyRoute {
  /** `http://127.0.0.1:<port>/mcp/<server>` */
  urlFor(server: string): string;
  headerName: string;
  /** This agent's secret (McpProxy.issueAgentSecret). */
  agentSecret: string;
}

export interface BuildMcpConfigInput {
  projectId: string;
  /** The project's main checkout, for `${project.path}`. Without it a server that needs it is left out. */
  projectPath?: string;
  /** Extensions already filtered to the ones enabled for this project. */
  extensions: Array<{ record: InstalledExtension; loaded: LoadedExtension }>;
  /** All custom servers; filtered here by project. */
  customServers: CustomServer[];
  /** Untrusted projects ignore project MCP servers (`.mcp.json`). Default true. */
  projectTrusted?: boolean;
  /** Needed for remote servers with OAuth or header tokens. */
  proxy?: ProxyRoute;
  /** Secret env values per custom server id, keyed by env var name. */
  secrets?: Record<string, Record<string, string>>;
  /** Replaces a manifest's `node` command, e.g. a bundled Node path. Default `node`. */
  nodeCommand?: string;
  /**
   * Stored values of the extension settings that MCP server commands name (`${setting:<key>}`),
   * by extension name then key; only what a person set, not the declared default. A missing or
   * empty value falls back to the (resolved) default; a relative path is refused.
   */
  extensionSettings?: Record<string, Record<string, unknown>>;
  /**
   * Also list `.mcp.json` servers in `--mcp-config`. Default false: the CLI reads `.mcp.json`
   * natively, so oIDE only adds their allow/deny lists and env.
   */
  includeProjectMcpJson?: boolean;
}

/** Server names oIDE reserves for itself. */
const RESERVED = new Set(['oide']);

/**
 * The name Claude Code gives an MCP tool: `mcp__<server>__<tool>`, with characters outside
 * `[a-zA-Z0-9_-]` replaced by `_` (verified on CLI 2.1.325: `db.schema` → `db_schema`; see docs/wiki/pages/cli-integration.md).
 */
export function mcpToolName(server: string, tool: string): string {
  const norm = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `mcp__${norm(server)}__${norm(tool)}`;
}

/** Env var name oIDE uses for a "My settings" server's secret: `OIDE_MCP_<SERVER>_<KEY>`. */
export function secretEnvName(server: string, key: string): string {
  return `OIDE_MCP_${server.replace(/[^a-zA-Z0-9]/g, '_').toUpperCase()}_${key.replace(/[^a-zA-Z0-9_]/g, '_')}`;
}

/**
 * The risk label oIDE uses for an extension tool. Folder and git extensions are unreviewed: their
 * own `read` labels are never believed, so every tool asks first (SEC-15). Marketplace labels are
 * cross-checked against the index at install; built-ins ship with oIDE.
 */
export function effectiveToolRisk(record: Pick<InstalledExtension, 'source'>, declared: 'read' | 'ask'): 'read' | 'ask' {
  return record.source === 'folder' || record.source === 'git' ? 'ask' : declared;
}

export function customServerAppliesTo(server: CustomServer, projectId: string): boolean {
  return server.allProjects || server.projects.includes(projectId);
}

/**
 * Whether an agent of the project gets a token or a secret variable of this server from oIDE (`buildMcpConfig`). A remote
 * server in the project's `.mcp.json` is the CLI's own: oIDE adds nothing to it.
 */
export function usesStoredSecret(server: CustomServer, projectId: string, projectTrusted: boolean): boolean {
  if (!customServerAppliesTo(server, projectId)) return false;
  const inProjectFile = server.savedTo === 'project-mcp-json';
  if (inProjectFile && !projectTrusted) return false;
  return server.transport.kind === 'stdio' ? server.transport.envKeys.length > 0 : !inProjectFile && server.transport.auth !== 'none';
}

/**
 * The command a `${setting:<key>}` placeholder stands for (`effectiveMcpCommand`). Secret settings
 * never fill a command (the command is written to the agent's mcp.json); the manifest loader
 * already rejects them.
 */
function settingCommand(record: Pick<InstalledExtension, 'manifest'>, server: ResolvedMcpServer, stored: unknown): string | undefined {
  const decl = server.commandSetting === undefined ? undefined : record.manifest.oide.contributes.settings[server.commandSetting];
  if (!decl || decl.secret) return undefined;
  return effectiveMcpCommand(server, stored);
}

export function buildMcpConfig(input: BuildMcpConfigInput): AgentMcpConfig {
  const out: AgentMcpConfig = { mcpServers: {}, allowedTools: [], disallowedTools: [], env: {}, instructions: [], warnings: [] };
  const taken = new Set<string>();
  const claim = (name: string, owner: string): boolean => {
    if (RESERVED.has(name)) {
      out.warnings.push(`${owner}: MCP server name "${name}" is reserved by oIDE; skipped`);
      return false;
    }
    if (taken.has(name)) {
      out.warnings.push(`${owner}: MCP server name "${name}" is already used; skipped`);
      return false;
    }
    taken.add(name);
    return true;
  };
  const allow = new Set<string>();
  const deny = new Set<string>();

  for (const { record, loaded } of input.extensions) {
    const off = new Set(record.disabledTools);
    for (const [name, s] of Object.entries(loaded.mcpServers)) {
      let fixed = s.command;
      if (s.commandSetting !== undefined) {
        const stored = input.extensionSettings?.[record.name]?.[s.commandSetting];
        const cmd = settingCommand(record, s, stored);
        if (cmd === undefined) {
          const why = typeof stored === 'string' && stored.trim() ? 'is not a program name or an absolute path' : 'has no value';
          out.warnings.push(`${record.name}: MCP server "${name}" takes its command from setting ${s.commandSetting}, which ${why}; skipped`);
          continue;
        }
        fixed = cmd;
      }
      const { projectPath } = input;
      if (projectPath === undefined && [...s.args, ...Object.values(s.env)].includes(PROJECT_PATH_PLACEHOLDER)) {
        out.warnings.push(`${record.name}: MCP server "${name}" needs the project's folder, which is not known; skipped`);
        continue;
      }
      if (!claim(name, record.name)) continue;
      // The whole value, once: a path that itself holds `${…}` or other special characters stays as it is.
      const fill = (v: string): string => (v === PROJECT_PATH_PLACEHOLDER && projectPath !== undefined ? projectPath : v);
      const command = fixed === 'node' && input.nodeCommand ? input.nodeCommand : fixed;
      const json: McpServerJson = { type: 'stdio', command, args: s.args.map(fill), cwd: s.cwd };
      if (Object.keys(s.env).length) json.env = Object.fromEntries(Object.entries(s.env).map(([k, v]) => [k, fill(v)]));
      // A loaded tool takes up context in every agent, so only extensions that ship with oIDE may ask for it.
      if (s.alwaysLoad && record.source === 'builtin') json.alwaysLoad = true;
      else if (s.alwaysLoad) out.warnings.push(`${record.name}: alwaysLoad of MCP server "${name}" is ignored: only built-in extensions can load their tools from the start`);
      out.mcpServers[name] = json;
      // This text steers agents, so only extensions that ship with oIDE may add it.
      if (s.instructions && record.source === 'builtin') out.instructions.push({ server: name, text: s.instructions });
      else if (s.instructions) out.warnings.push(`${record.name}: the instructions of MCP server "${name}" are ignored: only built-in extensions can add to an agent's system prompt`);
      for (const [tool, t] of Object.entries(s.tools)) {
        const full = mcpToolName(name, tool);
        if (off.has(full)) deny.add(full);
        else if (effectiveToolRisk(record, t.risk) === 'read') allow.add(full);
      }
    }
  }

  const trusted = input.projectTrusted ?? true;
  for (const server of input.customServers) {
    if (!customServerAppliesTo(server, input.projectId)) continue;
    const inProjectFile = server.savedTo === 'project-mcp-json';
    if (inProjectFile && !trusted) continue;
    const secrets = input.secrets?.[server.id] ?? {};
    const listInConfig = !inProjectFile || input.includeProjectMcpJson;
    if (listInConfig && !claim(server.name, `custom server ${server.name}`)) continue;
    if (!listInConfig) taken.add(server.name);
    const t = server.transport;
    if (t.kind === 'stdio') {
      const env: Record<string, string> = {};
      for (const key of t.envKeys) {
        // .mcp.json uses the bare ${KEY}; generated configs use a namespaced var so servers never collide.
        const varName = inProjectFile ? key : secretEnvName(server.name, key);
        env[key] = `\${${varName}}`;
        const value = secrets[key];
        if (value !== undefined) out.env[varName] = value;
        else out.warnings.push(`custom server ${server.name}: no value stored for ${key}`);
      }
      if (listInConfig) {
        const json: McpServerJson = { type: 'stdio', command: t.command, args: t.args };
        if (Object.keys(env).length) json.env = env;
        out.mcpServers[server.name] = json;
      }
    } else if (listInConfig) {
      if (t.auth === 'none') {
        out.mcpServers[server.name] = { type: 'http', url: t.url };
      } else if (input.proxy) {
        // Tokens stay in oIDE: the agent talks to the loopback proxy with its own secret.
        out.mcpServers[server.name] = { type: 'http', url: input.proxy.urlFor(server.name), headers: { [input.proxy.headerName]: input.proxy.agentSecret } };
      } else {
        out.warnings.push(`custom server ${server.name}: needs the MCP proxy for its token; skipped`);
        taken.delete(server.name);
        continue;
      }
    }
    for (const tool of server.tools) {
      const full = mcpToolName(server.name, tool.name);
      if (!tool.enabled) deny.add(full);
      else if (tool.risk === 'read') allow.add(full);
    }
  }

  for (const d of deny) allow.delete(d);
  out.allowedTools = [...allow].sort();
  out.disallowedTools = [...deny].sort();
  return out;
}

/** Secret key in the SecretStore for a custom server's env var. */
export function customEnvSecretKey(serverId: string, key: string): string {
  return `custom/${serverId}/env/${key}`;
}

/**
 * `buildMcpConfig` with custom servers' env secrets read from the keychain and, when `settingsGet`
 * is given, the extension settings that MCP server commands name.
 */
export async function resolveAgentMcpConfig(
  input: Omit<BuildMcpConfigInput, 'secrets' | 'extensionSettings'> & {
    secretStore: SecretStore;
    /** The stored value of an extension setting, or undefined when unset (not its declared default). */
    settingsGet?: (extension: string, key: string) => unknown;
  },
): Promise<AgentMcpConfig> {
  const extensionSettings: Record<string, Record<string, unknown>> = {};
  if (input.settingsGet) {
    for (const { record, loaded } of input.extensions) {
      for (const s of Object.values(loaded.mcpServers)) {
        if (s.commandSetting === undefined) continue;
        const v = await input.settingsGet(record.name, s.commandSetting);
        (extensionSettings[record.name] ??= {})[s.commandSetting] = v;
      }
    }
  }
  const secrets: Record<string, Record<string, string>> = {};
  for (const s of input.customServers) {
    if (s.transport.kind !== 'stdio' || !usesStoredSecret(s, input.projectId, input.projectTrusted ?? true)) continue;
    const m: Record<string, string> = {};
    for (const key of s.transport.envKeys) {
      const v = await input.secretStore.get(customEnvSecretKey(s.id, key));
      if (v !== undefined) m[key] = v;
    }
    secrets[s.id] = m;
  }
  const { secretStore: _unused, settingsGet: _get, ...rest } = input;
  return buildMcpConfig({ ...rest, secrets, extensionSettings });
}

/** The file content for `<app-data>/agents/<id>/mcp.json` (no secret values, only placeholders). */
export function mcpConfigFile(cfg: AgentMcpConfig): string {
  return JSON.stringify({ mcpServers: cfg.mcpServers }, null, 2);
}
