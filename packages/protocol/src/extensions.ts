import { z } from 'zod';
import { Id } from './agent.js';

export const ToolRisk = z.enum(['read', 'ask']);
export type ToolRisk = z.infer<typeof ToolRisk>;

export const ManifestMcpServer = z.object({
  command: z.string(),
  /** An argument (or an `env` value) may be exactly `${project.path}`: the main checkout of the agent's project. */
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}),
  /** Built-ins only: added to the system prompt of every agent that gets this server. Ignored for other sources. */
  instructions: z.string().trim().min(1).max(2000).optional(),
  /**
   * Built-ins only: Claude Code agents get this server's tools from the start, not deferred behind `ToolSearch`.
   * Ignored for other sources: a loaded tool takes up context in every agent.
   */
  alwaysLoad: z.boolean().optional(),
  tools: z.record(z.string(), z.object({ risk: ToolRisk, description: z.string().optional() })).default({}),
});

/**
 * What a project is to an extension ("ready", "index-failed"), named by the extension itself. Its project menu items
 * can depend on it (`contributes.menus[].when`); its host code sets it (`ctx.menus.setProjectState`).
 */
export const ProjectStateName = z
  .string()
  .max(40, 'a state name has at most 40 characters')
  .regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/, 'a state name is lower-case letters, digits and single dashes, and starts with a letter (for example "ready")');
export type ProjectStateName = z.infer<typeof ProjectStateName>;

/** The state of a project its extension has not set one for. */
export const NO_PROJECT_STATE = 'none';

export const ExtensionManifest = z.object({
  name: z.string().regex(/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/),
  version: z.string(),
  description: z.string().optional(),
  repository: z.union([z.string(), z.object({ url: z.string() })]).optional(),
  oide: z.object({
    engine: z.string(),
    displayName: z.string(),
    publisher: z.string().optional(),
    categories: z.array(z.string()).default([]),
    activation: z.array(z.string()).default([]),
    main: z.string().optional(),
    /** Built-ins only: `false` ships the extension off until a person turns it on in Marketplace. Ignored for other sources. */
    defaultEnabled: z.boolean().default(true),
    mcpServers: z.record(z.string(), ManifestMcpServer).default({}),
    contributes: z
      .object({
        panels: z.array(z.object({ id: z.string(), title: z.string(), entry: z.string(), location: z.enum(['inspector', 'screen']).default('inspector') })).default([]),
        commands: z.array(z.object({ id: z.string(), title: z.string(), keybinding: z.string().optional() })).default([]),
        settings: z.record(z.string(), z.object({ type: z.enum(['string', 'number', 'boolean']), secret: z.boolean().default(false), description: z.string().optional(), default: z.unknown().optional() })).default({}),
        themes: z.array(z.object({ id: z.string(), label: z.string(), tokens: z.record(z.string(), z.string()) })).default([]),
        techniques: z.array(z.object({ id: z.string(), name: z.string(), text: z.string(), placement: z.enum(['first-message', 'system-prompt']) })).default([]),
        artifactTypes: z.array(z.object({ id: z.string(), label: z.string(), entry: z.string() })).default([]),
        languages: z
          .array(
            z.object({
              id: z.string(),
              extensions: z.array(z.string()),
              command: z.string(),
              args: z.array(z.string()).default([]),
              /** Shown in the editor ("TypeScript language server"); defaults to the id. */
              name: z.string().max(200).optional(),
              /** How to install the server when its command is not found ("npm i -g …"). */
              install: z.string().max(500).optional(),
              /** Sent as `initializationOptions`. */
              initializationOptions: z.record(z.string(), z.unknown()).optional(),
            }),
          )
          .default([]),
        deployTargets: z.array(z.object({ id: z.string(), title: z.string() })).default([]),
        /** Commands (ids from `commands`) shown in a context menu; `project`: the Projects sidebar's right-click menu. */
        menus: z
          .array(
            z.object({
              command: z.string(),
              context: z.enum(['project']),
              /** Show the item only for projects in one of these states; without it, always. A project with no state yet is `none`. */
              when: z.array(ProjectStateName).min(1, 'name at least one state, or leave "when" out to always show the item').optional(),
              /** Shown in the menu's danger style: the command removes or deletes something. */
              danger: z.boolean().optional(),
            }),
          )
          .default([]),
      })
      .default({ panels: [], commands: [], settings: {}, themes: [], techniques: [], artifactTypes: [], languages: [], deployTargets: [], menus: [] }),
    capabilities: z
      .object({ network: z.array(z.string()).default([]), spawn: z.boolean().default(false), fs: z.array(z.string()).default([]) })
      .default({ network: [], spawn: false, fs: [] }),
  }),
});
export type ExtensionManifest = z.infer<typeof ExtensionManifest>;

/** One entry in the static marketplace index (oide-marketplace/index.json). */
export const MarketplaceEntry = z.object({
  name: z.string(),
  displayName: z.string(),
  publisher: z.string(),
  description: z.string(),
  categories: z.array(z.string()),
  repository: z.string().optional(),
  verified: z.boolean().default(false),
  /** `builtin` entries ship inside the app and are never downloaded; `npm` entries come from the registry. */
  source: z.enum(['npm', 'builtin']).default('npm'),
  downloads: z.number().int().nonnegative().default(0),
  rating: z.number().min(0).max(5).optional(),
  /** ISO date of the newest version, for the "Recently updated" sort. */
  updatedAt: z.string().optional(),
  versions: z.array(
    z.object({
      version: z.string(),
      tarball: z.string().url(),
      /** Subresource-integrity string from npm, e.g. "sha512-…". */
      integrity: z.string().regex(/^sha(256|384|512)-/),
      engine: z.string(),
      tools: z.array(z.object({ name: z.string(), risk: ToolRisk, description: z.string().optional() })).default([]),
      capabilities: z.object({ network: z.array(z.string()).default([]), spawn: z.boolean().default(false) }).optional(),
    }),
  ),
});
export type MarketplaceEntry = z.infer<typeof MarketplaceEntry>;

