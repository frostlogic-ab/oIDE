import { ArtifactFoldersRepo } from './artifact-folders.js';
import { ArtifactPinsRepo } from './artifact-pins.js';
import { BoardApprovals } from './board-approvals.js';
import { openDatabase, type Database, type OpenDatabaseOptions } from './db.js';
import { OideFilesWritten } from './oide-files-written.js';
import { AgentsRepo, SubagentsRepo } from './repos/agents.js';
import { EventsRepo } from './repos/events.js';
import { FlowRepo } from './repos/flow.js';
import { CustomServersRepo, ExtensionsRepo, ReviewRepo, UiStateRepo, UsageRepo } from './repos/misc.js';
import { PlanUsageRepo } from './repos/plan-usage.js';
import { ProjectsRepo } from './repos/projects.js';
import { PushDevicesRepo } from './repos/push-devices.js';
import { SchedulesRepo } from './repos/schedules.js';
import { SettingsService } from './settings.js';
import { VaultStore } from './vault/index.js';

/** Every repository over one database. Main creates one at startup: `openStore(join(userData, 'oide.db'))`. */
export interface Store {
  database: Database;
  projects: ProjectsRepo;
  agents: AgentsRepo;
  subagents: SubagentsRepo;
  events: EventsRepo;
  usage: UsageRepo;
  /** Readings of plan windows per subscription (quota burn over time); local only. */
  planUsage: PlanUsageRepo;
  review: ReviewRepo;
  /** Moments of agents' flow (Usage › Flow); local only. */
  flow: FlowRepo;
  ui: UiStateRepo;
  /** A person's approvals of kanban cards (ADR 0037), in `ui_state`, never in board.json. */
  boardApprovals: BoardApprovals;
  /** Each artifact's comment pins (Point and comment), in `ui_state`. */
  artifactPins: ArtifactPinsRepo;
  /** The person's own artifact folders (ADR 0053), never in artifact.json. */
  artifactFolders: ArtifactFoldersRepo;
  extensions: ExtensionsRepo;
  customServers: CustomServersRepo;
  /** Saved Spawns with a time rule (ADR 0039, Schedules): local to this machine. */
  schedules: SchedulesRepo;
  /** Devices that get notifications from the web server (ADR 0069). */
  pushDevices: PushDevicesRepo;
  settings: SettingsService;
  /** What oIDE wrote to projects' `.oide` settings files (local landing lets those be uncommitted), in `ui_state`. */
  oideWrites: OideFilesWritten;
  /** The Vault (ADR 0068), locked until someone enters its passphrase. Apart from `SecretStore`: no key of it is on disk. */
  vault: VaultStore;
  /** Also locks the Vault. */
  close(): void;
}

export function createStore(database: Database): Store {
  const ui = new UiStateRepo(database);
  const oideWrites = new OideFilesWritten(ui.kv);
  const vault = new VaultStore(database);
  return {
    database,
    projects: new ProjectsRepo(database),
    agents: new AgentsRepo(database),
    subagents: new SubagentsRepo(database),
    events: new EventsRepo(database),
    usage: new UsageRepo(database),
    planUsage: new PlanUsageRepo(database),
    review: new ReviewRepo(database),
    flow: new FlowRepo(database),
    ui,
    boardApprovals: new BoardApprovals(ui.kv),
    artifactPins: new ArtifactPinsRepo(ui.kv),
    artifactFolders: new ArtifactFoldersRepo(database),
    extensions: new ExtensionsRepo(database),
    customServers: new CustomServersRepo(database),
    schedules: new SchedulesRepo(database),
    pushDevices: new PushDevicesRepo(database),
    settings: new SettingsService({ db: database, written: oideWrites }),
    oideWrites,
    vault,
    close: () => {
      vault.lock();
      database.close();
    },
  };
}

/** Open (and migrate) the database and build the repositories. Use `':memory:'` in tests. */
export function openStore(file: string, opts?: OpenDatabaseOptions): Store {
  return createStore(openDatabase(file, opts));
}