export const MarketplaceIndex = z.object({
  version: z.literal(1),
  generatedAt: z.string(),
  extensions: z.array(MarketplaceEntry),
});
export type MarketplaceIndex = z.infer<typeof MarketplaceIndex>;

/** Marketplace categories, in the order the Browse list shows them (Marketplace design). */
export const MARKETPLACE_CATEGORIES = [
  { id: 'agent-tools', label: 'Agent tools' },
  { id: 'review-testing', label: 'Review & testing' },
  { id: 'deploy-targets', label: 'Deploy targets' },
  { id: 'artifact-types', label: 'Artifact types' },
  { id: 'views-panels', label: 'Views & panels' },
  { id: 'themes', label: 'Themes' },
  { id: 'languages', label: 'Languages' },
] as const;

/** One update the Marketplace "Updates" count shows. `needsConsent` when it adds tools or capabilities. */
export const ExtensionUpdate = z.object({
  id: Id,
  name: z.string(),
  from: z.string(),
  to: z.string(),
  needsConsent: z.boolean(),
  addedTools: z.array(z.string()).default([]),
  addedCapabilities: z.array(z.string()).default([]),
});
export type ExtensionUpdate = z.infer<typeof ExtensionUpdate>;

export const InstalledExtension = z.object({
  id: Id,
  name: z.string(),
  version: z.string(),
  displayName: z.string(),
  source: z.enum(['builtin', 'marketplace', 'folder', 'git']),
  path: z.string(),
  enabledProjects: z.array(Id).default([]),
  enabledGlobally: z.boolean().default(false),
  /** Projects where a globally (or team-) enabled extension is turned off. */
  disabledProjects: z.array(Id).default([]),
  /** Tools the user turned off, as `mcp__<server>__<tool>` names. They join `--disallowedTools`. */
  disabledTools: z.array(z.string()).default([]),
  reviewed: z.boolean().default(false),
  devMode: z.boolean().default(false),
  manifest: ExtensionManifest,
});
export type InstalledExtension = z.infer<typeof InstalledExtension>;

/** The state an extension gave a project (`ctx.menus.setProjectState`); `none` is the same as no state. */
export const ExtensionProjectState = z.object({
  /** The extension's name. */
  extension: z.string(),
  projectId: Id,
  state: ProjectStateName,
});
export type ExtensionProjectState = z.infer<typeof ExtensionProjectState>;

/** A value of an extension setting (`contributes.settings`). */
export const ExtensionSettingValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export type ExtensionSettingValue = z.infer<typeof ExtensionSettingValue>;

/**
 * One field of Settings › Extensions. Secret fields live in the keychain and never cross IPC:
 * `value` is absent for them and `hasValue` says whether one is stored.
 */
export const ExtensionSettingField = z.object({
  key: z.string(),
  type: z.enum(['string', 'number', 'boolean']),
  secret: z.boolean(),
  description: z.string().optional(),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
  value: z.union([z.string(), z.number(), z.boolean()]).optional(),
  hasValue: z.boolean(),
});
export type ExtensionSettingField = z.infer<typeof ExtensionSettingField>;

export const ExtensionStatusState = z.enum(['working', 'ok', 'attention', 'error']);
export type ExtensionStatusState = z.infer<typeof ExtensionStatusState>;

/** What host code passes to `ctx.status.set`. Main refuses anything longer; it never shortens an extension's text. */
export const ExtensionStatusInput = z.object({
  /** Without it, the extension's overall status. */
  projectId: Id.optional(),
  state: ExtensionStatusState,
  text: z.string().trim().min(1).max(200),
  detail: z.string().trim().max(2000).optional(),
  progress: z.number().min(0).max(1).optional(),
  /** The extension's own commands. */
  actions: z
    .array(z.object({ command: z.string().min(1).max(200), title: z.string().trim().min(1).max(40) }))
    .max(3)
    .default([]),
});
export type ExtensionStatusInput = z.infer<typeof ExtensionStatusInput>;

/** The latest status of an extension, overall or for one project. */
export const ExtensionStatus = ExtensionStatusInput.extend({
  /** The extension's name. */
  extension: z.string(),
  /** An error from before any window was open: the first window to read it shows its toast. */
  unseen: z.boolean().optional(),
});
export type ExtensionStatus = z.infer<typeof ExtensionStatus>;

/** Add custom: all four routes end in this record. */
export const CustomTool = z.object({
  name: z.string(),
  description: z.string().optional(),
  risk: ToolRisk,
  enabled: z.boolean().default(true),
});
export const CustomServer = z.object({
  id: Id,
  name: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  route: z.enum(['url', 'import', 'command', 'extension']),
  transport: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('http'), url: z.string().url(), auth: z.enum(['none', 'oauth', 'header']).default('none') }),
    z.object({ kind: z.literal('stdio'), command: z.string(), args: z.array(z.string()).default([]), envKeys: z.array(z.string()).default([]) }),
  ]),
  tools: z.array(CustomTool).default([]),
  projects: z.array(Id).default([]),
  allProjects: z.boolean().default(false),
  savedTo: z.enum(['my-settings', 'project-mcp-json']),
  reviewed: z.literal(false).default(false),
  serverInfo: z.string().optional(),
});
export type CustomServer = z.infer<typeof CustomServer>;
