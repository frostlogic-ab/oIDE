# Changelog

All notable changes to oIDE are recorded here. The project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html); from 1.0.0 on, breaking changes bump the major version
(0.x minor versions could break things).
The detailed build history lives in [docs/wiki/log.md](docs/wiki/log.md).

New entries are written by [release-please](https://github.com/googleapis/release-please) from the
Conventional Commit titles of merged pull requests, in the release pull request it keeps open on
`main`. Do not add entries by hand; give your pull request a good title instead. The pipeline is
described in [docs/wiki/pages/release-pipeline.md](docs/wiki/pages/release-pipeline.md).

## [1.18.1](https://github.com/frostlogic-ab/oIDE/compare/v1.18.0...v1.18.1) (2027-01-02)


### Fixed

* **accounts:** the Claude Code card keeps its sign-in state after a restart ([d5505f9](https://github.com/frostlogic-ab/oIDE/commit/d5505f9ab18435feda4b7ba46e0c57340d619527))
* **autopilot:** the line says "Waits for the vault" for an agent the Vault holds ([39db339](https://github.com/frostlogic-ab/oIDE/commit/39db33944bf6cdb37acdb1bef73913deedb8d64e))
* **focus:** the permission prompt shows the whole input of an MCP tool ([b3b9c26](https://github.com/frostlogic-ab/oIDE/commit/b3b9c26ddce34ea6158769bca19a1dd3cf0b3576))
* **orchestrator:** an interrupted turn is no longer read as something you said to an agent ([0ef0dcc](https://github.com/frostlogic-ab/oIDE/commit/0ef0dccb0bdf3c7e789c81bd1620510bd0e91c16))
* **orchestrator:** the Allow countdown shows the whole command, with every line of it ([b52b652](https://github.com/frostlogic-ab/oIDE/commit/b52b652347c3ac594b8981dd27b45acf7a5a8761))
* **schedules:** skipped runs and the orchestrator's thread say "the Agents screen", not "the Wall" ([28e26a4](https://github.com/frostlogic-ab/oIDE/commit/28e26a45a9d0d7e4e35cac5bfe70ddc5d3e4f306))
* **settings:** a change saved while a confirmation is open no longer takes effect unasked ([5ad7dc1](https://github.com/frostlogic-ab/oIDE/commit/5ad7dc158df9f47582b541e87771ffe02ace68d5))
* **worktrees:** an archived agent's kept worktree is no longer watched until oIDE restarts ([4abe4f8](https://github.com/frostlogic-ab/oIDE/commit/4abe4f8c9c24eb4edafdcdd7886141d8d1bca5e4))

## [1.18.0](https://github.com/frostlogic-ab/oIDE/compare/v1.17.0...v1.18.0) (2027-01-01)


### Added

* **research:** long PDFs, such as a standard of 750 pages, are read to the end ([145a1e5](https://github.com/frostlogic-ab/oIDE/commit/145a1e5aef91c616dd63441db3f66d97f23fb3f2))
* **research:** research agents can read PDFs from the web, page by page ([6e8275c](https://github.com/frostlogic-ab/oIDE/commit/6e8275c7a1012d2fd5975b5ef2a8424fabb844b9))
* **research:** research agents open web pages in web mode too, in the server's sandboxed Chromium ([87ee82c](https://github.com/frostlogic-ab/oIDE/commit/87ee82cab313d1dbb0c041e60dbebfa31209216f))
* **research:** research agents read web pages word for word ([d954963](https://github.com/frostlogic-ab/oIDE/commit/d954963d74ba6524663c264fc8b4a6a432d79785))
* **research:** the page reader says where a page's main part starts ([3ec80a3](https://github.com/frostlogic-ab/oIDE/commit/3ec80a3944bdcaac7e4bb9f8afbe1bd177ac4710))
* **vault:** a board's planning agent can run a command on a server with an SSH key from the Vault ([fd8929f](https://github.com/frostlogic-ab/oIDE/commit/fd8929ff08ea3a85895ebb98f0c5775cd2144c16))
* **vault:** a board's planning agent can use tokens, logins and files from the Vault ([0617ab8](https://github.com/frostlogic-ab/oIDE/commit/0617ab84b1defa3c3473784293e5ef4145831cbf))
* **vault:** research agents can use the Vault and its SSH keys ([5288dbc](https://github.com/frostlogic-ab/oIDE/commit/5288dbc754f51862867199ac4479fc8155a6de53))


### Fixed

* **autopilot:** readiness names the reviewer CLI that was found, not one that is not installed ([4a9257c](https://github.com/frostlogic-ab/oIDE/commit/4a9257c3160ae32e70ff0cdc6acccb469acd583e))
* **research:** a web page built to be costly can no longer hold up oIDE ([580101c](https://github.com/frostlogic-ab/oIDE/commit/580101c64d3b24c042e5c30b30beacea959eeae6))
* **research:** tell research agents how to read a page when Claude Code gives them no WebFetch ([1b9c20d](https://github.com/frostlogic-ab/oIDE/commit/1b9c20d69e837ce4ecaed2e5328ed85e2d9c71f8))
* **research:** web pages no longer reach an agent that has a shell or the Vault ([8c2c6ef](https://github.com/frostlogic-ab/oIDE/commit/8c2c6ef1f83e35dd34388ab09112f317021202e4))
* **setup:** remember Skip setup when it is pressed before setup's screen has loaded ([f69d0b1](https://github.com/frostlogic-ab/oIDE/commit/f69d0b10b41569db5df109088c345d4b5c1d23fa))
* **spawn:** a goal typed before the first project is added keeps its text and takes that project ([d70fb21](https://github.com/frostlogic-ab/oIDE/commit/d70fb219e26d0a1efd1e1c33296c2a51ca5e000c))
* **vault:** Artifacts keeps its needs-you mark for an agent that ended its turn without the Vault's answer, and the Vault opens such an agent on its artifact ([6dddb1f](https://github.com/frostlogic-ab/oIDE/commit/6dddb1f543b02ec5a8c529517ba798a80e935e2e))
* **vault:** show the whole server command before a planning agent's vault_ssh is allowed ([ee2ddde](https://github.com/frostlogic-ab/oIDE/commit/ee2dddee658d809581338d46c8eee13d8b28c7fb))
* **voice:** voice pills stand above setup's Back and Continue bar ([52b260a](https://github.com/frostlogic-ab/oIDE/commit/52b260a9b24d14434685128999aa9f3c40591848))
* **web:** the connection banner stands above a screen's lower bar ([90b0a09](https://github.com/frostlogic-ab/oIDE/commit/90b0a095c156ba39267d719f2e33bc7eecc25025))

## [1.17.0](https://github.com/frostlogic-ab/oIDE/compare/v1.16.0...v1.17.0) (2026-12-30)


### Added

* **autopilot:** go from readiness to the project's setup list, and back to the board ([a62ca09](https://github.com/frostlogic-ab/oIDE/commit/a62ca09bf46e35a281ee39c3ef4e3ca9e69a993e))
* **autopilot:** open Autopilot readiness when voice or the Autopilot screen switches it on with something missing ([947df9e](https://github.com/frostlogic-ab/oIDE/commit/947df9e7283656453a6a5ae3c02fb1b4c1d76216))
* **orchestrator:** answer "set up oIDE", "what is left to set up" and "make this project ready for Autopilot" ([e0cf3ad](https://github.com/frostlogic-ab/oIDE/commit/e0cf3ad12db20dbd8790906045d303f8eb8edc14))
* **orchestrator:** the orchestrator starts and answers before there is a project ([c091755](https://github.com/frostlogic-ab/oIDE/commit/c091755a07ee6dd8f5785b872b5f063fd859839e))
* **projects:** open a project's setup list after it is added, with a way back ([19a41a2](https://github.com/frostlogic-ab/oIDE/commit/19a41a21bfb1e9024edf78c7ce323696c35aab6a))
* **settings:** ask the trust question when a project is trusted in Settings ([9fbfcd2](https://github.com/frostlogic-ab/oIDE/commit/9fbfcd267eaa5362e82a622f9f6a65a70a7a5b65))
* **settings:** find setup in Settings, with what is done and what is left ([8380685](https://github.com/frostlogic-ab/oIDE/commit/8380685eee7b333edf6633ffd0d3807ebd177ea9))
* **settings:** show what a project still needs before Autopilot, on top of its settings ([c47e95d](https://github.com/frostlogic-ab/oIDE/commit/c47e95dc728bb3e944c03b8d87b4cc5426ce584a))
* **setup:** add the first project on setup's page, and keep a clone going when you leave it ([f7c08d8](https://github.com/frostlogic-ab/oIDE/commit/f7c08d8b4d9692ae28530496ca4cb63f2562af53))
* **setup:** add the setup screen with its step list, Skip and Back ([541e245](https://github.com/frostlogic-ab/oIDE/commit/541e2459ac65b64558f57413bef159093b51c85d))
* **setup:** ask how you work in the first step of setup ([cdba54d](https://github.com/frostlogic-ab/oIDE/commit/cdba54d0f45b3294ed33ef6b1c0e89f6650fad1e))
* **setup:** end setup with what works now and what to say first ([5f3286a](https://github.com/frostlogic-ab/oIDE/commit/5f3286a706471b57791607f2b59abfb6d9bfbfe2))
* **setup:** explain the Vault in setup, and create or unlock it there ([24019fb](https://github.com/frostlogic-ab/oIDE/commit/24019fb28925d5da193918976e38ed01bcc34033))
* **setup:** fill in the board's title when a project's setup list creates its board ([3c34f3b](https://github.com/frostlogic-ab/oIDE/commit/3c34f3b714e9a9b322590418cf4c7b80dc92fb7a))
* **setup:** find unfinished setup in the status bar and the command bar ([1e7865b](https://github.com/frostlogic-ab/oIDE/commit/1e7865bf7896fbb962bd76cf8718ffb7ca1d59b7))
* **setup:** open setup by itself on the very first start, before the privacy question ([184ddda](https://github.com/frostlogic-ab/oIDE/commit/184ddda38ac4f0456ae52278f1824e1c3013cfcc))
* **setup:** show agent CLIs, accounts, git and gh on one page in setup ([e95f046](https://github.com/frostlogic-ab/oIDE/commit/e95f0467605fa6928797b0a8dbcf0f6066bb2f67))
* **setup:** suggest settings that fit how you work, with one button to use them all ([ae183f6](https://github.com/frostlogic-ab/oIDE/commit/ae183f666a627fb7185369100882207fe9ab0ed0))
* **setup:** switch on the orchestrator and voice with one button in setup's Voice step ([38951aa](https://github.com/frostlogic-ab/oIDE/commit/38951aadc26ea6c2c7be3ed1856afd62bd48d650))
* **setup:** talk to the orchestrator on the Voice step once voice is ready ([234ecab](https://github.com/frostlogic-ab/oIDE/commit/234ecab8652df0339a1ce23e47946ef4ea2e42cb))


### Fixed

* **agents:** a message sent to a queued agent is kept when oIDE restarts ([cb93646](https://github.com/frostlogic-ab/oIDE/commit/cb936466594d5312930db0375799130afbaa2e20))
* **agents:** diff counts follow files you edit in an agent's worktree ([e8dbbc0](https://github.com/frostlogic-ab/oIDE/commit/e8dbbc026d305215464612bbe92f6271b01bbfb4))
* **agents:** keep the files attached to a goal when oIDE restarts before the agent starts ([09ea836](https://github.com/frostlogic-ab/oIDE/commit/09ea836bb5b3731d43054073637775dfbf73a74a))
* **agents:** let a Codex or Antigravity agent that never started be resumed after an unarchive ([1027c51](https://github.com/frostlogic-ab/oIDE/commit/1027c51e532a3a8c4d1c07daafad453554f836c3))
* **agents:** start an agent that never ran with its goal after a restart or an unarchive ([2ffd7c9](https://github.com/frostlogic-ab/oIDE/commit/2ffd7c92e0620afcd65e37664447f99c7c226935))
* **artifacts:** comparing versions on a phone has 16px text, so an iPhone does not zoom the page on a tap ([1f1bc44](https://github.com/frostlogic-ab/oIDE/commit/1f1bc44ada2125e64d1e412193b85c2d09bbae9f))
* **autopilot:** say "Has a question" on the line for an agent that asked one ([63c9342](https://github.com/frostlogic-ab/oIDE/commit/63c934280a9c04c8bc7c2c2b7985a343fdc11cc2))
* **checks:** Cancel in "Run these checks on agents' work?" no longer shows an error ([39bebac](https://github.com/frostlogic-ab/oIDE/commit/39bebac8eb7428f7c0d1423471f3bf08f91ca92b))
* **focus:** mark the tool line Auto mode blocked also when only the agent's summary names it ([717e7cd](https://github.com/frostlogic-ab/oIDE/commit/717e7cd4fcd10fdfd66621ac8c765a43f61cd101))
* **landing:** always ask before "And push main" takes effect ([cbb0c24](https://github.com/frostlogic-ab/oIDE/commit/cbb0c24501dba58ef69ecc6c6612f1449e089fdd))
* **line:** on a phone the answer cards start at the first one until you swipe ([5e8c2aa](https://github.com/frostlogic-ab/oIDE/commit/5e8c2aad1a02a0ddf3039835fd1f6fa6479d857e))
* notes, toasts and errors say "the Agents screen" instead of "the Wall" ([6471dd8](https://github.com/frostlogic-ab/oIDE/commit/6471dd8f201017ccc1d66b8ac4c806597e860d0d))
* **orchestrator:** an interruption no longer shows as your words in the thread ([ea00f54](https://github.com/frostlogic-ab/oIDE/commit/ea00f54cb7fd6b3e19075a0344595a2ba06ccf7a))
* **orchestrator:** the microphone offers no second download while the panel shows "Set up voice" ([332f317](https://github.com/frostlogic-ab/oIDE/commit/332f317774f90fc7a61d2a4a2e0e7d4b67be0c5b))
* **packaging:** give arm64 and Intel Mac installers a working terminal, file watcher and voice ([6197f25](https://github.com/frostlogic-ab/oIDE/commit/6197f25ddbfceff21c1a36e9c6db7fa7aaa839ef))
* **settings:** keep the keyboard in a dialog opened right after a link to a setting ([620f1fd](https://github.com/frostlogic-ab/oIDE/commit/620f1fd95724312d5959c9f9f0efafb6f17fd48b))
* **setup:** bring setup closer to its design and readable for everyone ([1b2af13](https://github.com/frostlogic-ab/oIDE/commit/1b2af13d5784b944b147a1bca9c1e0655a18c8da))
* **setup:** find a git or gh installed while oIDE runs with Check again ([e72b656](https://github.com/frostlogic-ab/oIDE/commit/e72b656e6d358090823e966a6c13d3aaad017657))
* **setup:** show Claude accounts in setup only while Claude is one of your subscriptions ([df807e1](https://github.com/frostlogic-ab/oIDE/commit/df807e18e1c483952994a7b19d32bb2a77f199bb))
* **setup:** start the orchestrator on another CLI from the Voice step ([5ce7cba](https://github.com/frostlogic-ab/oIDE/commit/5ce7cba77fdaa73861a685928fb9a2f1ccedb55c))
* **vault:** keep showing an agent as waiting for the Vault after oIDE restarts ([09b9ca3](https://github.com/frostlogic-ab/oIDE/commit/09b9ca36a4537361ef30c1dd7e9f91ecf23b3d9e))
* **vault:** tell of each Vault request once when an agent has two ([b81c905](https://github.com/frostlogic-ab/oIDE/commit/b81c905786da672b544f4984575ed9285c757d78))
* **watcher:** oIDE no longer freezes when the file watcher hangs, on desktop and web ([a7c9d1d](https://github.com/frostlogic-ab/oIDE/commit/a7c9d1daf2483a00c62c56b682b237bdcd8fbb72))

## [1.16.0](https://github.com/frostlogic-ab/oIDE/compare/v1.15.0...v1.16.0) (2026-12-28)


### Added

* **phone:** a phone turned on its side gets the phone layout ([cd86db8](https://github.com/frostlogic-ab/oIDE/commit/cd86db8ba1fbb5ea0394eb8fb7c7724bd8e825e9))
* **vault:** get an alert on your phone when the Vault of a server is locked or an agent asks for an entry ([8ce9fca](https://github.com/frostlogic-ab/oIDE/commit/8ce9fca77715628e32c97b02a26c3791d8f704c7))
* **vault:** keep tokens, logins, SSH keys and small files in an encrypted Vault that agents can use only when you allow it ([8ce9fca](https://github.com/frostlogic-ab/oIDE/commit/8ce9fca77715628e32c97b02a26c3791d8f704c7))
* **vault:** move the API keys of your own models into the Vault ([8ce9fca](https://github.com/frostlogic-ab/oIDE/commit/8ce9fca77715628e32c97b02a26c3791d8f704c7))
* **vault:** remove a Vault you cannot open, from its locked screen ([8ce9fca](https://github.com/frostlogic-ab/oIDE/commit/8ce9fca77715628e32c97b02a26c3791d8f704c7))
* **vault:** the tokens of your MCP servers can move into the vault ([a330ea6](https://github.com/frostlogic-ab/oIDE/commit/a330ea6909579aad39308b5d7b8593048aff6466))


### Fixed

* **agents:** write Conventional Commits where the project uses them ([5993a39](https://github.com/frostlogic-ab/oIDE/commit/5993a39466e3d3325f692b0426568fc90ba70c13))
* **artifacts:** on a phone, a design's On cards strip is one 44px button ([e78370c](https://github.com/frostlogic-ab/oIDE/commit/e78370cdb3306440e4c46b378efccbc0e820ba1c))
* **artifacts:** on a phone, show fewer rows of controls above the artifacts and above an open one ([8ce9fca](https://github.com/frostlogic-ab/oIDE/commit/8ce9fca77715628e32c97b02a26c3791d8f704c7))
* **artifacts:** stop an iPhone from zooming the page when you edit an artifact's source ([8ce9fca](https://github.com/frostlogic-ab/oIDE/commit/8ce9fca77715628e32c97b02a26c3791d8f704c7))
* **board:** Esc in a card's title puts the old title back and saves nothing ([4bc984c](https://github.com/frostlogic-ab/oIDE/commit/4bc984c2bcb58b0e6435074e10069b1020e8141b))
* **boards:** on a phone, show a card's description right after its properties ([8ce9fca](https://github.com/frostlogic-ab/oIDE/commit/8ce9fca77715628e32c97b02a26c3791d8f704c7))
* **checks:** don't ask you to accept a project's checks while you are saving them ([8ce9fca](https://github.com/frostlogic-ab/oIDE/commit/8ce9fca77715628e32c97b02a26c3791d8f704c7))
* **desktop:** the Back timer does nothing once the page is gone ([32bbfbd](https://github.com/frostlogic-ab/oIDE/commit/32bbfbd21359a241d70087d2014286cd5ff3f5c3))
* **dialogs:** give the focus back when a dialog with a focused field closes ([8ce9fca](https://github.com/frostlogic-ab/oIDE/commit/8ce9fca77715628e32c97b02a26c3791d8f704c7))
* **files:** on a phone, show whole project names and leave room for search results ([8ce9fca](https://github.com/frostlogic-ab/oIDE/commit/8ce9fca77715628e32c97b02a26c3791d8f704c7))
* **focus:** on a phone, show the whole branch name in the Inspector's Details and keep the text in view during Find ([8ce9fca](https://github.com/frostlogic-ab/oIDE/commit/8ce9fca77715628e32c97b02a26c3791d8f704c7))
* **git:** cancel a clone while the git server does not answer ([33b4bdf](https://github.com/frostlogic-ab/oIDE/commit/33b4bdfb436821a81ae63b6e4d6b8f5b905bd40d))
* **line:** the answer strip also says what waits on no card while it shows cards ([f446d8e](https://github.com/frostlogic-ab/oIDE/commit/f446d8ece211ffcf569d2b56fe56225d6b35d349))
* **marketplace:** a token that expires at this moment counts as expired ([11935b3](https://github.com/frostlogic-ab/oIDE/commit/11935b3556828fbac62a1ac3e38dc0f422c553de))
* **marketplace:** agents no longer lose the sign-in to an MCP server when several renew it at once ([614d416](https://github.com/frostlogic-ab/oIDE/commit/614d416a93d214560ed7aa049043be9acbaa3748))
* **orchestrator:** offer one voice download at a time ([8ce9fca](https://github.com/frostlogic-ab/oIDE/commit/8ce9fca77715628e32c97b02a26c3791d8f704c7))
* **scripts:** do not offer npm init's placeholder "test" script ([19f03cb](https://github.com/frostlogic-ab/oIDE/commit/19f03cbae505a640b2b1d43ed29795645968d805))
* **settings:** keep the search field 34px high in a low window ([94cd1cb](https://github.com/frostlogic-ab/oIDE/commit/94cd1cb6609dd0cf67a57fa7b4a1c80d521470f1))
* **sketch:** a new sketch opens with the pen by touch, and its toolbar fits a phone ([beb4575](https://github.com/frostlogic-ab/oIDE/commit/beb45756ff4c26e8a56c24c3a1891c04de4afbfc))
* **terminal:** scroll back in a terminal with a finger ([8ce9fca](https://github.com/frostlogic-ab/oIDE/commit/8ce9fca77715628e32c97b02a26c3791d8f704c7))
* **wall:** on a phone, keep a new agent in view after Spawn ([8ce9fca](https://github.com/frostlogic-ab/oIDE/commit/8ce9fca77715628e32c97b02a26c3791d8f704c7))
* **wall:** say that an agent has a question instead of needing permission, and correct other words on Agents and Review ([8ce9fca](https://github.com/frostlogic-ab/oIDE/commit/8ce9fca77715628e32c97b02a26c3791d8f704c7))
* **wall:** the banner for checks nobody accepted is two lines on a phone ([79137d4](https://github.com/frostlogic-ab/oIDE/commit/79137d4bbda5fcb3821bc06219f40d92aaddba8b))
* **web:** give the folder picker its padding on a wide window ([8ce9fca](https://github.com/frostlogic-ab/oIDE/commit/8ce9fca77715628e32c97b02a26c3791d8f704c7))

## [1.15.0](https://github.com/frostlogic-ab/oIDE/compare/v1.14.0...v1.15.0) (2026-12-28)


### Added

* **artifacts:** New board… and Create a board… lead to the first board ([ec1e271](https://github.com/frostlogic-ab/oIDE/commit/ec1e2712ff7334c051c079e796ded1f4721276ed))
* **boards:** approve waiting cards from the card menu and the Autopilot line ([be33c96](https://github.com/frostlogic-ab/oIDE/commit/be33c96772fe6abc4246a2a65855ad0793150d43))
* **boards:** show what changed since you approved a card ([3c5a00b](https://github.com/frostlogic-ab/oIDE/commit/3c5a00b284a4445ba1461095de1acc7a8c9f6dca))
* **orchestrator:** go on in the background when the person clicks or types ([7c22f33](https://github.com/frostlogic-ab/oIDE/commit/7c22f33294fa5d56d076955f67474e95384aad47))
* **orchestrator:** say why a step failed, with a link to fix it ([7d127c8](https://github.com/frostlogic-ab/oIDE/commit/7d127c8866f8030151dc06eb919284da6430f8ce))
* **review:** warn before merging work that isn't Verified ([8e6d720](https://github.com/frostlogic-ab/oIDE/commit/8e6d7205dab18c030e52d2ac2b7e16918658d8e0))
* **wall:** add Deny to the permission cards on the Line ([51d8295](https://github.com/frostlogic-ab/oIDE/commit/51d829500c0f1b1d16cbca71917ae9b42283a98c))
* **wall:** run held agents' checks again from the line alarm banner ([b314e9a](https://github.com/frostlogic-ab/oIDE/commit/b314e9a0a8f17340483ebcd07d2af18dc193c8f1))


### Fixed

* **agents:** Resume starts a turn for an agent its plan limit stopped ([1936f74](https://github.com/frostlogic-ab/oIDE/commit/1936f745a6006d750c6766284c58fc47b7d8c3fb))
* **autopilot:** don't call accounts ready when none can start an agent ([a8b1189](https://github.com/frostlogic-ab/oIDE/commit/a8b118961ea6e2c99939d0cf8d5eb4b60b142d91))
* **orchestrator:** no export dialog over the person's work once they have the window ([7f042c1](https://github.com/frostlogic-ab/oIDE/commit/7f042c15c69f50dc6d94ada302b480ffa0359626))
* **projects:** say git is not installed when that is the problem ([0911ef3](https://github.com/frostlogic-ab/oIDE/commit/0911ef3eaee09a4760307b258acc35f4691232e3))
* **status bar:** say Connected only once the sign-in is confirmed ([7742bf8](https://github.com/frostlogic-ab/oIDE/commit/7742bf83901a3976bac65af5465a47fb2b46709a))
* **wall:** count work whose pull request is missing or stuck as waiting ([4e5b8c2](https://github.com/frostlogic-ab/oIDE/commit/4e5b8c2b38240c7a6370b8070a2d2ec11d2c93a3))
* **wall:** don't ask for a review of work oIDE will land itself ([dffca0f](https://github.com/frostlogic-ab/oIDE/commit/dffca0f900c36fed90446a58f4d5dee24c73406a))
* **wall:** show agents stopped by a plan limit as waiting on the Line ([84fdfaf](https://github.com/frostlogic-ab/oIDE/commit/84fdfafda98d75d7460f060ec99a2ae4f100944f))
* **wall:** show the whole command before it can be allowed ([96827ff](https://github.com/frostlogic-ab/oIDE/commit/96827ff8518f0e627979223032017a9c024188eb))
* **wall:** stop calling a finished turn a question on the Line ([7766113](https://github.com/frostlogic-ab/oIDE/commit/7766113d8299dc7a5178b287e89dcef91e5e3eff))

## [1.14.0](https://github.com/frostlogic-ab/oIDE/compare/v1.13.0...v1.14.0) (2026-12-27)


### Added

* **focus:** group the agent list by what needs you and by step ([fdcf80d](https://github.com/frostlogic-ab/oIDE/commit/fdcf80d92bacb9e54aba1f87f513d9df4cf1115f))
* **focus:** turn the inspector's Plan tab into a Details overview ([84ced21](https://github.com/frostlogic-ab/oIDE/commit/84ced21e51362a5337bcff2eda95d1f4ea2a0d42))
* **wall:** add the Line as a view of the Agents screen ([c7b64e7](https://github.com/frostlogic-ab/oIDE/commit/c7b64e799bf4c31c68a16d3fa725f7b4ccfc47c3))
* **wall:** draw the river above the line, with status chips that light up agents ([4a6ede2](https://github.com/frostlogic-ab/oIDE/commit/4a6ede22363037fc949162fd35e22289e520321a))
* **wall:** map every agent to a step and a mark on the line ([415c0a8](https://github.com/frostlogic-ab/oIDE/commit/415c0a8f2e1dcc7aa578152525ae8135e231db3b))
* **wall:** show what landed today and how long each step takes on the Line ([fc17c64](https://github.com/frostlogic-ab/oIDE/commit/fc17c64129b80014ce36fec18f5b2e26a1a95800))
* **web:** drive the tab the person asked in; docs for drive mode in the browser ([38e829c](https://github.com/frostlogic-ab/oIDE/commit/38e829c905845fdb50618bd8d8d7ec4d8e03de6f))
* **web:** know which browser tabs are connected and which one was used last ([0d1f1a4](https://github.com/frostlogic-ab/oIDE/commit/0d1f1a4fb3e0e9ede59e38deabc0ad80917cab7d))
* **web:** run the orchestrator in web mode, by typing ([a1847a3](https://github.com/frostlogic-ab/oIDE/commit/a1847a3a505462af1c688f3d7c11d041b17d1561))
* **web:** run the speech and voice helpers in Node child processes ([52e4228](https://github.com/frostlogic-ab/oIDE/commit/52e4228d394a5575c4f4ff3b9fc3135a0511334b))
* **web:** speak the orchestrator's replies in the browser ([5ca7b7e](https://github.com/frostlogic-ab/oIDE/commit/5ca7b7e9c261acd8ff3f0f75c0cde2d620754747))
* **web:** the orchestrator drives one browser tab ([14ed6d9](https://github.com/frostlogic-ab/oIDE/commit/14ed6d9dc8c0f24e10ba5043c0f7e5bd2e283f0f))


### Fixed

* **git:** notice a gh sign-in without a restart ([296e775](https://github.com/frostlogic-ab/oIDE/commit/296e77539da9c4d9f5a2ecde7a7fff07943c1e70))
* **git:** show Open PR again after a gh sign-in, and keep a good yes ([dce77a7](https://github.com/frostlogic-ab/oIDE/commit/dce77a7c7db8804102562aa62be664b40b59c4fa))
* **voice:** check for a stop again after a line got its tab ([736cc5b](https://github.com/frostlogic-ab/oIDE/commit/736cc5b50c5a7b52f7ee35b62a8b71c052060efc))
* **wall:** keep the whole Tiles header visible with three views in the switch ([7ed594b](https://github.com/frostlogic-ab/oIDE/commit/7ed594be0c7886a0d30bf0f9e6be15f939b8cb01))
* **web:** a drive goes to the tab its request was asked in ([31d55cd](https://github.com/frostlogic-ab/oIDE/commit/31d55cd85101d6cb67a0e1b71f6f933010384e3a))

## [1.13.0](https://github.com/frostlogic-ab/oIDE/compare/v1.12.0...v1.13.0) (2026-12-25)


### Added

* **site:** five nav links, new footer links and a header that fits small screens ([b3e968b](https://github.com/frostlogic-ab/oIDE/commit/b3e968b97dabd67cda83723d7e8079347d1a4412))
* **site:** make "Orchestrate with voice" the hero and move the film to #tour ([d66b341](https://github.com/frostlogic-ab/oIDE/commit/d66b341624c5ac33c443cb5c4967155910b0d696))
* **site:** remove the Developer Cowork section and seven feature blocks ([0668216](https://github.com/frostlogic-ab/oIDE/commit/06682169a8c8f97d86e846d74730e794b72c3252))
* **spannercg:** ask agents to start with SpannerCG, at the top of the system prompt ([c3c1408](https://github.com/frostlogic-ab/oIDE/commit/c3c14089f85f8c77f437aa62bfa9fea6396066be))
* **spannercg:** load its tools from the start instead of deferring them ([220ad28](https://github.com/frostlogic-ab/oIDE/commit/220ad288a746d8c26ea07644e77345397e230747))


### Fixed

* **site:** open the hero download menu rightwards so it is never clipped ([1828d6b](https://github.com/frostlogic-ab/oIDE/commit/1828d6b3e8f7d33b0db82ddb1d3e365036da69bd))
* **spannercg:** no error or cloud offer for people who use it only locally ([2501d8c](https://github.com/frostlogic-ab/oIDE/commit/2501d8cf2103840c9332c30b8f646acaeba35c39))

## [1.12.0](https://github.com/frostlogic-ab/oIDE/compare/v1.11.0...v1.12.0) (2026-12-23)


### Added

* **artifacts:** give every artifact type its own icon badge in the grid ([c57cb3b](https://github.com/frostlogic-ab/oIDE/commit/c57cb3b6a6a609c50c88c866249f1688f0f9edd5))
* **autopilot:** record why each approved card waits before dispatch ([063368e](https://github.com/frostlogic-ab/oIDE/commit/063368e2455e73e52b7aa8d71e2870c2900d0835))
* **autopilot:** triage starts on the account pool's pick ([498e328](https://github.com/frostlogic-ab/oIDE/commit/498e3282995e9e1a4b25efc1d9f137e3ecf9a28f))
* **extensions:** let host code ask the person in a native dialog ([2485844](https://github.com/frostlogic-ab/oIDE/commit/248584441031d6900018d0cd64f9269a1f75ab8f))
* **orchestrator:** keep days of conversation in one thread with a small context ([d21c835](https://github.com/frostlogic-ab/oIDE/commit/d21c835fc627bc4e9bb2a8839fd946c0f7bf2e2c))
* **orchestrator:** the circle moves with its voice while it speaks ([1a6d6f7](https://github.com/frostlogic-ab/oIDE/commit/1a6d6f734dce04e1bfa4aeb331ae26f12a5f6c9a))
* **orchestrator:** the top bar button is an animated circle ([e700c2d](https://github.com/frostlogic-ab/oIDE/commit/e700c2d3970fab5d94237ec0535b4132ebcc22f9))
* **spannercg:** give agents a code index of a project, set up, kept current and removed from oIDE's window ([4c355fb](https://github.com/frostlogic-ab/oIDE/commit/4c355fb3c57111e718014cc715e79865ce59c659))
* **voice:** choose how long a pause may last before a tapped request is sent ([0faa36b](https://github.com/frostlogic-ab/oIDE/commit/0faa36b6b5a2929d607919d146beff03f3cbfaaf))


### Fixed

* **agents:** deliver a message sent while an agent's launch is ending ([542db85](https://github.com/frostlogic-ab/oIDE/commit/542db85568450211f11cd8d27312dcff0dffc16e))
* **agents:** start an agent again for a message sent after Stop, during its launch ([9dfe200](https://github.com/frostlogic-ab/oIDE/commit/9dfe20040fd97e319c0026af74901df0495350d6))
* **autopilot:** move a rate-limited triage round to a free account ([f6f1f20](https://github.com/frostlogic-ab/oIDE/commit/f6f1f2000015c5df13d2b9717f8b4447813e0b03))
* **extensions:** keep a status's text readable beside its buttons ([fab3f44](https://github.com/frostlogic-ab/oIDE/commit/fab3f444ad542cda9708f983c534c0301e39e677))
* **voice:** end a spoken line in the window when it fails past its first sentence ([8899cd0](https://github.com/frostlogic-ab/oIDE/commit/8899cd0d28d2711fd602ad8a4fd7421a823ed7e9))
* **voice:** keep the microphone icon at full size in the speech model offer ([e61d385](https://github.com/frostlogic-ab/oIDE/commit/e61d385921d77d052ae86f34e48732c267218d02))
* **voice:** listen for the request after a bare "Hey oIDE" and a pause ([da99f02](https://github.com/frostlogic-ab/oIDE/commit/da99f026adef3fd2790a42fa72e380fe03c90cd4))
* **voice:** start the wake word at launch when settings load before the model status ([f943163](https://github.com/frostlogic-ab/oIDE/commit/f9431631acffe2a8aad742b6b11c2ecf50f6f32d))

## [1.11.0](https://github.com/frostlogic-ab/oIDE/compare/v1.10.0...v1.11.0) (2026-12-22)


### Added

* **agents:** say so when a permission prompt expires, and let the CLI wait longer ([da8c51c](https://github.com/frostlogic-ab/oIDE/commit/da8c51c80472f2f95704029383fc1b41a677c4e8))
* **orchestrator:** add a setting that skips its permission prompts and countdowns ([a790f5b](https://github.com/frostlogic-ab/oIDE/commit/a790f5b5dfdefd26537de2c31370694b87fec10e))
* **orchestrator:** pre-allow its everyday oIDE tools ([85728ac](https://github.com/frostlogic-ab/oIDE/commit/85728aca07f3de0f6e7eb3ca216ec8ec672ed9ed))
* **orchestrator:** show its own permission prompts in its panel, with Allow and Deny ([355cf63](https://github.com/frostlogic-ab/oIDE/commit/355cf63bd07d0e6936f09c3d1fed40814151b7d0))
* **voice:** check spoken languages against real recordings, with an optional token limit per language ([13c1cf3](https://github.com/frostlogic-ab/oIDE/commit/13c1cf35cf46664757fb3c01a8f2c4bb36c7b709))
* **voice:** choose the spoken language, English by default ([a09e60c](https://github.com/frostlogic-ab/oIDE/commit/a09e60cd3a94d3887919376c2efea37767fd8c19))


### Fixed

* **artifacts:** make Answer on a research record go to the question ([f1e6543](https://github.com/frostlogic-ab/oIDE/commit/f1e65432425c55b8722352535536faa668c31906))
* **orchestrator:** hide the voice setup offer while a prompt waits in the panel ([33ac4c1](https://github.com/frostlogic-ab/oIDE/commit/33ac4c1e4dee8e8047f1df188e6f132f97f02b14))
* **voice:** ask Kokoro for a copied audio buffer so local speech works in Electron ([621ce68](https://github.com/frostlogic-ab/oIDE/commit/621ce68d4c28db22e8d854e41b72214e508d3c0a))
* **voice:** decode every utterance in English instead of guessing the language ([9f251de](https://github.com/frostlogic-ab/oIDE/commit/9f251dea5a01632cb247a20621f8f43c823b3aaa))
* **voice:** make a short piece of audio before voice setup says it is ready ([483b358](https://github.com/frostlogic-ab/oIDE/commit/483b358af71a4fd200553452cbd1bbb987bd7fbb))
* **voice:** say once, in plain words, that the voice cannot speak ([e767bca](https://github.com/frostlogic-ab/oIDE/commit/e767bca5558de27e63fd8711613eaf64bf57785e))

## [1.10.0](https://github.com/frostlogic-ab/oIDE/compare/v1.9.0...v1.10.0) (2026-12-21)


### Added

* **agent-core:** planning agents may hand reading to built-in subagents ([00b6dbf](https://github.com/frostlogic-ab/oIDE/commit/00b6dbf051ba3f01a9e188012aacee89ab213e56))
* **agent-core:** tell every artifact agent it may delegate research to subagents, and that the lead writes the artifact ([36bd539](https://github.com/frostlogic-ab/oIDE/commit/36bd53918bb08f4b5a54f46a5353431f3ca04017))
* **agent-core:** ToolUseOrigins tells a subagent's tool call from the lead's ([a635e84](https://github.com/frostlogic-ab/oIDE/commit/a635e848fe67a213de9f25de4cc5e4ad142f1936))
* **autopilot:** Autopilot screen in the rail, the line drawn as a graph ([22725ce](https://github.com/frostlogic-ab/oIDE/commit/22725ce0746a3d3d68960006f75c56deb48ca23f))
* **autopilot:** serve past Autopilot runs per line stage (autopilot.runs) ([5c77232](https://github.com/frostlogic-ab/oIDE/commit/5c77232856f0a38f7f70438e012f64b91cf94a86))
* **flow:** record which gate step sent the work back (sent_back flow event) ([37f906b](https://github.com/frostlogic-ab/oIDE/commit/37f906bff6912eadcbd0b954a42d0b6e42cfdba0))
* main refuses a board_update made by a planning agent's subagent ([d003735](https://github.com/frostlogic-ab/oIDE/commit/d0037356f728340054222d040d40dd37066bbc9c))
* **orchestrator:** ADR 0056, the orchestrator agent kind, its contract and settings schema ([709c9b8](https://github.com/frostlogic-ab/oIDE/commit/709c9b845ea95f772fcb404ab2613d8222972a81))
* **protocol:** define the Autopilot line as a graph model ([fbf9bb6](https://github.com/frostlogic-ab/oIDE/commit/fbf9bb6f6feb3fd98899e37fb1c50263bd8122a7))
* **protocol:** research mode contract, ADR 0056 and wiki ([0926b62](https://github.com/frostlogic-ab/oIDE/commit/0926b6292173c1a81ed08e15d4e7c6ff00d42360))
* **store,protocol:** Autopilot triage record on an approval, boardTriage spec, triage setting and hold reason ([0575ced](https://github.com/frostlogic-ab/oIDE/commit/0575ced08afc58942f0aa38142411cd50ccd251a))


### Fixed

* **artifacts:** artifact agents keep the project's model strategy when the panel picks a lead ([ac75f88](https://github.com/frostlogic-ab/oIDE/commit/ac75f881f504f4aebd17d596238418b3fee72205))
* **artifacts:** new-agent composer puts its tools on a row under the prompt ([ccb5e1b](https://github.com/frostlogic-ab/oIDE/commit/ccb5e1b3ed5245132fc3d4447dfc2b4adf1aab10))
* **autopilot:** edges in a token Tailwind emits; ?screen=autopilot for dev screenshots ([303a827](https://github.com/frostlogic-ab/oIDE/commit/303a827ae9b8902c8d69e256e64423d6a1cd1fac))
* **autopilot:** LineAgent takes a partial spec (tests typecheck) ([dd7147e](https://github.com/frostlogic-ab/oIDE/commit/dd7147eab163e20d1583172be696d893ea9e846c))
* **orchestrator:** countdown for a boardApply batch that approves a card ([bd11e9f](https://github.com/frostlogic-ab/oIDE/commit/bd11e9fdcb10a64b5c78f0bd7cc18a3b2140497f))
* **spannercg:** make the PATH lookup testable on Linux and macOS ([c740ab2](https://github.com/frostlogic-ab/oIDE/commit/c740ab2f4f61689f2cf6fb23b06d6675dc74664d))
* **voice:** push-to-talk keys no longer throw on real KeyboardEvents ([130b312](https://github.com/frostlogic-ab/oIDE/commit/130b31247cd4678f356dd17b2d1eb0281f1efac0))

## [1.9.0](https://github.com/frostlogic-ab/oIDE/compare/v1.8.0...v1.9.0) (2026-12-15)


### Added

* **agent-core:** recognise Auto mode blocks and keep them on the summary ([a5bbaef](https://github.com/frostlogic-ab/oIDE/commit/a5bbaef9ff4614ab1f8cc00d4fd30272e0b43dd2))
* **agent-core:** stop one background command (stop_task, Codex terminate, agy process tree) ([89c0f42](https://github.com/frostlogic-ab/oIDE/commit/89c0f4268d273f67f05d399fee03cc731389883c))
* **agent-core:** track an agent's background commands in its summary ([a8be4a5](https://github.com/frostlogic-ab/oIDE/commit/a8be4a58e5a99fccba81178771cf736982421f9b))
* **agents:** no pull request draft for builders in a Merge-into-main project ([d5ab201](https://github.com/frostlogic-ab/oIDE/commit/d5ab201ab9d642ebb92a85e6e6a6e6ef434d6913))
* **artifacts:** agents see artifact folders and file what they create ([8c54b95](https://github.com/frostlogic-ab/oIDE/commit/8c54b95c19b40719d08b66f273e7a0c8b7b8b91b))
* **artifacts:** artifact folders ADR, migration, store repo and protocol ([f763f50](https://github.com/frostlogic-ab/oIDE/commit/f763f501dcc1825d279f7ffa015d8b015f1bed13))
* **artifacts:** browse folders with tiles, breadcrumb and New folder ([10981ae](https://github.com/frostlogic-ab/oIDE/commit/10981ae45e967d73e6950878d544420e4a9b12f0))
* **artifacts:** compact composer puts its tools on a row under the prompt ([ddf9fe4](https://github.com/frostlogic-ab/oIDE/commit/ddf9fe42814ed1764e4f79d1f51ed5154f6b05d2))
* **artifacts:** drag artifacts and folders into folders or up to a parent ([9ed9877](https://github.com/frostlogic-ab/oIDE/commit/9ed9877f11ebff173b8ab7200cad921a5960dbd3))
* **artifacts:** folder handlers, telemetry and wiki ([37b3980](https://github.com/frostlogic-ab/oIDE/commit/37b39809147fca1ffedc3c408e8eae839a6b3a7c))
* **artifacts:** right-click a design Canvas frame label or an Assets block for its actions ([796e449](https://github.com/frostlogic-ab/oIDE/commit/796e449842cd3e4ced540f2f9732f9c7b965f188))
* **artifacts:** right-click menus for artifacts, folders and the grid, with Move to folder… ([8d7e78b](https://github.com/frostlogic-ab/oIDE/commit/8d7e78bdaf8a1fd915382771d5ef0e2d5b9c111e))
* **artifacts:** select several artifacts and folders, move or delete them together ([d28a90f](https://github.com/frostlogic-ab/oIDE/commit/d28a90f6b197fabd079504a7b41c4ea784a8bb21))
* **artifacts:** sort the grid and remember the last folder and sort ([f927883](https://github.com/frostlogic-ab/oIDE/commit/f927883174a533292229b31e9df455b6f12140b4))
* **autopilot:** end the pace 10 s after the last start is running ([4cffdff](https://github.com/frostlogic-ab/oIDE/commit/4cffdffe5e1571f0bd9a205b9af38ba856542ff5))
* **autopilot:** keep a running slot free for work in the gate ([788b2ae](https://github.com/frostlogic-ab/oIDE/commit/788b2ae8ebb7cfdbf5474eab601c89f39bc682a1))
* **boards:** right-click a card or a column header for its actions menu ([bd8076a](https://github.com/frostlogic-ab/oIDE/commit/bd8076ab9a4444406ddb9e0181fbd24a79238340))
* **desktop:** agents.stopBackgroundCommand handler, background_command_stopped telemetry, mock and wiki ([dbc82a7](https://github.com/frostlogic-ab/oIDE/commit/dbc82a7453fccf3e327d5d9e8a0309f58366ac1c))
* **desktop:** native Cut / Copy / Paste and link menu on right-click ([1f8fc57](https://github.com/frostlogic-ab/oIDE/commit/1f8fc57814bbd8120bf9df4b467b238055de212b))
* **flow:** record waits for a running slot, review time and waits for an answer ([1555fff](https://github.com/frostlogic-ab/oIDE/commit/1555fff044c4d011119de21bc5fe24862a520022))
* **focus:** elapsed time, timeout and exit code on command tool lines ([0aa1c70](https://github.com/frostlogic-ab/oIDE/commit/0aa1c707d0d8211db642800c3695e310ebc27558))
* **focus:** expanding a tool line shows the full command it ran ([8cdafde](https://github.com/frostlogic-ab/oIDE/commit/8cdafde470faba61f1538fde0ce8b9d21b8e5251))
* **focus:** right-click a transcript tool line or message to copy it or open its file ([5495e41](https://github.com/frostlogic-ab/oIDE/commit/5495e41a9dda43310cbcf7f1630756da251bb0d1))
* **focus:** show what Auto mode blocked, with Retry and ask me ([d3c68e7](https://github.com/frostlogic-ab/oIDE/commit/d3c68e78ae6c049ba888b0be4354283c5dc4ecf9))
* **gate:** a fix round after a check failure reruns only the failed checks ([174d518](https://github.com/frostlogic-ab/oIDE/commit/174d51888fef5d84f9a67e5899361690f987e8e0))
* **gate:** a review after a send-back starts from the earlier findings ([281dfe2](https://github.com/frostlogic-ab/oIDE/commit/281dfe2a66c39553af2ae739f3e5b975a6b66fbc))
* **gate:** builders run the gate's quick checks before they submit ([4fdc9bc](https://github.com/frostlogic-ab/oIDE/commit/4fdc9bcea7b6aeb9d1d329d9d56a558b57d10648))
* **gate:** delta rounds after a review send-back or a conflict round ([3b9e61b](https://github.com/frostlogic-ab/oIDE/commit/3b9e61b258e908c6ca6f75ef1fdad8b753a914a1))
* **gate:** go on at the reviewer's verdict, archive the reviewer right after ([a1d61ad](https://github.com/frostlogic-ab/oIDE/commit/a1d61ad190e106a8419891f0cfea59cd93de44d7))
* **gate:** rerun a machine-failed check run once the machine is quiet ([f2c9736](https://github.com/frostlogic-ab/oIDE/commit/f2c9736e783cb3d91a67a29717866961f3af350e))
* **review:** right-click a changed file for Open in Files, Copy path and Mark as viewed ([7fa477c](https://github.com/frostlogic-ab/oIDE/commit/7fa477cb2aaa8f2d4b6cfe10a331ee5a68580ab7))
* **settings:** edit a check's rerun of failing test files, flag a slow check without one ([ae0b3d0](https://github.com/frostlogic-ab/oIDE/commit/ae0b3d0de7f5ddedd9f5360dbdf68dde3f736e97))
* **source-control:** right-click a worktree row for Review, Focus, copy and folder actions ([8588bdc](https://github.com/frostlogic-ab/oIDE/commit/8588bdcab93cf6b2999afa0a74779f34e8f74376))
* **startup:** log how long each start-up phase takes ([4dc1e22](https://github.com/frostlogic-ab/oIDE/commit/4dc1e22a39cf3d45597d3b64629e9ee612041a24))
* **subagents:** right-click a Wall chip or a Focus subagent row for Open, Stop subagent and Copy name ([d03f657](https://github.com/frostlogic-ab/oIDE/commit/d03f6578e0e96addd001176a5d89f7764030cb5c))
* **ui:** shared useContextMenu hook, with a context_menu_opened event ([eba540f](https://github.com/frostlogic-ab/oIDE/commit/eba540fd3dd6d053998774bdd10c9d7a017f6566))
* **usage:** Per subscription chart of tokens per hour against quota burn per hour ([5fb48ea](https://github.com/frostlogic-ab/oIDE/commit/5fb48ea42f7978ac3fde37bd0495b6257288e0b6))
* **usage:** usage.subscriptions — tokens, cache reads and quota burn per active hour per subscription ([decada7](https://github.com/frostlogic-ab/oIDE/commit/decada72959d483c2354fa4e4c04c004e564189f))
* **wall,focus:** agent menu on sidebar rows, the Focus agent list and Archived rows ([5239da9](https://github.com/frostlogic-ab/oIDE/commit/5239da9cbced14874b3620ae5385f30ff692b37b))
* **wall:** right-click an agent tile for its actions (shared agent menu) ([af90ef2](https://github.com/frostlogic-ab/oIDE/commit/af90ef264e2f1078158999446479a018c875c167))
* **worktrees:** sweep orphaned worktree folders automatically (ADR 0055) ([a77704a](https://github.com/frostlogic-ab/oIDE/commit/a77704a8f52930f7c1591cb79a1f27297ffdfb90))


### Fixed

* **agent-core:** a shell command left running no longer keeps an agent Running after its turn ([36dd1e0](https://github.com/frostlogic-ab/oIDE/commit/36dd1e009166f2e0dbc8b46101946f272820b31f))
* **agents:** clean up the worktree of every archived agent, not only merged ones ([c6aca57](https://github.com/frostlogic-ab/oIDE/commit/c6aca57ba5610661a9e855e2aafb8723d12d1c8b))
* **agents:** name a test file by its path, never a bare name ([f5ad7df](https://github.com/frostlogic-ab/oIDE/commit/f5ad7dfedc72b09eb0a8d6d39dc941115ea7b18d))
* **artifacts:** artifact agents start on the "Default for new agents" account ([fb68335](https://github.com/frostlogic-ab/oIDE/commit/fb68335f9dcadae16d69b3b60aecc4475b7e9e52))
* **artifacts:** reset rename on a folder change in a layout effect, so a late flush cannot end New folder's rename ([2a4b0b0](https://github.com/frostlogic-ab/oIDE/commit/2a4b0b0d57c94989ebf29f13cc4974399dc4d936))
* **artifacts:** Variations counts the others without the variant just used ([3598893](https://github.com/frostlogic-ab/oIDE/commit/3598893a65590f1e64ce669a5fb81557f52fd25d))
* **autopilot:** keep the gate's slot until its reviewer or fix turn is live ([b41990e](https://github.com/frostlogic-ab/oIDE/commit/b41990ed661269eb9e9b2a63faf61abb2a5fd9ef))
* **gate:** type-only carry import and complete fix-round test harness ([6effb01](https://github.com/frostlogic-ab/oIDE/commit/6effb01bfb213e8ba431283a4d46d051a14a4d2f))
* **git:** Combine diverged and Reconcile agents start on the default account for new agents ([8249164](https://github.com/frostlogic-ab/oIDE/commit/82491649de19f9f6bea67b0db6b879dd8b17afcf))
* **protocol:** regenerate oide-checks.schema.json for relatedFiles ([a1fae5f](https://github.com/frostlogic-ab/oIDE/commit/a1fae5fb8793ec720f80491d153b0e64d69ab9a8))
* **review:** a carried check's note goes on its own line; ?checks=carried mock demo ([2a2f571](https://github.com/frostlogic-ab/oIDE/commit/2a2f57127013e78792e8ce5b480210cf3c7e77c0))
* **tests:** fast-first review test holds a1's fast checks until a2 waits ([8ba7f1d](https://github.com/frostlogic-ab/oIDE/commit/8ba7f1d981436ae217cda3ae5866b333e9a1c959))
* **tests:** fast-first review test holds whichever submission's fast checks start first ([442ae9a](https://github.com/frostlogic-ab/oIDE/commit/442ae9a1ea2246f132d54b5af3b0dc308cc21e2d))
* **ui:** useContextMenu lets the menu key bubble; test each surface's telemetry id ([3a6775a](https://github.com/frostlogic-ab/oIDE/commit/3a6775a31db5beac7e584c62117e240abfe5485b))
* **usage:** Per subscription labels in the bar foot, finer axis top, ?screen=usage dev hook ([ada1dee](https://github.com/frostlogic-ab/oIDE/commit/ada1dee74a53539c74222b39e67e36109fb41c34))
* **wall:** a subagent chip's menu remembers a stop it sent ([2a61b6e](https://github.com/frostlogic-ab/oIDE/commit/2a61b6ee393156d31df35841c57e848e39d8d8b2))
* **worktrees:** a cleanup tick never drops the key of an archive in flight ([762d02a](https://github.com/frostlogic-ab/oIDE/commit/762d02ad20f24b11dbdafb23743ccbd6968716fc))
* **worktrees:** a stale decided cleanup key never deletes a folder kept later ([24cee35](https://github.com/frostlogic-ab/oIDE/commit/24cee3587947efce0ea39c7c8555cd5fae836bb7))
* **worktrees:** worktree cleanup never gets lost ([7c05231](https://github.com/frostlogic-ab/oIDE/commit/7c05231bc9943e25d3166e0127f4bab1f1629691))

## [1.8.0](https://github.com/frostlogic-ab/oIDE/compare/v1.7.0...v1.8.0) (2026-12-13)


### Added

* **artifacts:** a video take records its scenes from video/scenes.json ([7bff91f](https://github.com/frostlogic-ab/oIDE/commit/7bff91fd6b5344a602b5e7244401b1d02c263850))
* **desktop:** agents.readImage sends the image an agent Read, from inside its own folder only ([f0d75a5](https://github.com/frostlogic-ab/oIDE/commit/f0d75a5d721fec4a58dd0ec026052f54f43ebe36))
* **focus:** comment on a take at a moment, with its frame, and send the comments to the agent ([2fdbe07](https://github.com/frostlogic-ab/oIDE/commit/2fdbe075248a94d34f4ae6aab57919c23de6674a))
* **focus:** show the image an agent Read under the line; hide the CLI's image note in old transcripts ([5f37807](https://github.com/frostlogic-ab/oIDE/commit/5f37807b1e2324e147cccbdf5a79e0dd2a5d945b))
* **focus:** step through a take scene by scene and comment on each screen ([0b8e46a](https://github.com/frostlogic-ab/oIDE/commit/0b8e46afc15f32e01fbfa2b4663f25f612e583fa))
* **video-export:** play each finished take in the Focus chat ([7bf0b2a](https://github.com/frostlogic-ab/oIDE/commit/7bf0b2afd024665f62deab0f9117888dd7b145bd))
* **video-export:** stream a take's MP4 to the app window on oide-video:// ([27f5179](https://github.com/frostlogic-ab/oIDE/commit/27f51793a3be2bd2effb45c7524cc2b7e512bba2))


### Fixed

* **agent-core:** Remove and Archive stop a running setup and a starting CLI before deleting the worktree ([6f6187e](https://github.com/frostlogic-ab/oIDE/commit/6f6187e0c4ef857e108549aad2d21286591a33d5))
* **agent-core:** Remove cancels a launch in progress before it deletes the worktree ([2f9ba87](https://github.com/frostlogic-ab/oIDE/commit/2f9ba872e9b95f2a54f920a805041220b6aa787a))
* **agent-core:** the CLI's [Image: original …] note after an image Read is no user message ([381dc23](https://github.com/frostlogic-ab/oIDE/commit/381dc2371244093ffcf8e00bc703146c224ce0c3))
* **artifacts:** a view picked as the last variation goes is not put back on Preview ([ad6dac7](https://github.com/frostlogic-ab/oIDE/commit/ad6dac7c21ac7d3e5a4c9034261beebc33d47edf))
* **focus:** keep comments saved during a send and never drop an editor with unsaved text ([819fe97](https://github.com/frostlogic-ab/oIDE/commit/819fe975fd14d3329cb4947e013b8ab5a922dea9))

## [1.7.0](https://github.com/frostlogic-ab/oIDE/compare/v1.6.0...v1.7.0) (2026-12-12)


### Added

* **artifacts:** export a design as a video (main service, numbered takes) ([32679c2](https://github.com/frostlogic-ab/oIDE/commit/32679c2d877b08dec50a2c5a35a29a9bdc56c0f7))
* **artifacts:** Export video… dialog with voice picker, take toasts ([03c0fec](https://github.com/frostlogic-ab/oIDE/commit/03c0fec52b8705ad5c6c2683b7311b35a15b3e5c))
* **desktop:** attach other artifacts when starting an artifact conversation ([0390831](https://github.com/frostlogic-ab/oIDE/commit/0390831b82eb552efe4336ac4916f9856c849e64))
* **desktop:** attach several artifacts to one message ([6f6676b](https://github.com/frostlogic-ab/oIDE/commit/6f6676be07260c170eb865f1c23e02eb2d6b48ce))
* **desktop:** pick several artifacts at once in the Context row ([9555ba6](https://github.com/frostlogic-ab/oIDE/commit/9555ba63f21dad21a496b6e43608030fc95030a8))
* **protocol:** artifact messages carry several artifacts (artifactIds) ([73a61d0](https://github.com/frostlogic-ab/oIDE/commit/73a61d0d9c7a4cfc384a2fbbfe5df5bb7372f79c))
* **store:** move an artifact between Personal and its project's repository ([5be8bab](https://github.com/frostlogic-ab/oIDE/commit/5be8bab2db24ece868c6a647b750bee6586f82bd))
* **wall:** ?video=demo dev seed; the video tile's Archive and Open get their own row ([e0337cf](https://github.com/frostlogic-ab/oIDE/commit/e0337cfc2375bed5546b8ca2c0059254d476e256))
* **wall:** video export sessions are Wall tiles with their takes ([e8da450](https://github.com/frostlogic-ab/oIDE/commit/e8da450252af76df6bcf5e6e503ee891d2a74ba3))


### Fixed

* **artifacts:** a board that can't be read keeps Plan the build… open ([c20c561](https://github.com/frostlogic-ab/oIDE/commit/c20c561029708571bf52e44bbcebd8f4b240e510))
* **artifacts:** a live video export session is not one of the design's conversations ([1950ea0](https://github.com/frostlogic-ab/oIDE/commit/1950ea0f43ede31e0cf95af8ae40a6dff108a856))
* **artifacts:** a video agent's launch waits only for spawns being handed over ([66b48a5](https://github.com/frostlogic-ab/oIDE/commit/66b48a515c23d4f1af460f87fd647b519f6bc533))
* **artifacts:** Export video… of a Personal design asks which project the agent runs under ([2429272](https://github.com/frostlogic-ab/oIDE/commit/2429272d0ed3ec5c7df82496077ef6d5c9261465))
* **artifacts:** the Export video dialog hands on a project only when it asked for one ([9d29c37](https://github.com/frostlogic-ab/oIDE/commit/9d29c37f16a23d6e9bc51a6151bac15a80958d46))
* **checks:** base checks rerun only the failing test files, as gate and landing checks do ([c164b46](https://github.com/frostlogic-ab/oIDE/commit/c164b46d69c88873a40154ce44e430113d828fe1))
* **checks:** no useless initial value for the waiter flag (lint) ([9b0204f](https://github.com/frostlogic-ab/oIDE/commit/9b0204f0b9c8eff07332d4d5f2e06ad481b86831))
* **checks:** one call waits for a cancelled run, the gate's first ([87b50c4](https://github.com/frostlogic-ab/oIDE/commit/87b50c43b2229855b96326cb085105f7ccd71bd7))
* **fake-claude:** video-export runs only when the brief names it ([fd8f77c](https://github.com/frostlogic-ab/oIDE/commit/fd8f77cab620230017d8662ecd798ec88498f7e6))
* **gates:** a submit taken before a restart waits for its resumed agent, and keeps its send-back ([edd21aa](https://github.com/frostlogic-ab/oIDE/commit/edd21aa424b51b34652d203c0506887e5593d711))
* **gates:** count a failed batch once in the planner's failure history, not its hunt ([a111a04](https://github.com/frostlogic-ab/oIDE/commit/a111a0421658e82fa826cb30415b356966400314))
* **gates:** say checking as the gate takes a submit, so a restart does not lose it ([25d281a](https://github.com/frostlogic-ab/oIDE/commit/25d281a5b53ecf6d7055160c2db30377c8994623))
* **tests:** crash reports keep the newest summaries; gate batch test waits for the gate ([f041f26](https://github.com/frostlogic-ab/oIDE/commit/f041f265b6e2844ea69e5df69ed91a7a7826f25f))
* **wall:** opening a video tile's earlier takes stays on the Wall ([925dfac](https://github.com/frostlogic-ab/oIDE/commit/925dfacd5dca992c86b0d67d4c6b1e75edae2825))

## [1.6.0](https://github.com/frostlogic-ab/oIDE/compare/v1.5.1...v1.6.0) (2026-12-11)


### Added

* **gate:** a failed gate batch finds the submission that broke it (ADR 0050) ([ed17361](https://github.com/frostlogic-ab/oIDE/commit/ed1736140386dd523322390c5c339ab1cf2d8e75))
* **gate:** check several submitted agents together in a gate batch (ADR 0050) ([abc6c7b](https://github.com/frostlogic-ab/oIDE/commit/abc6c7b1a5ca1daab19ab9748e6c7186f2804fb0))
* **gate:** decide gate batches (ADR 0050), add the gateBatch setting and a pure planner ([4f84eec](https://github.com/frostlogic-ab/oIDE/commit/4f84eecb51219c4c7edb023095cdb92692a546e7))
* **gate:** let the reviewer start while the checks wait (opt-in) ([a3d0172](https://github.com/frostlogic-ab/oIDE/commit/a3d0172447dde2c7d49b511d8ebac3ea0e726633))
* **gate:** size gate batches from the whole machine, and take turns for check slots ([0b284f1](https://github.com/frostlogic-ab/oIDE/commit/0b284f1158c420fd9329bd7d703bb508391ca87f))
* **git:** recycle a finished worktree and adopt it for the next branch ([43196e6](https://github.com/frostlogic-ab/oIDE/commit/43196e675e04fe9ec94fc0d96c1ee81cb277031f))
* **git:** reuse a finished agent's worktree, with its dependencies, for the next agent ([e5a73a9](https://github.com/frostlogic-ab/oIDE/commit/e5a73a9ad8a1c4f1f0841111c936a4cc1f74d117))
* **setup:** pass OIDE_SETUP=1 to setup commands and time each agent setup ([41222ff](https://github.com/frostlogic-ab/oIDE/commit/41222ffc0d56589fec5eb89521c97d0a9ad953a1))
* **setup:** show typical setup time in readiness and setup time per week in Usage › Flow ([83b288f](https://github.com/frostlogic-ab/oIDE/commit/83b288fb7f28ce098470951fe92a4c6fe3d88036))
* **verification:** show gate batches on the Wall, in Review, on the board and in the status bar, with a setting per project ([03513fb](https://github.com/frostlogic-ab/oIDE/commit/03513fb11349b6acdec575db3422edb228934c38))


### Fixed

* **artifacts:** Plan the build waits for the board just picked ([c998499](https://github.com/frostlogic-ab/oIDE/commit/c9984993b21df31185d39592832dad87e7d59440))
* **checks:** read only the test runner's failure report for code failures and the excerpt ([44738c2](https://github.com/frostlogic-ab/oIDE/commit/44738c266a57a9d179c8d201d82d451e8a819e77))
* **extension-host:** keep the MCP proxy's idle connections open ([4ae839a](https://github.com/frostlogic-ab/oIDE/commit/4ae839a3cd1139bf140372c6aa336697f50f7106))
* **gate:** a member cancelled during a failed batch's run on main ends at once ([d9b28af](https://github.com/frostlogic-ab/oIDE/commit/d9b28af553b28463fd37cc297255b718b051e249))
* **gate:** an early review that ends or is cancelled at an odd moment never stalls or fails the gate ([3d41c2d](https://github.com/frostlogic-ab/oIDE/commit/3d41c2d7867d9ef3e51bb279cd528fb3186aad78))
* **gate:** stamp batched members with the fingerprint ChecksService compares ([09c563a](https://github.com/frostlogic-ab/oIDE/commit/09c563a2bd0168b760b1d0a4b992178b67abc559))
* **git:** a setup that fails in a reused worktree starts again in a fresh one ([f333997](https://github.com/frostlogic-ab/oIDE/commit/f333997a8b3cd43220fafb88abf6d92665bd0673))
* **verification:** pin a failed gate batch on an agent only once the gate compared with main ([3e92b80](https://github.com/frostlogic-ab/oIDE/commit/3e92b808932c0f72e238206e39fa6227068b0257))

## [1.5.1](https://github.com/frostlogic-ab/oIDE/compare/v1.5.0...v1.5.1) (2026-12-11)


### Fixed

* **agents:** Max running is one limit for the whole computer ([13ffcac](https://github.com/frostlogic-ab/oIDE/commit/13ffcacf5447cc4ca2238245bfcfef92974f7c33))
* **artifacts:** apply only the latest artifact load, so the Viewer never sticks on an older version ([268f7f0](https://github.com/frostlogic-ab/oIDE/commit/268f7f08e70d92735e123caaaea4e108e191a914))
* **autopilot:** a run waiting for the changed checks list waits for the person ([215d284](https://github.com/frostlogic-ab/oIDE/commit/215d284637dbc83cd57ab20e6133620a59ee8c2a))
* **checks:** a changed checks list reaches queued runs and working builders ([cee4126](https://github.com/frostlogic-ab/oIDE/commit/cee4126d74c4941eb66ad7f1defc17d58ddd5da5))
* **mcp-server:** never close an idle connection, so a stall cannot drop an agent's call ([a4dacbd](https://github.com/frostlogic-ab/oIDE/commit/a4dacbde4f29e157a45f005a56daa71425c42bfe))
* **wall:** the queued tile says Max running is one limit across every account ([25fbe1c](https://github.com/frostlogic-ab/oIDE/commit/25fbe1c7ce7c2e181126aad410593b6efa6176a4))
* **web:** give Chromium's start its own time limit, so a cold start cannot fail an export ([efda94c](https://github.com/frostlogic-ab/oIDE/commit/efda94c692b499985c66db73f5b35af210385c7b))

## [1.5.0](https://github.com/frostlogic-ab/oIDE/compare/v1.4.0...v1.5.0) (2026-12-09)


### Added

* **agent-core:** worktree agents' contract asks them to call mcp__oide__peers ([7d85214](https://github.com/frostlogic-ab/oIDE/commit/7d8521491132d55b290db716aee896187676e1fe))
* **agents:** message_agent, a capped note to a peer of the same project ([90713a4](https://github.com/frostlogic-ab/oIDE/commit/90713a46f6e10a969990626244723d0daeb3842b))
* **artifacts:** Agent panel conversation tabs end with a × and a middle click ([607ed8d](https://github.com/frostlogic-ab/oIDE/commit/607ed8d7d2a48a742a81729278391ad4119bb7d3))
* **artifacts:** Canvas frames inspect only, unsaved edits named, frame sizes, full height, undo removal, keyboard zoom ([fa702e3](https://github.com/frostlogic-ab/oIDE/commit/fa702e35667d4f42e24821d3f64899d6d24b5e9a))
* **artifacts:** Design panel marks changed fields, explains refused values, edits text and variables ([485a589](https://github.com/frostlogic-ab/oIDE/commit/485a589d3680f063245a51a143e6937ea1326efd))
* **artifacts:** designCards returns each card's column and done state; planner brief lists covered cards ([055e6f2](https://github.com/frostlogic-ab/oIDE/commit/055e6f2aa51a51685018749fb960d7372e7621f2))
* **artifacts:** doc tables scroll in their own box, paths wrap, Outline to jump between sections ([f77bc2f](https://github.com/frostlogic-ab/oIDE/commit/f77bc2fa3a583f6f70a27a1cabcc467b79dee9d3))
* **artifacts:** Esc clears a design selection before it leaves Select; nudge, duplicate, delete and group act on a multiple selection ([f5f0676](https://github.com/frostlogic-ab/oIDE/commit/f5f067612f634ccbc9de16a7671ac13f1fd4604e))
* **artifacts:** export the page on screen, name unsaved edits, show progress, Show in folder and 2x PNG ([00d5b6a](https://github.com/frostlogic-ab/oIDE/commit/00d5b6abb2f80686b1e6208587c780b6938f9a18))
* **artifacts:** History in the open view, Compare swap/step/restore, Opacity and Difference, navigable code diff ([d29f2d9](https://github.com/frostlogic-ab/oIDE/commit/d29f2d913db7452061598012b38f49c001da0a90))
* **artifacts:** keep Design panel edits, list them, undo discard, show the agent request first ([3112c9a](https://github.com/frostlogic-ab/oIDE/commit/3112c9a00d61b8661a36eb4fc0a3ab08dd270b76))
* **artifacts:** Layers filter, range select and Show all; inserts land where dropped or clicked; manage blocks in Assets ([9ceadf6](https://github.com/frostlogic-ab/oIDE/commit/9ceadf6f7e582d17923cb66750bf9d657102c07e))
* **artifacts:** Layers sends React structural edits to main when made once from their source ([eb0af5d](https://github.com/frostlogic-ab/oIDE/commit/eb0af5df78a3925d2433ccc234541b4154569aff))
* **artifacts:** list what changed in a design between two versions ([ee06d91](https://github.com/frostlogic-ab/oIDE/commit/ee06d91acd70178095a0a9dd2cfb7135dddcbe87))
* **artifacts:** pins link both ways, lost pins flagged, Addressed opens Compare, Esc closes the Design check list ([c6daf16](https://github.com/frostlogic-ab/oIDE/commit/c6daf16016e17b8fe7ce9ef9d057369fd1c94386))
* **artifacts:** Plan the build warns when the design is already on cards, saves first, and On cards shows build progress ([775fca7](https://github.com/frostlogic-ab/oIDE/commit/775fca7160b98467f63313dee8afd530d4d648f4))
* **artifacts:** preview Custom size, landscape and shortcuts, kept across restarts; Size in Compare ([d927b0f](https://github.com/frostlogic-ab/oIDE/commit/d927b0f8dbb357c109fa241c5e9d43dc991da8bb))
* **artifacts:** restructure JSX elements with a static host parent in main ([52dbc33](https://github.com/frostlogic-ab/oIDE/commit/52dbc33d9a7ad9934fb0e2aabfeea08f62d89773))
* **artifacts:** start designs from dropped screenshots, untitled briefs, kept references, Figma connector check ([3537cf9](https://github.com/frostlogic-ab/oIDE/commit/3537cf95926852cdd50be9b006c4cafa23a6c886))
* **artifacts:** Variations compare against the current page, Open with no tool, confirm and Undo for Discard ([1923df2](https://github.com/frostlogic-ab/oIDE/commit/1923df229bffb5299c917123f5bb788b10c93b2c))
* **autopilot:** start cards that touch different files first ([553ad83](https://github.com/frostlogic-ab/oIDE/commit/553ad838d1a643f9884e4ce697d0fefe705e6c41))
* **autopilot:** start each agent on the pool member the pick chooses, and say which ([422b29c](https://github.com/frostlogic-ab/oIDE/commit/422b29c102b684183ad8e0fcebf920e56a61a484))
* **desktop:** peer service lists the other live branch agents of a project ([a085362](https://github.com/frostlogic-ab/oIDE/commit/a085362f390acdb165ae21888f892ed8d7f2a699))
* landed work reaches working agents, a running agent is told to merge its base now when landed work touches its files ([dab384c](https://github.com/frostlogic-ab/oIDE/commit/dab384c947e2a7c5283f14b730c97f415ad56df9))
* **landing:** a hold names its cause, logs once and shows on the board ([cb6451f](https://github.com/frostlogic-ab/oIDE/commit/cb6451f6967ca0d1736ad72935b26499e344bbda))
* **landing:** fast-forward a main that is only behind, and retry work skipped for a reason that clears ([c7d6329](https://github.com/frostlogic-ab/oIDE/commit/c7d6329f641e2bb21f9dd04ee1d03508078aa4c9))
* **landing:** work that lands on its own sends its conflicts with main to the agent ([fb393c3](https://github.com/frostlogic-ab/oIDE/commit/fb393c3497506cbcb83094854d866371d245d6b8))
* **markdown:** colour swatches beside hex, rgb() and hsl() values ([b8d1723](https://github.com/frostlogic-ab/oIDE/commit/b8d172302f7a9cfd7944cb26e367413adb676b73))
* **mcp-server:** peers tool shows what the other agents of the project change ([c385b24](https://github.com/frostlogic-ab/oIDE/commit/c385b24f918265660f688f08d9e6ada6a10f83b1))
* overlap heads-up, oIDE tells a running agent once when another agent changes the same files ([10038af](https://github.com/frostlogic-ab/oIDE/commit/10038afc2da61385182ade237fb969524663fe7f))
* **plan:** Changes since in Plan with an agent, defaulting to the version last planned ([26a79ff](https://github.com/frostlogic-ab/oIDE/commit/26a79ff3f45eef8468daf78578781c093d34b987))
* **protocol:** Autopilot account pool setting and pure picker ([7af83fe](https://github.com/frostlogic-ab/oIDE/commit/7af83fefb653ccd726994753d307de6c8555aa2e))
* **settings:** say under project settings controls that they are saved to .oide in the project folder, to commit ([92cf1fd](https://github.com/frostlogic-ab/oIDE/commit/92cf1fdbc3a3d302be604e6c0eb4ba33fda28101))
* **site:** home page hero plays the 10-second "plan it, ship it" film (website design v36) ([6bafac7](https://github.com/frostlogic-ab/oIDE/commit/6bafac7fc2d98bbc0b325a9be0d1110513dc1a79))
* **site:** Pause/Play button for the hero film, and pause it off-screen ([738f270](https://github.com/frostlogic-ab/oIDE/commit/738f2702142070af198e4a9428c415d896df04f4))
* **telemetry:** count changes to the Autopilot pool and pick settings ([fa1e30b](https://github.com/frostlogic-ab/oIDE/commit/fa1e30b3c212e18612ead9d28b658271c3b645bc))
* **verification:** gate pre-flight sends conflicts with main before the checks ([d121dc0](https://github.com/frostlogic-ab/oIDE/commit/d121dc0511fab8947e495034f7a0208335424869))


### Fixed

* **agents:** hold a peer note while a permission prompt is open ([1bc5185](https://github.com/frostlogic-ab/oIDE/commit/1bc51853e1b2bc2f7ba0f59c77bfa82fcde5cd78))
* **artifacts:** a reset that leaves nothing to save leaves the design clean; tests for Edit text, Show in Code and resets ([a6d306b](https://github.com/frostlogic-ab/oIDE/commit/a6d306b1e94866fb39c8eb8ae67f41f9873d904b))
* **artifacts:** Ask the agent takes out only the requests it sent; Undo discard on a newer version opens the conflict banner; the variable strip says when Save saves everything ([6596226](https://github.com/frostlogic-ab/oIDE/commit/65962261f3ad685e10d3b318ce8c6e73d18cf4c9))
* **artifacts:** Back and Forward step through an open artifact's Viewer ([c3712fe](https://github.com/frostlogic-ab/oIDE/commit/c3712fe46566336c4328fe35bc3513d92572e742))
* **artifacts:** Back to variations reads as a button, with a chevron ([80ebbf2](https://github.com/frostlogic-ab/oIDE/commit/80ebbf2a679af46a44071fd1d5f0626120163601))
* **artifacts:** Canvas Full height measured at the device height, re-measured after a new width; Reset layout undoable ([b5454be](https://github.com/frostlogic-ab/oIDE/commit/b5454be562849f938df4492c1ed37312be02ab4e))
* **artifacts:** Canvas Full height measures again when the page grows after load ([d7eac27](https://github.com/frostlogic-ab/oIDE/commit/d7eac27d1ea860fc038d7d91e04bbe77220b7f90))
* **artifacts:** Canvas Full height waits for the page to rest before measuring again ([1d5fa6c](https://github.com/frostlogic-ab/oIDE/commit/1d5fa6c07f6fdda6bda44efa1a3676ea5fbea6d2))
* **artifacts:** Compare › Code says the entry is unchanged, not "identical", for multi-file artifacts; reset the change count per pair ([47a8c8c](https://github.com/frostlogic-ab/oIDE/commit/47a8c8c0611a79efa8a05c2bb3694945636c23d6))
* **artifacts:** diffStats takes only the line numbers it reads (test typecheck) ([5441879](https://github.com/frostlogic-ab/oIDE/commit/544187964bed04f77ce73be92cca7e8518507729))
* **artifacts:** F2 never edits text in a Canvas frame; resets keep a copy's edit; Show in Code waits for Code ([1fc04ad](https://github.com/frostlogic-ab/oIDE/commit/1fc04adda847a6e73a1208eae6ba15247342a39c))
* **artifacts:** grid applies only its latest list load ([25e4914](https://github.com/frostlogic-ab/oIDE/commit/25e49144cbe0a787594396f1e4467667bdc292c3))
* **artifacts:** JSX moves stay in their own tree; Layers waits for Save on React ([8756a24](https://github.com/frostlogic-ab/oIDE/commit/8756a247c96113645b11e0cba48f18dad3cec526))
* **artifacts:** keep a design's first message, confirm deleting a conversation, open the rules from their chip ([0e5cabe](https://github.com/frostlogic-ab/oIDE/commit/0e5cabe8fb3990dcb364e7cc5633e82ace2c2487))
* **artifacts:** keep an accessible name on the header's Plan the build button ([6f17dc3](https://github.com/frostlogic-ab/oIDE/commit/6f17dc3d21c05f1ccf8fd0fd79afc66f64c37496))
* **artifacts:** keep variables Save could not write; Ask form waits after Undo; Use theirs keeps variable edits ([f1232a3](https://github.com/frostlogic-ab/oIDE/commit/f1232a36142e923b161f23ba9d42ba5f97a6e4de))
* **artifacts:** live inserts before an element land there; index-only hidden rows checked on reload; block rename gives up on blur ([462e866](https://github.com/frostlogic-ab/oIDE/commit/462e8667e15042f5d2843b8e1dc2b6f61f6cd9c5))
* **artifacts:** New board saves first too; On cards counts past 50; covered only with the design in context ([2788ad2](https://github.com/frostlogic-ab/oIDE/commit/2788ad2678944c10c447fdbb5bbf537526d36ce8))
* **artifacts:** one diff editor per Compare pair, so a pair with the last pair's texts keeps its count; test History for a multi-file design ([dbbe574](https://github.com/frostlogic-ab/oIDE/commit/dbbe574219643ce94b4fdf7a93f6eb0dad2d7f50))
* **artifacts:** React groups keep main's reference; React structure is not shown live ([1d8eb4d](https://github.com/frostlogic-ab/oIDE/commit/1d8eb4d78061c69c01bd2b462fcddc183cd363a6))
* **artifacts:** the Layers panel's keys and row menu act on every selected row of a multiple selection ([e68b6c8](https://github.com/frostlogic-ab/oIDE/commit/e68b6c88ab84a54cd5b652c0b73be2d2abbfa197))
* **landing:** a retry after the gate did not start merges main in again when it moved, and always counts ([3452c4d](https://github.com/frostlogic-ab/oIDE/commit/3452c4df81ed43aa75d2b38871e4ada98d3ff564))
* **landing:** settings oIDE saved to the main checkout's .oide files never hold the merge queue ([8ca03e4](https://github.com/frostlogic-ab/oIDE/commit/8ca03e4b596a97bc05d8fc7654feb919333a04b4))
* **landing:** try a branch refused over oIDE's uncommitted settings again once a person commits them ([cdba019](https://github.com/frostlogic-ab/oIDE/commit/cdba0194c69f8b3eb265e28a4f99ecf87f6917c3))
* **local-landing:** land work when merging main in leaves the tree unchanged ([0fc95de](https://github.com/frostlogic-ab/oIDE/commit/0fc95de865af4374e74729d37d5e2598529857df))
* **markdown:** a swatch click copies only a value that parses as a colour ([c60c1af](https://github.com/frostlogic-ab/oIDE/commit/c60c1afd06f4913659cf0361dc58d5374eeffa7a))
* overlap notice quotes peer names as data; commit detection without regex backtracking ([40420b2](https://github.com/frostlogic-ab/oIDE/commit/40420b2520c1fab067b0264f59e03f89048113ed))
* **settings:** replace lone 0x9B bytes in Settings.test.tsx with "›" ([947c089](https://github.com/frostlogic-ab/oIDE/commit/947c0896352e61ca0f52b89d4b1c89610d4f1f17))
* **site:** keep the hero clock's phone layout left-aligned under the chapters ([d17639a](https://github.com/frostlogic-ab/oIDE/commit/d17639a2290557f4ee9b28a39723b20f3b231ba9))
* **ui:** size menus to their longest item; dev hooks for export screenshots ([e33b51a](https://github.com/frostlogic-ab/oIDE/commit/e33b51adf9090f83d32491458f8a4630f1565a59))
* **verification:** record main's failing tip before the gate says base-failing ([8b320b1](https://github.com/frostlogic-ab/oIDE/commit/8b320b1d86818ebdfc4a16e2a5cb00eaf34dbb55))
* **web:** say why Export failed when Chromium's sandbox is unusable ([c9ce56b](https://github.com/frostlogic-ab/oIDE/commit/c9ce56b5362f54c08485f534bdce8bc028f732b5))

## [1.4.0](https://github.com/frostlogic-ab/oIDE/compare/v1.3.0...v1.4.0) (2026-12-08)


### Added

* **artifacts:** artifacts.applyDesignEdits merges Design panel edits into the source ([ffdc2d4](https://github.com/frostlogic-ab/oIDE/commit/ffdc2d4dd72f7841ee1f4260eb8df962a03f1085))
* **artifacts:** canvas gestures become direct edits; Align and Distribute for a multiple selection ([9d01c40](https://github.com/frostlogic-ab/oIDE/commit/9d01c406c52c82042cf2b937222e6bfb532c8cd1))
* **artifacts:** canvas handles in the design frame: resize, padding, gap, reorder, move, smart guides, nudge, multi-select ([f21f9dd](https://github.com/frostlogic-ab/oIDE/commit/f21f9ddc47c27143ef7414bfdc3130c553e26b19))
* **artifacts:** class chips replace their group's class and show what Save writes ([436ea11](https://github.com/frostlogic-ab/oIDE/commit/436ea11f7c7e1b98b574f966ec5bea445901701c))
* **artifacts:** classify Figma frame links and retrieve them with a Figma goal (ADR 0047) ([4127b42](https://github.com/frostlogic-ab/oIDE/commit/4127b422abfcb704c6865c63d8fa3ba95dc676d5))
* **artifacts:** Design panel edits React designs, with Tailwind class chips ([8f3c049](https://github.com/frostlogic-ab/oIDE/commit/8f3c049bd17360249886c0d2f12d6fed8441b10c))
* **artifacts:** direct edits of React designs speak Tailwind ([e713e85](https://github.com/frostlogic-ab/oIDE/commit/e713e85386b52a413764267118c5309a35d23305))
* **artifacts:** editable Design panel with pending edits, undo/redo, save and Ask the agent ([f902fd6](https://github.com/frostlogic-ab/oIDE/commit/f902fd6c047cf462803d3e7edb94567f5f029fd1))
* **artifacts:** import a Figma frame from New artifact › Import, Open in Figma and Update ([3e72670](https://github.com/frostlogic-ab/oIDE/commit/3e7267099bcabc1862946a91ad015d0696ad19d2))
* **artifacts:** Insert tools, Replace image, Make a block and the Assets tab in a design's preview ([9331ec6](https://github.com/frostlogic-ab/oIDE/commit/9331ec69bf6311a99386b4b63be16062f36f5ca0))
* **artifacts:** insert, image and block design edits in main, with assets and the Assets scan ([fecdb2b](https://github.com/frostlogic-ab/oIDE/commit/fecdb2b2697e51e5018bb4c4b3c9e4dfe97bb39f))
* **artifacts:** Layers panel for designs: tree, selection sync, reorder, duplicate, delete, group, rename and hide ([d2455f9](https://github.com/frostlogic-ab/oIDE/commit/d2455f92c416034bc3b12c5ce12b127e41404f68))
* **artifacts:** picker applies Design panel edits live and edits text in place ([b69dd14](https://github.com/frostlogic-ab/oIDE/commit/b69dd149e32b287b36c228f6b33605cd18d6227a))
* **artifacts:** source map for design previews (data-oide-src) ([a7df452](https://github.com/frostlogic-ab/oIDE/commit/a7df452c4e9dc1326c4387892485f15111116d80))
* **artifacts:** structural design edits in main (duplicate, delete, move, wrap, unwrap, rename) ([d4bc494](https://github.com/frostlogic-ab/oIDE/commit/d4bc49438478e5d9f22320aca7da7ccef3a80ebc))
* **artifacts:** the design frame reports its element tree and shows Layers edits live ([2cbe294](https://github.com/frostlogic-ab/oIDE/commit/2cbe294bc17c9e3b034454ce7afc08927f830f9a))
* **artifacts:** the preview frame shows inserts, replaced images and blocks live; block-only view for Assets thumbnails ([eb00f74](https://github.com/frostlogic-ab/oIDE/commit/eb00f744f568b5ab1c07271fbec6f860a9df427e))
* **artifacts:** visual compare for designs, side by side or overlaid ([fe02d81](https://github.com/frostlogic-ab/oIDE/commit/fe02d81aca75f06b85e3009af10e6ded17ae43b4))
* design agents capture their own design with artifact_capture ([deef97c](https://github.com/frostlogic-ab/oIDE/commit/deef97c1789fd5ef6055ef2fc113ed096abd45f5))
* **review:** bullets on design findings; the compare demo shows a design verdict ([38c49df](https://github.com/frostlogic-ab/oIDE/commit/38c49dfd053fcd8444a3d2693e516e9ac1965ced))
* **review:** the reviewer checks the built screens against the linked design ([1754a62](https://github.com/frostlogic-ab/oIDE/commit/1754a623f204bda3c1ce7a36261a57527a9ff860))


### Fixed

* a design's agent is told to capture its pages; e2e for artifact_capture ([146186a](https://github.com/frostlogic-ab/oIDE/commit/146186aecc5059feba7de3bed40f6d8b18306c8b))
* **artifacts:** a Figma screenshot shown inline becomes reference.png from the CLI's saved file; check the PNG, keep Figma links on designs ([e869ac2](https://github.com/frostlogic-ab/oIDE/commit/e869ac285d9669d84e1ac2078947eb82770b8ffd))
* **artifacts:** Assets images insert from any folder; block copies drop inner marks and rebase relative URLs ([19ebc76](https://github.com/frostlogic-ab/oIDE/commit/19ebc76463b53c63c1d5c5e737128e01fc069744))
* **artifacts:** canvas drags start in Chromium; positioned elements move through the sides that hold them; auto margins are not nudged ([b2c167f](https://github.com/frostlogic-ab/oIDE/commit/b2c167fe284b43f35bedeb5750bcb99a5946940d))
* **artifacts:** Figma retrievals download only the asset URLs Figma tools return, and must hand over reference.png as a design ([ec3d9d5](https://github.com/frostlogic-ab/oIDE/commit/ec3d9d5c55f9917ab631d3d2f1639250fcc21f03))
* **artifacts:** Layers keys in the preview work with the panel closed; selected row scrolls into view ([60f59b0](https://github.com/frostlogic-ab/oIDE/commit/60f59b0f1ed2745c950a84d0598a16d4315e3e47))
* **artifacts:** synced scroll jumps instantly on pages with smooth scrolling ([f8f504b](https://github.com/frostlogic-ab/oIDE/commit/f8f504b9585644692d2c8e1ae6b929bb007562db))
* **protocol:** let gen:schemas run under Node's strip-only TypeScript ([456f6e8](https://github.com/frostlogic-ab/oIDE/commit/456f6e8d827c190bfecf9bd82f50392f0c1463af))

## [1.3.0](https://github.com/frostlogic-ab/oIDE/compare/v1.2.0...v1.3.0) (2026-12-07)


### Added

* **artifacts:** agents never overwrite a version they have not read ([38fa488](https://github.com/frostlogic-ab/oIDE/commit/38fa488f6b8c94b7d2d51d7220b8ae97fc3d881f))
* **artifacts:** artifact agents read their project's folder ([ce2246f](https://github.com/frostlogic-ab/oIDE/commit/ce2246f0978ae3c3446a477eb67101d561a7a8a8))
* **artifacts:** board header as an identity row and a status strip ([3ff20b6](https://github.com/frostlogic-ab/oIDE/commit/3ff20b6d2f80426a57657ba63f94c7c3cc4e42b5))
* **autopilot:** fix main on its own: a fixer card Autopilot starts despite the hold ([8e6800b](https://github.com/frostlogic-ab/oIDE/commit/8e6800bf84e625442ce285120a4867fe559643d2))
* **autopilot:** red CI on main goes through the fixer path ([9103765](https://github.com/frostlogic-ab/oIDE/commit/910376535f3b9778dce1b985c327a3a2055cda50))
* **autopilot:** status bar names the board or project that holds, popover lists every board ([f3944a3](https://github.com/frostlogic-ab/oIDE/commit/f3944a317230de68d632bec8c01f744039b7a3b5))
* **autopilot:** status bar, card approval line and settings for Fix main on its own, with tests ([7c2989d](https://github.com/frostlogic-ab/oIDE/commit/7c2989db6ace3e019d85caf5c96d0108687b7501))
* **autopilot:** wrap the popover's hold text; mock demos for several boards ([ebdfc11](https://github.com/frostlogic-ab/oIDE/commit/ebdfc11dc1d7c53c4547201bc10822ee4626842b))
* **board:** confirm Delete card from the tile menu; collapsible columns ([2258a57](https://github.com/frostlogic-ab/oIDE/commit/2258a57f595e7a60fe74aa95962295ed3bb85234))
* **boards:** Agent panel points whole features to Plan with an agent ([318cce1](https://github.com/frostlogic-ab/oIDE/commit/318cce12d6918584553d3f7c1c65eb356242c7eb))
* **files:** in-app dialogs replace window.confirm for unsaved tabs and running terminals ([ac188f4](https://github.com/frostlogic-ab/oIDE/commit/ac188f40c68cb9d1502ad1fb6973c715a5e59dee))
* **search:** match every word in Settings, board cards and Marketplace; land on the matching setting ([30be9c6](https://github.com/frostlogic-ab/oIDE/commit/30be9c6acde619d51e03b4d64034c7e4dac726d8))
* **spawn:** take the person to the first field with an error ([ecd3d90](https://github.com/frostlogic-ab/oIDE/commit/ecd3d9047937e0745c0403184dcfd9daefd2579b))
* **status-bar:** one Agent CLIs chip, Autopilot and Landing that give way, a right side that never clips ([5d381a9](https://github.com/frostlogic-ab/oIDE/commit/5d381a99f54a1a7053ae3fa43ef334ac4eeac9b9))
* **telemetry:** main_fix says which red signal brought the fixer (checks, ci or both) ([c81f2e1](https://github.com/frostlogic-ab/oIDE/commit/c81f2e1a42102957ca8f1288bb360d3c7f1b14d6))


### Fixed

* **artifacts:** render design thumbnails at 1280x800 on small Windows screens ([31633f4](https://github.com/frostlogic-ab/oIDE/commit/31633f4da92e94e5c350d522e8a2ed651b504992))
* **artifacts:** the project is no working directory of an artifact agent ([04edd70](https://github.com/frostlogic-ab/oIDE/commit/04edd70884d3a2bfc8578b410be16e354a0ff2d8))
* **autopilot:** a landed CI fixer fails on red CI on its merge commit, never a second fixer ([07a8d05](https://github.com/frostlogic-ab/oIDE/commit/07a8d0514b43442b0f992a98a8cb0b8a8109bda2))
* **autopilot:** the hold on main ends without a restart ([fc7c3f0](https://github.com/frostlogic-ab/oIDE/commit/fc7c3f035c62c611a56f323ece79520dba4ae85e))
* **board:** inset the Plan with an agent form to match the description and footer ([d2a58c8](https://github.com/frostlogic-ab/oIDE/commit/d2a58c880cd0e42a8b8f68243807d53a7a691967))
* **e2e:** capture at the requested size on small screens; cascade spec follows the real display ([dbdec98](https://github.com/frostlogic-ab/oIDE/commit/dbdec986e10b26adaaa5f10de2bafe4184b9390c))
* **e2e:** make the macOS e2e telemetry and verification-gate specs pass; CI ok rejects abandoned jobs ([7f1bd37](https://github.com/frostlogic-ab/oIDE/commit/7f1bd37bcf34907caafdc622a57774c020d97a05))
* **focus:** chat links open in the system browser ([ef1e986](https://github.com/frostlogic-ab/oIDE/commit/ef1e9862687a19adb60640a62cda4fe3dc834e27))
* **git:** bound keep-current conflict resends, keep a person's Stop, held reason only for unsent heads ([4fc67f0](https://github.com/frostlogic-ab/oIDE/commit/4fc67f07735f74d297997375baaa0c36e2c3c715))
* **git:** clear a stale merge-conflict mark and say why a PR conflict fix was not sent ([3efbb58](https://github.com/frostlogic-ab/oIDE/commit/3efbb58563877c25ff27b0bfad956d8a455d8b1b))
* **main-ci:** pass over main runs that failed only on jobs no runner took ([b1efb71](https://github.com/frostlogic-ab/oIDE/commit/b1efb71d9cda4a410330cd995464bd027b56c1fa))
* **spawn:** a removed account no longer blocks a custom lead model ([62df61a](https://github.com/frostlogic-ab/oIDE/commit/62df61a1e8fe2e8ae2b378faae89c1ebc742e07c))
* **spawn:** run on the default account when the last extra account was removed ([46b626c](https://github.com/frostlogic-ab/oIDE/commit/46b626c8ed75f2cf9f05fc4f6afda51e3ceca70f))
* **ui:** scroll the center Dialog body so footer actions stay on a short window ([94dd8b7](https://github.com/frostlogic-ab/oIDE/commit/94dd8b793188ce3130e74344cb787409ab71e2bd))
* **worktrees:** delete worktree folders in a helper process, after a move into a trash folder ([3ba06c9](https://github.com/frostlogic-ab/oIDE/commit/3ba06c9dec12605b01eabe39a67ab5410dcdae31))

## [1.2.0](https://github.com/frostlogic-ab/oIDE/compare/v1.1.0...v1.2.0) (2026-12-06)


### Added

* **boards:** card images in dev:web; text pastes stay text ([f0ffcca](https://github.com/frostlogic-ab/oIDE/commit/f0ffcca8d1c2781d0c0366ea8b32f63fcb59c58c))
* **boards:** paste screenshots into card descriptions ([9dc44e6](https://github.com/frostlogic-ab/oIDE/commit/9dc44e6db5534e8679df9888ccbf5e99cde32252))
* **bypass:** Bypass may work in the project folder; built-in techniques off by default ([5662776](https://github.com/frostlogic-ab/oIDE/commit/56627760a125b73beea23d34028ca54d524fe04e))
* **source-control:** switch branches from the project card's branch chip ([d1c24f8](https://github.com/frostlogic-ab/oIDE/commit/d1c24f8b53735513c506e6aa344ddd042690590a))


### Fixed

* **autopilot:** the main-fails hold ends once main is fixed ([7452411](https://github.com/frostlogic-ab/oIDE/commit/745241102639d83bafdb50f98cf0d2a27573b195))
* **landing:** the repo board no longer holds Merge into main ([60c58fc](https://github.com/frostlogic-ab/oIDE/commit/60c58fcdef0255598fd8359dbcbccaa2e095a798))
* **merge:** Merge answers before the worktree delete ([3167f00](https://github.com/frostlogic-ab/oIDE/commit/3167f0071532775f3c5e05b53a063d8158318317))
* **merge:** no Unarchive while a merged worktree is still being deleted ([6bdba14](https://github.com/frostlogic-ab/oIDE/commit/6bdba141e0a9f0fd7cd1682454ba0d8c475c64cb))
* **source-control:** pad the Switch branch dialog; dev ?screen=source-control&click= for screenshots ([eb62919](https://github.com/frostlogic-ab/oIDE/commit/eb6291983bbfbb4581517babbfedaa8a47f57286))

## [1.1.0](https://github.com/frostlogic-ab/oIDE/compare/v1.0.0...v1.1.0) (2026-12-03)


### Added

* **autopilot:** a failing CI run on main becomes a card ([#156](https://github.com/frostlogic-ab/oIDE/issues/156)) ([1d85660](https://github.com/frostlogic-ab/oIDE/commit/1d85660c6486a85ed875473fa109b045d4330687))
* **autopilot:** budget per card for unattended work (token cap and timebox) ([#154](https://github.com/frostlogic-ab/oIDE/issues/154)) ([5fe8f3d](https://github.com/frostlogic-ab/oIDE/commit/5fe8f3d4feb0fc4ebcd9040dfbf84cc5fbae5a0d))
* **autopilot:** PR CI jobs that never ran do not wake the builder ([#173](https://github.com/frostlogic-ab/oIDE/issues/173)) ([2c6871e](https://github.com/frostlogic-ab/oIDE/commit/2c6871e44a1edbeff94f1b112c14fb59f4cd77fb))
* **board:** builders file problems found on the way as Proposed cards (propose_card) ([#170](https://github.com/frostlogic-ab/oIDE/issues/170)) ([79cffbb](https://github.com/frostlogic-ab/oIDE/commit/79cffbb468d2a96ee61830491fb1bad747e9935d))
* **board:** one line per re-verify after a main merge, latest gate state pinned on the card ([#175](https://github.com/frostlogic-ab/oIDE/issues/175)) ([58670cb](https://github.com/frostlogic-ab/oIDE/commit/58670cbe2e945e23ec35ef4b252bb4f1aa6ca98e))
* **boards:** plan a goal into cards with criteria and blockers ([#157](https://github.com/frostlogic-ab/oIDE/issues/157)) ([f5af027](https://github.com/frostlogic-ab/oIDE/commit/f5af0272a5389b4ff05fd80a4fd400859b31ecb5))
* **checks:** gate check runs wait for the machine; load failures retry without a round ([#166](https://github.com/frostlogic-ab/oIDE/issues/166)) ([4973072](https://github.com/frostlogic-ab/oIDE/commit/4973072c7dd6bea81e7810da5725e80811b973c3))
* **checks:** rerun a failed check once before the gate sends work back ([#152](https://github.com/frostlogic-ab/oIDE/issues/152)) ([fb93581](https://github.com/frostlogic-ab/oIDE/commit/fb93581ae1b4bc718ef9941e4d2cd44531d04e47))
* **checks:** rerun only the failing test files, one at a time ([aa95787](https://github.com/frostlogic-ab/oIDE/commit/aa95787bebe709dbfdf16ceeb7c5bc96ff083f6d))
* **docs:** pnpm adr:new picks the next free ADR number; wiki:lint refuses duplicates ([a30655b](https://github.com/frostlogic-ab/oIDE/commit/a30655b3e03df8090579df47e83b8b20b7b8b996))
* **files:** auto save edited files, with a setting to turn it off ([24d38fe](https://github.com/frostlogic-ab/oIDE/commit/24d38feed3af197a4a40c465df2317e92fe92ca3))
* **gate:** after a merge with resolved conflicts, review the resolution, not the whole branch ([#171](https://github.com/frostlogic-ab/oIDE/issues/171)) ([56636c8](https://github.com/frostlogic-ab/oIDE/commit/56636c85c0c28eaecaff47b095b7bed8daee57b2))
* **gate:** builders leave the gate's checks to the gate ([#183](https://github.com/frostlogic-ab/oIDE/issues/183)) ([62c6850](https://github.com/frostlogic-ab/oIDE/commit/62c6850c5a0bc068951209d6f9c84ef93e2d2377))
* **gate:** every gate verdict records what produced it ([#176](https://github.com/frostlogic-ab/oIDE/issues/176)) ([d639f6e](https://github.com/frostlogic-ab/oIDE/commit/d639f6e767899f5aab877a740500959ed773ce32))
* **gate:** gate failed work comes back on its own when main moves ([#164](https://github.com/frostlogic-ab/oIDE/issues/164)) ([4900fe5](https://github.com/frostlogic-ab/oIDE/commit/4900fe58434d9711b1f10c80a9447ee81f4d3326))
* **gate:** not caused by this branch, the gate checks main before sending work back ([#163](https://github.com/frostlogic-ab/oIDE/issues/163)) ([2cfe1d3](https://github.com/frostlogic-ab/oIDE/commit/2cfe1d36afdc9e61c870b64dd7bd46a8246799b3))
* **gate:** package.json needs a person only when it can run code or weaken checks ([#165](https://github.com/frostlogic-ab/oIDE/issues/165)) ([a004933](https://github.com/frostlogic-ab/oIDE/commit/a004933f20a995cbe1da56f3d50ac7e7cea7083c))
* **landing:** choose how a project lands work: Pull request or Merge into main ([#180](https://github.com/frostlogic-ab/oIDE/issues/180)) ([4397598](https://github.com/frostlogic-ab/oIDE/commit/4397598e1576a982b688a6fd87b4a35091bf1bfd))
* **landing:** keep waiting branches current with main ([#155](https://github.com/frostlogic-ab/oIDE/issues/155)) ([9f5b307](https://github.com/frostlogic-ab/oIDE/commit/9f5b307265846d1d504f04ddd9dd26dc4944e3ef))
* **landing:** local merge queue for Verified work (ADR 0038 amendment) ([#160](https://github.com/frostlogic-ab/oIDE/issues/160)) ([c58fdab](https://github.com/frostlogic-ab/oIDE/commit/c58fdab9304cd6c014a8f8fe197da03a90357454))
* **landing:** resolve merge conflicts where both sides only added lines without an agent turn ([#174](https://github.com/frostlogic-ab/oIDE/issues/174)) ([9b79619](https://github.com/frostlogic-ab/oIDE/commit/9b796198d1570c7b7d0b8d93dfa0a1c2c36e6e8b))
* **review:** Codex in the gate: Codex as a reviewer, a reviewer preference order, Codex usage in the governor ([#158](https://github.com/frostlogic-ab/oIDE/issues/158)) ([5e0e6fc](https://github.com/frostlogic-ab/oIDE/commit/5e0e6fcd37c8f95dd61bdddb03f6453d986a1d37))
* **review:** reviewers can propose problems they find on the way (propose_card) ([#177](https://github.com/frostlogic-ab/oIDE/issues/177)) ([1601e38](https://github.com/frostlogic-ab/oIDE/commit/1601e38e20f9ba13a8a80441e156c5ca92bb504a))
* **settings:** list leftover agent branches and worktrees and let a person clean them up ([#161](https://github.com/frostlogic-ab/oIDE/issues/161)) ([8dfaf67](https://github.com/frostlogic-ab/oIDE/commit/8dfaf6771af5bccc1b8be366ba998b09b37e8770))
* **settings:** one collapsible panel per project in Settings › Projects ([#181](https://github.com/frostlogic-ab/oIDE/issues/181)) ([6090d78](https://github.com/frostlogic-ab/oIDE/commit/6090d78fd4e3968fe5a64af321f5400194a7c865))


### Fixed

* **autofix:** push a PR conflict fix once its checks pass, not after the reviewer ([#167](https://github.com/frostlogic-ab/oIDE/issues/167)) ([13adc3f](https://github.com/frostlogic-ab/oIDE/commit/13adc3fdd22f79fabf7acc7bdb4c9760fecc35fd))
* **files:** count overlapping save holds; Save waits out a hold; clearer read errors ([1056412](https://github.com/frostlogic-ab/oIDE/commit/10564121a71a589d02db192a5389e4e615cd0e82))
* **files:** hold auto saves while a file is renamed, moved, deleted or discarded ([8372508](https://github.com/frostlogic-ab/oIDE/commit/83725081b02ab461af56b81b8104626f8ef17619))
* **files:** never auto save over a file changed on disk; keep the editor view ([720bc23](https://github.com/frostlogic-ab/oIDE/commit/720bc23ace73f015e13374f981cd60eb4d71f041))
* **gate:** a changed checks list holds the gate, never skips it ([#169](https://github.com/frostlogic-ab/oIDE/issues/169)) ([ad18f5c](https://github.com/frostlogic-ab/oIDE/commit/ad18f5c982a8c8bb9249310c54672d0fa0b7ce42))
* **gate:** declared checks that did not run are never Verified ([#162](https://github.com/frostlogic-ab/oIDE/issues/162)) ([ed7abf4](https://github.com/frostlogic-ab/oIDE/commit/ed7abf4fa0b67ccab01e4b5c051302c605761f69))
* **gate:** Gate failed no longer hides Needs a person; show both ([#168](https://github.com/frostlogic-ab/oIDE/issues/168)) ([3bc5cec](https://github.com/frostlogic-ab/oIDE/commit/3bc5cecea46b715792f046fa3195287506079f5c))
* **git:** fingerprint keeps the index mtime so racy entries are re-hashed ([#179](https://github.com/frostlogic-ab/oIDE/issues/179)) ([4cfa29b](https://github.com/frostlogic-ab/oIDE/commit/4cfa29be79eebbe4173de230c464968d4ac1143b))
* **pr-watch:** never archive an agent for an older agent's PR on a reused branch name ([#182](https://github.com/frostlogic-ab/oIDE/issues/182)) ([3092a34](https://github.com/frostlogic-ab/oIDE/commit/3092a3409df970b089ec0545cce6d46821c09c4c))
* **settings:** stop ProjectLeftovers setting state after unmount ([#178](https://github.com/frostlogic-ab/oIDE/issues/178)) ([4a9d87f](https://github.com/frostlogic-ab/oIDE/commit/4a9d87f75ddd6639dc7e7b48320fbcf329b59e07))
* **telemetry:** stop reporting benign ResizeObserver loop notices ([960fbc9](https://github.com/frostlogic-ab/oIDE/commit/960fbc9fc96b1e740cb8764a7e1107a5b16f753b))
* **test:** a third of the CPUs, 60 s for the genuinely slow blocks ([33b070e](https://github.com/frostlogic-ab/oIDE/commit/33b070eb0cd0df68b347a1314d74cd51ee44996c))
* **test:** make the suite reliable under parallel load ([a544779](https://github.com/frostlogic-ab/oIDE/commit/a5447792e18c9cc2459c2f5622e48b286128d1af))
* **wall:** hide "Needs a person" while the gate is still checking ([#153](https://github.com/frostlogic-ab/oIDE/issues/153)) ([be87cf5](https://github.com/frostlogic-ab/oIDE/commit/be87cf520802100e65296f6eff06e2a53bce0d9f))
* **wall:** keep View PR and its status inside the agent tile ([#159](https://github.com/frostlogic-ab/oIDE/issues/159)) ([b778e80](https://github.com/frostlogic-ab/oIDE/commit/b778e80b7c1ef451856a80476d4455285f4f626b))

## [1.0.0](https://github.com/frostlogic-ab/oIDE/compare/v0.12.0...v1.0.0) (2026-12-02)


### Added

* **agent-core:** Codex app-server driver, launch, detection and real recordings ([7437a3c](https://github.com/frostlogic-ab/oIDE/commit/7437a3cc04a8e3aa4c9bf800c90963070b3ba0cb))
* **autopilot:** AutopilotService, AgentSpec.autopilot, IPC and settings ([385b678](https://github.com/frostlogic-ab/oIDE/commit/385b678ee008d513f21c3092ebda8e2bafa95cb4))
* **autopilot:** board switch, Next chip, status bar, settings and badges; goal holds only approved content ([d9ce22f](https://github.com/frostlogic-ab/oIDE/commit/d9ce22f43df17a1b5e3e35680f98d981ea5975e3))
* **autopilot:** readiness checklist per board ([507a087](https://github.com/frostlogic-ab/oIDE/commit/507a0879546e0061d1222efecab0ddce8a71822d))
* **board-ui:** Blocked by field, approval row and Approve, Blocked and Not approved chips, column roles in settings ([269f149](https://github.com/frostlogic-ab/oIDE/commit/269f149396f2154299ea06e12b3a4655315914d6))
* **board:** cards follow their agents to In progress, In review and Shipped ([3ba3e80](https://github.com/frostlogic-ab/oIDE/commit/3ba3e80b7d71c841e3cd22540e55af23cf77b15d))
* **board:** column roles, Blocked by and approval content in the board model ([e194e7a](https://github.com/frostlogic-ab/oIDE/commit/e194e7aed67b02ccf386243f1afc9042ac0b5a9e))
* **board:** GitHub issues as a source of cards through the user's gh ([86b1f90](https://github.com/frostlogic-ab/oIDE/commit/86b1f903bb4cc04cbdbc3fab1b741a17e2a353bb))
* **board:** integration test, docs, quoted review summary in oIDE comments ([3bdf96e](https://github.com/frostlogic-ab/oIDE/commit/3bdf96ef4c399f292ada79ed656893c8cdfc4cc5))
* **boards:** acceptance criteria convention on cards ([623d90a](https://github.com/frostlogic-ab/oIDE/commit/623d90ad6ebc8f24fd2bc26df356bafc45c4fc41))
* **board:** Sources tab, Sync now and Refresh from issue; bind imported issues to their card ([ea8724d](https://github.com/frostlogic-ab/oIDE/commit/ea8724d2c2ba734770da1ae31af62448bff58452))
* **boards:** teaching tips for approvals, Blocked by and column roles ([e5a8f84](https://github.com/frostlogic-ab/oIDE/commit/e5a8f84f300ec62c063c8a28c4061ed7fe9d7369))
* **checks:** oIDE runs the project's check commands on an agent's work ([7d84e8d](https://github.com/frostlogic-ab/oIDE/commit/7d84e8d26c58e9fb2a1db72354d71fac533423de))
* **checks:** show the checks oIDE ran in Review, the Wall and Settings ([2e943b1](https://github.com/frostlogic-ab/oIDE/commit/2e943b1188d108e8728784a3a638bc8a5e829317))
* Codex as a third agent provider in main and the UI ([06e0f26](https://github.com/frostlogic-ab/oIDE/commit/06e0f26a623b390428681d953c0a8649eb95c453))
* **desktop:** teaching tips for the verification gate states ([6883cba](https://github.com/frostlogic-ab/oIDE/commit/6883cbaa0cadabb24dda5117ca299e869ce6bd26))
* **evidence:** capture_page on oIDE's MCP server, evidence on submit_for_review ([14b78c9](https://github.com/frostlogic-ab/oIDE/commit/14b78c9fe55fb4e1dad789084feada8ea586fb82))
* **focus:** edit the goal of a queued agent before it starts ([aac576d](https://github.com/frostlogic-ab/oIDE/commit/aac576d9068131b80b9bfa72fda207c8cec09c61))
* **gate:** paths that always need a person: matcher, config and check at submit ([fc2887c](https://github.com/frostlogic-ab/oIDE/commit/fc2887c746b43b4fd17a85197233f6c53f37c72d))
* **gate:** re-verify Verified work on its own when it changes ([1a4c74e](https://github.com/frostlogic-ab/oIDE/commit/1a4c74ec6fd5088926da1d4a7044e9821fd34e59))
* **landing:** ask the forge to auto-merge verified pull requests (opt-in, per project) ([80609c6](https://github.com/frostlogic-ab/oIDE/commit/80609c636a4ef8a7040e269deef913c97feb96a0))
* **landing:** open the pull request on its own once work is Verified ([e5cb32f](https://github.com/frostlogic-ab/oIDE/commit/e5cb32fc3837928cb9016506721cd7a18acaaf05))
* **main:** record approvals only in the user's path; refuse set_roles from agents; boardApprovals and boardApprove IPC ([264b254](https://github.com/frostlogic-ab/oIDE/commit/264b2546a8a78142d9a74d3c521451fa8e24edc7))
* **review:** cross-vendor reviewer CLI choice and an Antigravity reviewer launch ([bb1339c](https://github.com/frostlogic-ab/oIDE/commit/bb1339c221a0c760857ad64a3ee8db2bcdb1e4ac))
* **review:** Evidence block and screenshot count; tests for capture, evidence and the capture window ([1874940](https://github.com/frostlogic-ab/oIDE/commit/1874940fe5066dc096093a0b2c72740d5107f505))
* **review:** name the reviewing CLI and choose it in Settings › Agents ([ac85658](https://github.com/frostlogic-ab/oIDE/commit/ac85658e50ef9c5fb0867205fd752a903210acc7))
* **review:** Request a review in Review, reviewer tiles on the Wall, tests and docs ([5c54e97](https://github.com/frostlogic-ab/oIDE/commit/5c54e970b6585d6ec7bf0abbb5d5557df0ea70af))
* **review:** reviewer agents give an independent read-only verdict ([1f0c60a](https://github.com/frostlogic-ab/oIDE/commit/1f0c60aba8298548e05e53ef35c2c4158650f5cf))
* **review:** reviewer answers each acceptance criterion ([fd9aa65](https://github.com/frostlogic-ab/oIDE/commit/fd9aa656e0bcfdf11f0164a6656e31a39ea92b22))
* **review:** show criteria answers in Review, the Wall and the card ([a2278a6](https://github.com/frostlogic-ab/oIDE/commit/a2278a6e719ab3a1ace9b42511b6cb3ebc58570d))
* **review:** teach checks, reviewer verdict and acceptance criteria with one-time tips ([32540de](https://github.com/frostlogic-ab/oIDE/commit/32540deba82703be43a53693d7b9b991f54cae36))
* **schedules:** Save as schedule in Spawn, Settings block, tile and Focus badges ([9f0dae4](https://github.com/frostlogic-ab/oIDE/commit/9f0dae489f4c1288cc869b626f88c6612712aa96))
* **schedules:** schedule service, store table, IPC and shared governor ([048d50e](https://github.com/frostlogic-ab/oIDE/commit/048d50e742a954290d3a2e4aacb258a6279136ea))
* **settings:** edit paths that always need a person; tests, ADR 0033 and wiki ([b0e648a](https://github.com/frostlogic-ab/oIDE/commit/b0e648abde325fd29370a88b08b2df1f1b668ef6))
* **settings:** show the one-time teaching tips again ([7df61c3](https://github.com/frostlogic-ab/oIDE/commit/7df61c3b22d685521b55f3542162c03945ad99dd))
* **store:** keep a person's card approvals in oIDE's database, tied to the card's content ([9f23e6e](https://github.com/frostlogic-ab/oIDE/commit/9f23e6e656fb47ae80004ea6b43046d28563b0c9))
* **telemetry:** send anonymous screen views without usage consent ([#146](https://github.com/frostlogic-ab/oIDE/issues/146)) ([d2d1f54](https://github.com/frostlogic-ab/oIDE/commit/d2d1f5456f20c61fc67dd00365371777b64ec5c7))
* **tips:** teach Autopilot's Next chip, holding line, Pause and Wall badge once ([5137ca9](https://github.com/frostlogic-ab/oIDE/commit/5137ca95b6d346f3cca335552be22ab9a3863a39))
* **ui:** empty and disabled states say what to do next ([93e2daa](https://github.com/frostlogic-ab/oIDE/commit/93e2daa89af3ab10e2501ba415aceec5a78b0282))
* **usage:** record flow events and show Flow numbers on the Usage screen and board header ([788be11](https://github.com/frostlogic-ab/oIDE/commit/788be1171a726d689750302068818d571c5d8152))
* **verification:** the verification gate in main: checks, review, send back, until Verified ([2b0a11a](https://github.com/frostlogic-ab/oIDE/commit/2b0a11a0e443093082e16e4cea11228d2454ef27))
* **verification:** Wall badges, Verifying, Review block and Settings for the verification gate ([a4c4c59](https://github.com/frostlogic-ab/oIDE/commit/a4c4c59084e0d4ee22ea468d18fbd56b6423c5ee))
* **wall,board:** keyboard-reachable badge tooltips with one source of wording ([88a4d0c](https://github.com/frostlogic-ab/oIDE/commit/88a4d0cde3e10bba48318ce6bc62f2edd9bc2ba3))
* **wall,review:** "Needs a person" tile badge, Needs you count and Review block ([487997a](https://github.com/frostlogic-ab/oIDE/commit/487997ae616c01d159648cf0d99954d1a4a3fdb2))


### Fixed

* **agents:** apply a raised Max running to the queue at once ([9f6ffa2](https://github.com/frostlogic-ab/oIDE/commit/9f6ffa26f853e47fd4cf67363e3c6f971247644c))
* **autopilot:** a sign-in clears the signed_out hold; a status read never publishes ([332850e](https://github.com/frostlogic-ab/oIDE/commit/332850ede62119641f293c7d26275c10efc0c4f2))
* **autopilot:** review findings ([49f616c](https://github.com/frostlogic-ab/oIDE/commit/49f616c378c3d5c4ce966954dbb8aa90828cd523))
* **board:** a follow step stores only what it did; old reviews are never replayed; skip non-board changes ([ea3d9e1](https://github.com/frostlogic-ab/oIDE/commit/ea3d9e14b13ef1276020732dd43ebd5cef428109))
* **board:** approve only what the user saw, keep approvals through the user's own edits, mend merged files ([6d1316b](https://github.com/frostlogic-ab/oIDE/commit/6d1316bcde367424b12f5e36be4fe728c19226e9))
* **board:** cards follow the verification gate, not the first submit ([280dfdb](https://github.com/frostlogic-ab/oIDE/commit/280dfdb3a5c383093cec0e11a56b71afddcc863a))
* **board:** drop the OnceTip import the merge doubled ([087a779](https://github.com/frostlogic-ab/oIDE/commit/087a779269efdfb886ddd961a31638441a271158))
* **board:** follow cards under the board lock, keep the project in the record, swap the index in whole ([b4f3b6a](https://github.com/frostlogic-ab/oIDE/commit/b4f3b6a182063364f1ea17b6974e91dc9c538d7a))
* **board:** mend loops in a board file in one linear pass ([f7dead1](https://github.com/frostlogic-ab/oIDE/commit/f7dead19d541b074bce00b816f7b478787d19b38))
* **board:** mending a board file can never loop (repeated card ids are left to checkBoard; bounded rounds) ([878d645](https://github.com/frostlogic-ab/oIDE/commit/878d6452343526f3ee514e5c9ed6b97697cfffd9))
* **board:** read a board file's sources leniently so the board still opens ([101fe88](https://github.com/frostlogic-ab/oIDE/commit/101fe88a55d97e12234ddc79507ec5c3566b7132))
* **board:** review findings on issue sources ([cf4b229](https://github.com/frostlogic-ab/oIDE/commit/cf4b2295e55be7b0d8c102a2fa2b10af55d6291d))
* **checks:** start the run on submit when the turn ends ([4d3a824](https://github.com/frostlogic-ab/oIDE/commit/4d3a824cfc4935530d11492ff76383c1ceec9c15))
* **evidence:** count resets only at a turn's result or process exit; pruning keeps the current review's screenshots ([3c54937](https://github.com/frostlogic-ab/oIDE/commit/3c54937d5775fb57a8245997a28661eaf48bfac9))
* **evidence:** reuse one wiped in-memory capture session instead of leaking a partition per capture ([d3cde30](https://github.com/frostlogic-ab/oIDE/commit/d3cde3007f7ff47ce319c560c30d870e534919e9))
* **evidence:** review findings: no dialogs or service workers in the capture window, bounded wipe, turn reset, per-agent cap ([4a5d81f](https://github.com/frostlogic-ab/oIDE/commit/4a5d81f8742d42c200792018c59e6215b5694e40))
* **focus:** address review of the queued agent editor ([857a035](https://github.com/frostlogic-ab/oIDE/commit/857a035c51f21c073b9703ecd0be6e39ada2598a))
* **gate:** let the paths check finish before a worktree is deleted ([5f280d1](https://github.com/frostlogic-ab/oIDE/commit/5f280d1fd8aad61c09998be0854012654baf1fb2))
* **landing:** a failed Turn off stays watched; projects no longer watched turn auto-merge off ([c118ad1](https://github.com/frostlogic-ab/oIDE/commit/c118ad1a66f83c0f6775d207bceec44c8517a919))
* **landing:** a paused agent's moved head and a trust change mid-request turn auto-merge off ([07b7adf](https://github.com/frostlogic-ab/oIDE/commit/07b7adfb82e547a5e3d99e2b3c90992bda538ddd))
* **landing:** clearer toast for a retried Turn off; no gh offline when a project goes ([f64c558](https://github.com/frostlogic-ab/oIDE/commit/f64c5588bbaa091f4bfb150415a1d65083029eb8))
* **landing:** offline, a project no longer watched warns about each PR left on auto-merge ([66db631](https://github.com/frostlogic-ab/oIDE/commit/66db6313820dfdab0f8c618f896047593a71a5e9))
* **landing:** pin auto-merge to the verified head and turn it off fail-closed ([a08a49f](https://github.com/frostlogic-ab/oIDE/commit/a08a49f8f5b21e5fb58055ec3fdd2df59409f7d7))
* **landing:** publish only the verified worktree, fail closed, re-look after an in-flight landing ([74097b3](https://github.com/frostlogic-ab/oIDE/commit/74097b3ffbdcd692a2ae143e3495147ed0a61492))
* **landing:** re-check the verified worktree right before the commit, after gh's lookup ([48d15de](https://github.com/frostlogic-ab/oIDE/commit/48d15de486b0b1f37965771271365c3aafbd9f3f))
* **landing:** turn auto-merge off sooner, on trust removal, and only on real changes ([f937e6a](https://github.com/frostlogic-ab/oIDE/commit/f937e6ad53f6828549ca7570911282d09ab89f4b))
* **main:** drop Codex usage when codex login status says signed out ([c43e5e3](https://github.com/frostlogic-ab/oIDE/commit/c43e5e30492a69ed78d0bbd4710c77fe08b4d9b4))
* **renderer:** keep Codex usage and limits off Claude Code's meter and notice ([4942cf1](https://github.com/frostlogic-ab/oIDE/commit/4942cf16c38f144951e738811a8723fad848d276))
* review findings on the Codex provider ([1bdb5df](https://github.com/frostlogic-ab/oIDE/commit/1bdb5df8473df59e18c01e9099e894c114764a85))
* **review:** a stopped builder keeps its fallback review; name the CLI that reviewed instead ([d0a0080](https://github.com/frostlogic-ab/oIDE/commit/d0a0080b43a97c99c1fa556e153aa441cac3ec6f))
* **review:** gate-safe fallback, Cancel during the hand-over, agy config on any Antigravity review ([73371da](https://github.com/frostlogic-ab/oIDE/commit/73371dae23de7e777acc745a00db9dbaeef02cb9))
* **schedules:** review findings ([74c9fc4](https://github.com/frostlogic-ab/oIDE/commit/74c9fc41a12b4289e49dd6b4de33697bf639a48c))
* **schedules:** undo unrelated formatting churn in existing renderer files ([4d837f9](https://github.com/frostlogic-ab/oIDE/commit/4d837f9746bd88a2d8ecbf8f13d93469cd3fef4f))
* second review on the Codex provider ([340d710](https://github.com/frostlogic-ab/oIDE/commit/340d710c5808aec3083d955b3f6e5b98676e1bc0))
* **tips:** make Show tips again safe across windows and concurrent saves ([89c48cc](https://github.com/frostlogic-ab/oIDE/commit/89c48cc58382d1c9605e6780488071529e8bb23c))
* **tips:** no "Starts next" tip while Autopilot is paused, untrusted or signed out ([2298dfd](https://github.com/frostlogic-ab/oIDE/commit/2298dfdc9651022135eb4e6cd3b5ca505d6adf31))
* **tooltips:** keep the Autopilot line mounted across holds; Next chip at caps ([b7f2683](https://github.com/frostlogic-ab/oIDE/commit/b7f26838e28c5eb49a7ab41ab68c1cee3a8106d1))
* **tooltips:** second review pass on badge tooltips ([3a8bb99](https://github.com/frostlogic-ab/oIDE/commit/3a8bb99468da02cb632050bcabd15877643cb52c))
* **ui:** address review of the Codex meter and Move to queue ([c525ad5](https://github.com/frostlogic-ab/oIDE/commit/c525ad50c767ee22ed337d4433f4f8a60f6adbe2))
* **ui:** address review of the empty and disabled states ([2121c0f](https://github.com/frostlogic-ab/oIDE/commit/2121c0fc62a69d1bb2527c6ba4e8f3a7ac9405bc))
* **ui:** Codex plan meter, one-row Spawn footer, Move to queue on backlog cards ([ef503c2](https://github.com/frostlogic-ab/oIDE/commit/ef503c2118612b89794e8bc4cc6fb239d9a5bd6f))
* **usage:** leave retrieval agents out of the flow deterministically; unarchive reopens ([8a3c4d6](https://github.com/frostlogic-ab/oIDE/commit/8a3c4d6c41a73d86222b4072f125584633026774))
* **verification:** failed gate reads as Needs you on the tile and the app badge; content fingerprint for Verified ([70b1606](https://github.com/frostlogic-ab/oIDE/commit/70b16062af08dd1ea1e343f9d88e4f4dc519fe1d))
* **verification:** the gate sends only the reviewer's findings, never a person's draft comments ([9bf00cd](https://github.com/frostlogic-ab/oIDE/commit/9bf00cddc1a9e601e7e21b7e5611e55b43a13ed0))


### Chores

* prepare the 1.0.0 release ([b90a198](https://github.com/frostlogic-ab/oIDE/commit/b90a198dfbd6263551acd6bc41b8cb0b0f91f069))

## [0.12.0](https://github.com/frostlogic-ab/oIDE/compare/v0.11.0...v0.12.0) (2026-12-01)


### Added

* **artifacts:** ask before an artifact preview loads from a site ([#135](https://github.com/frostlogic-ab/oIDE/issues/135)) ([caee540](https://github.com/frostlogic-ab/oIDE/commit/caee540462284bf17e6d68b0d3d7b1e294fd6a05))
* comment on an agent's plan and send the comments together ([#124](https://github.com/frostlogic-ab/oIDE/issues/124)) ([f9b07f1](https://github.com/frostlogic-ab/oIDE/commit/f9b07f1994d889a21e912a0589a4e3f420605d4b))
* **files:** fix language-server problems with an agent ([#142](https://github.com/frostlogic-ab/oIDE/issues/142)) ([7f18580](https://github.com/frostlogic-ab/oIDE/commit/7f18580927b9a9f836c51d41eeacc9724e112723))
* one-time teaching tips for the Spawn dock tab and Settings ([#133](https://github.com/frostlogic-ab/oIDE/issues/133)) ([dbf243d](https://github.com/frostlogic-ab/oIDE/commit/dbf243d3fcfaea082fefa286b8a49fb173b3953d))
* one-time teaching tips where user flows are easy to miss ([#139](https://github.com/frostlogic-ab/oIDE/issues/139)) ([fed15f2](https://github.com/frostlogic-ab/oIDE/commit/fed15f2758e767816ad0d7a2ca18712b6c35ed56))
* run Antigravity agents over ACP and group Settings by agent CLI ([#128](https://github.com/frostlogic-ab/oIDE/issues/128)) ([3b17281](https://github.com/frostlogic-ab/oIDE/commit/3b17281aad3f6aae01a1f9f0ad67aafd1e2649ea))
* **settings:** turn Allow Bypass on by default ([#131](https://github.com/frostlogic-ab/oIDE/issues/131)) ([dd9a8fd](https://github.com/frostlogic-ab/oIDE/commit/dd9a8fde90ed658551feddc0f7edd3e33c385977))
* **spawn:** minimize the Spawn dialog to a status bar tab ([#122](https://github.com/frostlogic-ab/oIDE/issues/122)) ([c3b8934](https://github.com/frostlogic-ab/oIDE/commit/c3b893470f177a7a7448b559bda0608c61fbd384))
* treat the ExitPlanMode prompt as a plan approval that starts implementation ([#125](https://github.com/frostlogic-ab/oIDE/issues/125)) ([fe81bf8](https://github.com/frostlogic-ab/oIDE/commit/fe81bf815e6b94cbe5bc1b14a62a3d52c6d6e593))
* **ui:** loading state on Open PR until the browser has the PR page ([#141](https://github.com/frostlogic-ab/oIDE/issues/141)) ([e6d31a5](https://github.com/frostlogic-ab/oIDE/commit/e6d31a5d82853c47329f707e6601d20c1e890257))
* **updates:** show What's new with the changelog after an update ([#140](https://github.com/frostlogic-ab/oIDE/issues/140)) ([8299da6](https://github.com/frostlogic-ab/oIDE/commit/8299da68831e0974a9d5e20f2c864129ed4c6ae6))
* **wall:** right-click menu on projects with git actions, remove and delete ([#127](https://github.com/frostlogic-ab/oIDE/issues/127)) ([2a02a90](https://github.com/frostlogic-ab/oIDE/commit/2a02a9096dad94f8d9c04f6db275c078ecc9dde8))


### Fixed

* answer an agent's AskUserQuestion in a question form ([#123](https://github.com/frostlogic-ab/oIDE/issues/123)) ([a28bbf5](https://github.com/frostlogic-ab/oIDE/commit/a28bbf5b9f3caa006acf07623ff6d7b15b6c6cae))
* **antigravity:** ten fixes from a review of the agy support ([#137](https://github.com/frostlogic-ab/oIDE/issues/137)) ([4e882b3](https://github.com/frostlogic-ab/oIDE/commit/4e882b3969476434a3a6db0a20e4f8a3721375c4))
* **desktop:** Open artifact opens the artifact's Viewer, not only the grid ([#134](https://github.com/frostlogic-ab/oIDE/issues/134)) ([6c1f64b](https://github.com/frostlogic-ab/oIDE/commit/6c1f64bcd11d78a52e397a90cc7d5590cae07d5c))
* **desktop:** run pnpm dev on its own profile beside the installed oIDE ([#129](https://github.com/frostlogic-ab/oIDE/issues/129)) ([cbe7542](https://github.com/frostlogic-ab/oIDE/commit/cbe754294fa3cd149aafb8f1597a497b0516cc1c))
* **desktop:** stop terminal kill on Windows from forking under the runAsNode fuse ([#132](https://github.com/frostlogic-ab/oIDE/issues/132)) ([2ef29b1](https://github.com/frostlogic-ab/oIDE/commit/2ef29b199e360de5261770aaa580ccd2e254e825))
* show the weekly plan window and reset times in the status bar ([#121](https://github.com/frostlogic-ab/oIDE/issues/121)) ([b620a48](https://github.com/frostlogic-ab/oIDE/commit/b620a48fad9723f7fdeed891ce769a9861cba00c))
* **usage:** count each API request once in usage totals ([#143](https://github.com/frostlogic-ab/oIDE/issues/143)) ([f50b762](https://github.com/frostlogic-ab/oIDE/commit/f50b762ad2d7bdb98eb3923541493ba9033c20b3))

## [0.11.0](https://github.com/frostlogic-ab/oIDE/compare/v0.10.0...v0.11.0) (2026-11-30)


### Added

* **site:** track home page button and link clicks as Umami events ([4c87d86](https://github.com/frostlogic-ab/oIDE/commit/4c87d86d945ded0820df075027b9e28238daafd5))


### Fixed

* keep the saved shell PATH when the shell fails early, wait briefly for a fresh one ([cc06c0a](https://github.com/frostlogic-ab/oIDE/commit/cc06c0a1d2d8864427acc07e556262b7bf01a96b))
* save the shell PATH for the next start and harden the shell probe ([fc8cea0](https://github.com/frostlogic-ab/oIDE/commit/fc8cea082fce82cf549e28a2e03ffc2e8a7b226f))
* use the login shell's PATH when oIDE is opened from the Dock or Finder ([3e2b0ca](https://github.com/frostlogic-ab/oIDE/commit/3e2b0ca4e336a8f4313ed4617260118eb0f6fb96))

## [0.10.0](https://github.com/frostlogic-ab/oIDE/compare/v0.9.0...v0.10.0) (2026-11-29)


### Added

* **focus:** suggest the tile's review actions above the composer ([#111](https://github.com/frostlogic-ab/oIDE/issues/111)) ([d4c24f0](https://github.com/frostlogic-ab/oIDE/commit/d4c24f0305f75cb862a1b42eab7258c99ebfaf42))
* **spawn:** let the goal textarea be resized for long prompts ([#112](https://github.com/frostlogic-ab/oIDE/issues/112)) ([7ecd035](https://github.com/frostlogic-ab/oIDE/commit/7ecd035268b2461ec5c43c30d327c44c570d0e3e))


### Fixed

* **git:** ten fixes to the automated pull, merge, push and PR flows ([#108](https://github.com/frostlogic-ab/oIDE/issues/108)) ([68e3991](https://github.com/frostlogic-ab/oIDE/commit/68e3991d1ffd7b695b66663aeed9292474b71f5b))
* **lsp:** fall back to oIDE's TypeScript 5.9 when the workspace has TypeScript 7 ([#110](https://github.com/frostlogic-ab/oIDE/issues/110)) ([d9d91d0](https://github.com/frostlogic-ab/oIDE/commit/d9d91d02183826d756441276340d9bf714b226db))
* ten usability fixes across the header, command bar, Spawn, Files, Artifacts, Marketplace and web mode ([#113](https://github.com/frostlogic-ab/oIDE/issues/113)) ([d6810ba](https://github.com/frostlogic-ab/oIDE/commit/d6810ba58d429dcf08677fd0f6d20daa04226b50))

## [0.9.0](https://github.com/frostlogic-ab/oIDE/compare/v0.8.0...v0.9.0) (2026-11-29)


### Added

* **agents:** apply Max running per Claude Code account ([#94](https://github.com/frostlogic-ab/oIDE/issues/94)) ([670adb8](https://github.com/frostlogic-ab/oIDE/commit/670adb8a9810af8c5af17ff6118db50c2048f5d3))
* **agents:** fix PR merge conflicts and failing CI automatically ([#106](https://github.com/frostlogic-ab/oIDE/issues/106)) ([10d5c8b](https://github.com/frostlogic-ab/oIDE/commit/10d5c8bcb15409b3fb000bea3c2d2c26b079a126))
* **agents:** let agents, including artifact and board agents, start other agents ([#107](https://github.com/frostlogic-ab/oIDE/issues/107)) ([dc84230](https://github.com/frostlogic-ab/oIDE/commit/dc842303599136b940467649d5a29c4ff88124c3))
* **artifacts:** open New artifact on create, with import as a secondary option ([#86](https://github.com/frostlogic-ab/oIDE/issues/86)) ([df00e3a](https://github.com/frostlogic-ab/oIDE/commit/df00e3a1a451ae6354c08c6954759f666ec844b8))
* **files:** optional default editor on install, open files outside projects ([#88](https://github.com/frostlogic-ab/oIDE/issues/88)) ([f3d1716](https://github.com/frostlogic-ab/oIDE/commit/f3d171643cd2ebfb3d596e296d57132bf0b7d6da))
* **files:** preview SVG and raster images, with crop, resize, convert and optimize tools ([#87](https://github.com/frostlogic-ab/oIDE/issues/87)) ([0686903](https://github.com/frostlogic-ab/oIDE/commit/068690376a6a054fded21318c462798b4246632d))
* **files:** preview tabs, as in VS Code ([#103](https://github.com/frostlogic-ab/oIDE/issues/103)) ([afb98ed](https://github.com/frostlogic-ab/oIDE/commit/afb98ed199a10554285e8b6fc86f7d9cc538b4a5))
* **site:** add Umami analytics and session replay to getoide.com ([#101](https://github.com/frostlogic-ab/oIDE/issues/101)) ([0135ea2](https://github.com/frostlogic-ab/oIDE/commit/0135ea2f2e80f79ba2b94a757a24a003fe1ee035))
* **source-control:** rebase or merge when main and origin have diverged ([#84](https://github.com/frostlogic-ab/oIDE/issues/84)) ([65eb2ff](https://github.com/frostlogic-ab/oIDE/commit/65eb2ff0af3b7c1416cccfd54a233712771f2d04))
* ten features that fit oIDE: rename, run again, transcript copy and find, Wall search, shortcuts overlay, question notifications, badge and Do not disturb ([#99](https://github.com/frostlogic-ab/oIDE/issues/99)) ([861703e](https://github.com/frostlogic-ab/oIDE/commit/861703e79551f1ced689f5371a0317d607a04288))
* **wall:** add Discord community invite to the promo card ([#98](https://github.com/frostlogic-ab/oIDE/issues/98)) ([0c63486](https://github.com/frostlogic-ab/oIDE/commit/0c63486fc32928fc37a0426fda835d84a8ef8ea3))
* **wall:** rotating promo card with Marketplace and Product Hunt ([#93](https://github.com/frostlogic-ab/oIDE/issues/93)) ([0a66cd9](https://github.com/frostlogic-ab/oIDE/commit/0a66cd944546eac7eb568981060d5949d76f3292))
* **web:** run oIDE in a web browser, with a docker-compose setup behind basic auth ([#97](https://github.com/frostlogic-ab/oIDE/issues/97)) ([1e8366b](https://github.com/frostlogic-ab/oIDE/commit/1e8366b62ff38a2472bd104186645c2ffc8c9134))


### Fixed

* **accounts:** show the sign-in terminal in a dialog ([#90](https://github.com/frostlogic-ab/oIDE/issues/90)) ([428497c](https://github.com/frostlogic-ab/oIDE/commit/428497ce15cd71afd988258165731a54882e45f0))
* **agents:** keep finished agents ready for review when their idle process ends ([#92](https://github.com/frostlogic-ab/oIDE/issues/92)) ([631f0a9](https://github.com/frostlogic-ab/oIDE/commit/631f0a92560558bf31a0209444ab2943635c70a1))
* **artifacts:** artifact agents end Ready for review, with Commit for repo artifacts ([#102](https://github.com/frostlogic-ab/oIDE/issues/102)) ([03b9694](https://github.com/frostlogic-ab/oIDE/commit/03b9694d3d66ab5689a67df15b1c6ac0750063ee))
* **files:** open new terminals in the project when the checkout's worktree is gone ([#105](https://github.com/frostlogic-ab/oIDE/issues/105)) ([0837bdd](https://github.com/frostlogic-ab/oIDE/commit/0837bdd1a0dde8c05606371207d6af7c51841ea4))
* **review:** land project-folder agents with Commit, Push and Archive ([c36d5d5](https://github.com/frostlogic-ab/oIDE/commit/c36d5d5d349bc7bdcca8ec316a006485324be9b1))
* **source-control:** show Push on a diverged branch ([#104](https://github.com/frostlogic-ab/oIDE/issues/104)) ([960ad4e](https://github.com/frostlogic-ab/oIDE/commit/960ad4e68e78084a8127cfef1d44df378aea2ec0))
* ten defects from a codebase review (launch races, path guards, keymap, IME, store) ([#95](https://github.com/frostlogic-ab/oIDE/issues/95)) ([9ee8398](https://github.com/frostlogic-ab/oIDE/commit/9ee839847c6a3dbdaf67c97193cc2c4ec8e651a7))
* **usage:** scroll the Usage page inside its own pane, not the whole window ([#83](https://github.com/frostlogic-ab/oIDE/issues/83)) ([2449e97](https://github.com/frostlogic-ab/oIDE/commit/2449e974d26a4e5cfa35f8fc4d091e3e8d75edb7))


### Performance

* **artifacts:** cached design snapshots and doc excerpts for grid thumbnails ([#91](https://github.com/frostlogic-ab/oIDE/issues/91)) ([3f7b8a1](https://github.com/frostlogic-ab/oIDE/commit/3f7b8a1ab192965fe5065cbdf21d20be0e5c40d9))
* fix 10 hot-path performance issues across agents, store, git and the renderer ([#96](https://github.com/frostlogic-ab/oIDE/issues/96)) ([7be6cc2](https://github.com/frostlogic-ab/oIDE/commit/7be6cc2515da989895dc6a34cabe3a7335c49b58))

## [0.8.0](https://github.com/frostlogic-ab/oIDE/compare/v0.7.0...v0.8.0) (2026-11-28)


### Added

* **accounts:** run agents on several Claude Code accounts, with per-account usage in the status bar ([#71](https://github.com/frostlogic-ab/oIDE/issues/71)) ([a2b1ff6](https://github.com/frostlogic-ab/oIDE/commit/a2b1ff6f272709b468d27a1c1d7fd9877d1b426a))
* **artifacts:** kanban boards that people and agents work together ([#76](https://github.com/frostlogic-ab/oIDE/issues/76)) ([810e57a](https://github.com/frostlogic-ab/oIDE/commit/810e57ad12c014413b82e531e04990296dc302dc))
* **attachments:** click a pending image's thumbnail to preview it ([#79](https://github.com/frostlogic-ab/oIDE/issues/79)) ([4ea0b1c](https://github.com/frostlogic-ab/oIDE/commit/4ea0b1cc7c0795c6f65829a43c4a32baf21500fb))
* **files:** grey out git-ignored files and folders in the tree ([#70](https://github.com/frostlogic-ab/oIDE/issues/70)) ([ba758ef](https://github.com/frostlogic-ab/oIDE/commit/ba758ef7b0426a288a4b6efd879d2100acca6ded))
* **files:** offer to install missing language servers, and ship the common ones ([#68](https://github.com/frostlogic-ab/oIDE/issues/68)) ([42592ff](https://github.com/frostlogic-ab/oIDE/commit/42592ff4c8f643887f8100cdbea00f075a2f70de))
* **files:** show newer npm versions inline in package.json, click to start an upgrade agent ([#75](https://github.com/frostlogic-ab/oIDE/issues/75)) ([3084dd6](https://github.com/frostlogic-ab/oIDE/commit/3084dd6e1382ea74655de39c1795b8a81337a536))
* **files:** show the command-bar trigger in the Files header for quick file search ([#81](https://github.com/frostlogic-ab/oIDE/issues/81)) ([06f1902](https://github.com/frostlogic-ab/oIDE/commit/06f19028b0b450f8167c9baa489174eaa9f97818))
* **shell:** native macOS menu bar with File, Edit, View, Agent, Window and Help ([#73](https://github.com/frostlogic-ab/oIDE/issues/73)) ([45aedf0](https://github.com/frostlogic-ab/oIDE/commit/45aedf0af26474859ff32edf03af66db6fdb7f43))
* **ui:** restyle toasts as dark cards that match the app's design ([#80](https://github.com/frostlogic-ab/oIDE/issues/80)) ([b544521](https://github.com/frostlogic-ab/oIDE/commit/b544521651612fe74226ae8b850691a75617fe9d))
* **usage:** open a Usage screen from Tokens today ([#65](https://github.com/frostlogic-ab/oIDE/issues/65)) ([1f4ad78](https://github.com/frostlogic-ab/oIDE/commit/1f4ad78649809ca38db155dc238f766b452a70c5))


### Fixed

* **files:** make the editor context menu opaque ([#66](https://github.com/frostlogic-ab/oIDE/issues/66)) ([f2bf1c3](https://github.com/frostlogic-ab/oIDE/commit/f2bf1c3c19106750072540d61bf98a7bb2f1199e))
* **git:** ignore EPIPE when git exits before reading stdin ([#72](https://github.com/frostlogic-ab/oIDE/issues/72)) ([59113e7](https://github.com/frostlogic-ab/oIDE/commit/59113e7ece0bb5341347e27fdf650c926dcad763))
* **git:** recount an agent's diff right after committing its pending work ([#74](https://github.com/frostlogic-ab/oIDE/issues/74)) ([0a67a5e](https://github.com/frostlogic-ab/oIDE/commit/0a67a5e4a2b0ab51644c20ff5614bface2c22e11))
* **source-control:** open a worktree row's ··· menu outside the project card ([#78](https://github.com/frostlogic-ab/oIDE/issues/78)) ([ff1f49b](https://github.com/frostlogic-ab/oIDE/commit/ff1f49b7e6b77d2c9355ecddf99de955faaf11e6))
* ten usability fixes across the renderer ([#77](https://github.com/frostlogic-ab/oIDE/issues/77)) ([4ea40a5](https://github.com/frostlogic-ab/oIDE/commit/4ea40a5425b2abd810abac191f7c71a0effabea3))

## [0.7.0](https://github.com/frostlogic-ab/oIDE/compare/v0.6.0...v0.7.0) (2026-11-27)


### Added

* **files:** close the Files tree legend with an × in its corner ([#50](https://github.com/frostlogic-ab/oIDE/issues/50)) ([1dec6f9](https://github.com/frostlogic-ab/oIDE/commit/1dec6f9955b7f57cdc8d69d9f022fb1b33b742b4))
* **files:** keep the tab bar to file names, move file status below the editor ([#62](https://github.com/frostlogic-ab/oIDE/issues/62)) ([e2edac3](https://github.com/frostlogic-ab/oIDE/commit/e2edac320b089f27d924715a073ccda24a65dcc9))
* **files:** language servers in the Files editor ([#53](https://github.com/frostlogic-ab/oIDE/issues/53)) ([d213c00](https://github.com/frostlogic-ab/oIDE/commit/d213c001ee2ddecd785123c0a407cf6171458ee5))
* **files:** minimap with a draggable slider in the Files editor ([#49](https://github.com/frostlogic-ab/oIDE/issues/49)) ([a789ae3](https://github.com/frostlogic-ab/oIDE/commit/a789ae30e5c3494bbaf258bbbf2ae51c9a144bbb))
* **files:** open changed files on their changes, unified or side by side ([#51](https://github.com/frostlogic-ab/oIDE/issues/51)) ([193dfe4](https://github.com/frostlogic-ab/oIDE/commit/193dfe49da29c1d89beef5aef42658936b894f23))
* **files:** show only the file name on editor tabs ([#52](https://github.com/frostlogic-ab/oIDE/issues/52)) ([689b266](https://github.com/frostlogic-ab/oIDE/commit/689b266a1476a18cc6bc0f1d6c4873c0b204fefb))
* **shell:** drop the agent counters from the Wall and Focus header ([#63](https://github.com/frostlogic-ab/oIDE/issues/63)) ([72a12b6](https://github.com/frostlogic-ab/oIDE/commit/72a12b6c215ca6247db574b74332edbcda81e68e))
* **shell:** mouse back / forward buttons navigate screen history ([#56](https://github.com/frostlogic-ab/oIDE/issues/56)) ([fa4d655](https://github.com/frostlogic-ab/oIDE/commit/fa4d655d1f85508f26793a72079a642bb2f297f1))
* **shell:** open several windows on one profile ([#55](https://github.com/frostlogic-ab/oIDE/issues/55)) ([8becaa4](https://github.com/frostlogic-ab/oIDE/commit/8becaa41375e57e4ed7ea5128c0779a5edce5f84))
* **terminal:** copy and paste in terminals, from the keyboard and a right-click menu ([#54](https://github.com/frostlogic-ab/oIDE/issues/54)) ([f9e52ff](https://github.com/frostlogic-ab/oIDE/commit/f9e52ff3507467a9cf0bed04149cbd3c12b28cda))


### Fixed

* **agents:** replies to idle agents respect Max running ([#59](https://github.com/frostlogic-ab/oIDE/issues/59)) ([c309e98](https://github.com/frostlogic-ab/oIDE/commit/c309e989b12d6b2ce6a278a4a859c93f1d8336f2))
* **agents:** show Running when a subagent report wakes the lead ([#60](https://github.com/frostlogic-ab/oIDE/issues/60)) ([39f18b7](https://github.com/frostlogic-ab/oIDE/commit/39f18b76f21f866f47aabc63ccfff05c16af5fa2))
* **artifacts:** show live thumbnails on the Artifacts grid and the Wall aside ([#57](https://github.com/frostlogic-ab/oIDE/issues/57)) ([b85304f](https://github.com/frostlogic-ab/oIDE/commit/b85304f1554b3bb4c3677ed57698daacdb8da0a8))
* **telemetry:** one Umami session per install across launches and upgrades ([#46](https://github.com/frostlogic-ab/oIDE/issues/46)) ([8a766c3](https://github.com/frostlogic-ab/oIDE/commit/8a766c3e832e17c70b9172375fcea8da4dbf9111))
* ten usability fixes across Spawn, Wall, Review, Source control, Files, Settings and Extensions ([#58](https://github.com/frostlogic-ab/oIDE/issues/58)) ([7416b4e](https://github.com/frostlogic-ab/oIDE/commit/7416b4eaded2fe4943124db2524f8d81257d7917))
* **ui:** drop "by Frostlogic" from header logos; app logo opens getoide.com ([#64](https://github.com/frostlogic-ab/oIDE/issues/64)) ([fd3d905](https://github.com/frostlogic-ab/oIDE/commit/fd3d905503c79ad6fb0abb6f440ad9f2d12628a6))
* **ui:** highlight menu items under the pointer ([#47](https://github.com/frostlogic-ab/oIDE/issues/47)) ([6084a2b](https://github.com/frostlogic-ab/oIDE/commit/6084a2bdf8c421737a3215347534bf87354dd87d))
* **wall:** scroll long subagent lists instead of stretching the tile ([#61](https://github.com/frostlogic-ab/oIDE/issues/61)) ([93f3d61](https://github.com/frostlogic-ab/oIDE/commit/93f3d61710a191f9c4e003d92a2680ad2fe6dc25))

## [0.6.0](https://github.com/frostlogic-ab/oIDE/compare/v0.5.1...v0.6.0) (2026-11-27)


### Added

* **desktop:** fetch projects automatically and offer Pull in the Projects sidebar ([#38](https://github.com/frostlogic-ab/oIDE/issues/38)) ([f379f42](https://github.com/frostlogic-ab/oIDE/commit/f379f42c967abfdb08b5d020638d2efdc4b89831))
* **files:** close tabs from a tab context menu and with middle click ([#41](https://github.com/frostlogic-ab/oIDE/issues/41)) ([0790c4e](https://github.com/frostlogic-ab/oIDE/commit/0790c4e516f73335f241aafd93bc274e828193fc))
* **files:** git colours in the Files tree and Discard changes ([#43](https://github.com/frostlogic-ab/oIDE/issues/43)) ([c4da2f6](https://github.com/frostlogic-ab/oIDE/commit/c4da2f6502f4bcea8a46841d58691c1a6d83984f))
* **files:** manage files from the tree context menu (new, rename, copy, move, delete) ([#34](https://github.com/frostlogic-ab/oIDE/issues/34)) ([759211e](https://github.com/frostlogic-ab/oIDE/commit/759211eeb37d31a258bf4004ba636616b5d69102))
* **files:** preview Markdown files, edit them beside a live preview ([#39](https://github.com/frostlogic-ab/oIDE/issues/39)) ([ff751b3](https://github.com/frostlogic-ab/oIDE/commit/ff751b36c829209c7afd03745ca8ecdac2d2d3e4))
* **files:** run project scripts from the tree and use several terminals ([#40](https://github.com/frostlogic-ab/oIDE/issues/40)) ([8d620bf](https://github.com/frostlogic-ab/oIDE/commit/8d620bf745f83c70168e586fef637585ee592305))
* **site:** show "by Frostlogic" under oIDE in the website headers ([#45](https://github.com/frostlogic-ab/oIDE/issues/45)) ([a2c2f1f](https://github.com/frostlogic-ab/oIDE/commit/a2c2f1fd7e83e1433d2941132fb224ac7eeed039))
* **telemetry:** send the oIDE version on app_started ([#35](https://github.com/frostlogic-ab/oIDE/issues/35)) ([4ac2aae](https://github.com/frostlogic-ab/oIDE/commit/4ac2aaef4878bdebeaf666b7bb7ad8e697f55592))
* **updates:** download updates automatically, install on quit, header Update button ([#36](https://github.com/frostlogic-ab/oIDE/issues/36)) ([4705df7](https://github.com/frostlogic-ab/oIDE/commit/4705df75310b013ff4c452d058a3b5d4965c07db))


### Fixed

* **desktop:** tidy New project dialog spacing and stop horizontal scroll ([#42](https://github.com/frostlogic-ab/oIDE/issues/42)) ([d208035](https://github.com/frostlogic-ab/oIDE/commit/d208035ad7e906bd7db749589b0031216947f368))
* **wall:** wrap tile footer buttons by group on narrow tiles ([#44](https://github.com/frostlogic-ab/oIDE/issues/44)) ([9ce3587](https://github.com/frostlogic-ab/oIDE/commit/9ce35876e0d362b2155618315342156a84fc9335))

## [0.5.1](https://github.com/frostlogic-ab/oIDE/compare/v0.5.0...v0.5.1) (2026-11-27)


### Fixed

* **artifacts:** focus the open view's heading in the opening commit ([#32](https://github.com/frostlogic-ab/oIDE/issues/32)) ([9cfe1dd](https://github.com/frostlogic-ab/oIDE/commit/9cfe1dd69e9023b35856b75540a6cbefbaa4c889))

## [0.5.0](https://github.com/frostlogic-ab/oIDE/compare/v0.4.0...v0.5.0) (2026-11-27)


### Added

* **artifacts:** work on artifacts with an agent in the open view ([#31](https://github.com/frostlogic-ab/oIDE/issues/31)) ([8c32f37](https://github.com/frostlogic-ab/oIDE/commit/8c32f37db0379c1d427d10abf6bf6a975b1854cd))
* **desktop:** show CI checks status next to an agent's pull request ([#30](https://github.com/frostlogic-ab/oIDE/issues/30)) ([5f211ca](https://github.com/frostlogic-ab/oIDE/commit/5f211caa6eff3e5c81ac9aa78d5f50b5bb8da496))
* **wall:** remove the redundant "Next that needs you" header button ([4ce1dd2](https://github.com/frostlogic-ab/oIDE/commit/4ce1dd28c3255fa1cacf90c1c2377db5c44eb8f4))
* **wall:** remove the redundant "Next that needs you" header button ([00229aa](https://github.com/frostlogic-ab/oIDE/commit/00229aa47eebe1e50513011ff1d415a153c7ea1b))


### Fixed

* **desktop:** installed app no longer shows a blank taskbar icon on Windows ([12a180f](https://github.com/frostlogic-ab/oIDE/commit/12a180f5546b73e1351479d8919562aeed252aa4))
* **desktop:** installed app no longer shows a blank taskbar icon on Windows ([449b366](https://github.com/frostlogic-ab/oIDE/commit/449b3660f8b92126f08abf1ccb035c197a41d4a9))
* **windows:** notifications come from oIDE, not Electron ([#26](https://github.com/frostlogic-ab/oIDE/issues/26)) ([334f57e](https://github.com/frostlogic-ab/oIDE/commit/334f57e3b663709914f47c2f91a1308ca7afd935))
* **worktrees:** oIDE no longer keeps deleted worktree folders open on Windows ([2a81d16](https://github.com/frostlogic-ab/oIDE/commit/2a81d16712878ab87a257db1b9e69d98f46a828f))
* **worktrees:** oIDE no longer keeps deleted worktree folders open on Windows ([c46655e](https://github.com/frostlogic-ab/oIDE/commit/c46655e6f7729fa095c066796dcfddb48789901d))

## [0.4.0](https://github.com/frostlogic-ab/oIDE/compare/v0.3.0...v0.4.0) (2026-11-26)


### Added

* **ui:** show "by Frostlogic" under the oIDE logo in the header ([9ac9956](https://github.com/frostlogic-ab/oIDE/commit/9ac995600d28e66e261e21bf2f47a65b3a39c602))
* **ui:** show "by Frostlogic" under the oIDE logo in the header ([4f448d8](https://github.com/frostlogic-ab/oIDE/commit/4f448d80ce28c09133857529969874916675eadb))


### Fixed

* address review findings on recorder Esc, env row focus, drop refusal, draft test isolation ([117f460](https://github.com/frostlogic-ab/oIDE/commit/117f460785700d4b3c2916755cd15171c5790787))
* address second review round ([d3dcc73](https://github.com/frostlogic-ab/oIDE/commit/d3dcc733d35c5e735b13d193af8598483cbed1cb))
* address third review's minor findings ([0f442a8](https://github.com/frostlogic-ab/oIDE/commit/0f442a836288746d0bf2cbc8aba1a3ae7a91a2fd))
* **artifacts:** a stray scrim click no longer discards a filled-in New artifact dialog ([16373dd](https://github.com/frostlogic-ab/oIDE/commit/16373dda16ca0152f8fb682a4a2a824550507ade))
* **artifacts:** address review findings on kept drafts ([3802fe2](https://github.com/frostlogic-ab/oIDE/commit/3802fe2b988dcf7e5411c425b3af44c37bd1622e))
* **artifacts:** unsaved edits survive leaving the Artifacts screen ([6e06fda](https://github.com/frostlogic-ab/oIDE/commit/6e06fda9623179c5ebef478605ec6cfbc6806511))
* **extensions:** a settings reload no longer discards what the user is typing ([18584e5](https://github.com/frostlogic-ab/oIDE/commit/18584e5094ff65a193fcd49996b68ff117e6d40a))
* **focus:** keep a half-typed message per agent across agent and screen switches ([5cf313b](https://github.com/frostlogic-ab/oIDE/commit/5cf313b94605e809cafd884316dde2470a28bf5b))
* **marketplace:** keep typed custom-extension input, removable env rows, honest drop zone, search across categories ([dd358e2](https://github.com/frostlogic-ab/oIDE/commit/dd358e22a1ed8cbfd299051967bc5850c7eeccec))
* **review:** escape the draft-key separator so UnifiedDiff.tsx stays a text file ([6642131](https://github.com/frostlogic-ab/oIDE/commit/66421316531f977b4817dbb6ef36d1b18364dbdd))
* **review:** go to Source control after a local merge; archived agents are not 'gone' ([6961212](https://github.com/frostlogic-ab/oIDE/commit/6961212207b94758dc8ae26a2f57fff00df87d72))
* **review:** keep half-written line comments when another line or file is opened ([5bb2fc1](https://github.com/frostlogic-ab/oIDE/commit/5bb2fc19b0238774d5d4ed0323e479ee68b0b4d6))
* second usability pass: kept drafts, safer dialogs, Marketplace search and Review after merge ([0964651](https://github.com/frostlogic-ab/oIDE/commit/0964651a4d0e9e37b3f77ae042c064923c814d16))
* **settings:** Tab leaves the shortcut recorder; focus returns to Change afterwards ([6e3ea21](https://github.com/frostlogic-ab/oIDE/commit/6e3ea21fa874b77e5c64d5f2c9ff6247dfbabf7f))
* **source-control:** keep the commit dialog open while a commit is in flight ([3ab57b0](https://github.com/frostlogic-ab/oIDE/commit/3ab57b0872b9f6b8b7c8cf936387aa13af2605d7))

## [0.3.0](https://github.com/frostlogic-ab/oIDE/compare/v0.2.0...v0.3.0) (2026-11-26)


### Added

* **site:** download buttons link to the latest installer for each OS ([a76cf48](https://github.com/frostlogic-ab/oIDE/commit/a76cf48a207826d080133d533c557fc4f971305a))
* **site:** download buttons link to the latest installer for each OS ([6b9d678](https://github.com/frostlogic-ab/oIDE/commit/6b9d67859d8e73d0bd93634ee41dae1a678021f6))
* **source-control:** revert uncommitted changes on the main checkout ([66ddf27](https://github.com/frostlogic-ab/oIDE/commit/66ddf2773877ac63df6fa4a8673c4fa64a3789e2))
* **source-control:** revert uncommitted changes on the main checkout ([71d32a6](https://github.com/frostlogic-ab/oIDE/commit/71d32a64681eb250bd2775d72eec0761902e84e1))


### Fixed

* address review findings on the usability fixes ([108d17c](https://github.com/frostlogic-ab/oIDE/commit/108d17c94a218366f4a0d4df184cad0b8d5ab869))
* **agent-core:** never launch an agent whose custom model was removed ([01950f6](https://github.com/frostlogic-ab/oIDE/commit/01950f64aa64b383f5141e0ffc083b3eaea6a1c7))
* **agent-core:** reject a removed custom model at spawn, before any worktree ([02510a2](https://github.com/frostlogic-ab/oIDE/commit/02510a24c1cc957afdfa1f29c4ad8b37f64a520e))
* **files:** retry a folder that failed to load instead of staying broken ([9bf023a](https://github.com/frostlogic-ab/oIDE/commit/9bf023a1a1bdac7a413e1e4772cfe854995ef7f0))
* **files:** unsaved edits keep their marker and close warning after leaving Files ([6a123ec](https://github.com/frostlogic-ab/oIDE/commit/6a123eca4dffb48e4f2685d02d83ca8764895092))
* **focus:** artifact picker closes with Esc and its own button, returns focus ([a01c0e7](https://github.com/frostlogic-ab/oIDE/commit/a01c0e70dbc27bf9e50278360d45f1419a6002fa))
* **focus:** explain why Resume is blocked and hide Pause where it does nothing ([a327b0f](https://github.com/frostlogic-ab/oIDE/commit/a327b0fe0d60f64530a8395183bee1360651be12))
* **focus:** show the real allow/deny shortcuts on the permission prompt ([aec6dda](https://github.com/frostlogic-ab/oIDE/commit/aec6dda4afbe43c7b26d05bafaf973850d17d56a))
* **licenses:** generate identical notices on every OS ([d36c311](https://github.com/frostlogic-ab/oIDE/commit/d36c3117657affe6a5414a27e1dcf279d65aa35a))
* **licenses:** generate identical notices on every OS ([df949cf](https://github.com/frostlogic-ab/oIDE/commit/df949cfee1b692a01d01e6566d9f6618d19ad664))
* **licenses:** make notices identical on every OS so the macOS release build passes ([2c734c3](https://github.com/frostlogic-ab/oIDE/commit/2c734c3b6e553e1df6b9c14e73292c0bc3c91631))
* **review:** send-feedback button follows pending comments and cannot resend nothing ([2220424](https://github.com/frostlogic-ab/oIDE/commit/22204249efad8fdeae6908d738cbee0fbc309072))
* **review:** show a retryable error when the diff fails instead of "No changes yet" ([f95f6c2](https://github.com/frostlogic-ab/oIDE/commit/f95f6c202442f401af86c0b1a71ab4e201867b6e))
* **review:** show Push to pull request only when there is something to push ([93c0599](https://github.com/frostlogic-ab/oIDE/commit/93c0599c76ebada896f39de7a4992eb79db63dd8))
* **review:** show Push to pull request only when there is something to push ([99a8dcc](https://github.com/frostlogic-ab/oIDE/commit/99a8dcc033be827363054e0c52928396cfe4e70d))
* **settings:** confirm before removing a model, deleting a technique or resetting shortcuts ([64e4070](https://github.com/frostlogic-ab/oIDE/commit/64e407069acb27526d71d33599e3cc3118151f5d))
* **shell:** command bar keeps a valid selection while file results load ([9590cf7](https://github.com/frostlogic-ab/oIDE/commit/9590cf73f518cccfe35978310b2e4b16f176b0f1))
* **spawn:** keep the typed goal on stray clicks and Esc, wait for attachments ([43f7016](https://github.com/frostlogic-ab/oIDE/commit/43f7016b69e4acf0afcaee98a57575850650063c))
* ten usability fixes across Focus, Spawn, Files, Review and Settings ([971241c](https://github.com/frostlogic-ab/oIDE/commit/971241ca20b296fd41d7e65862537f3a78f32a3b))
* **updates:** address review: empty releases feed, stuck drafts, lockfile drift ([4967f4b](https://github.com/frostlogic-ab/oIDE/commit/4967f4b870f7843471b0d4afeaa6298d7a8365c6))
* **updates:** keep the Windows portable zip off the updater; clearer check failures ([d30cb9a](https://github.com/frostlogic-ab/oIDE/commit/d30cb9aa3c6f735fd76479b231eb3b7cd451e3e5))
* **updates:** unblock the macOS release build and verify the update feed before publishing ([89eaad8](https://github.com/frostlogic-ab/oIDE/commit/89eaad8aa8c1805e49984f0265bc55d2c5080978))

## [0.2.0](https://github.com/frostlogic-ab/oIDE/compare/v0.1.0...v0.2.0) (2026-11-26)


### Added

* **agent-core:** agents sync their branch with the base at start and before review ([2cdb54f](https://github.com/frostlogic-ab/oIDE/commit/2cdb54f1f6963bf102fb23d307a3c8402bd23dc4))
* archive instead of PR when nothing to push ([a039289](https://github.com/frostlogic-ab/oIDE/commit/a039289c52aa7baafc09a71b7c66fe98a0e7375c))
* follow project conventions when creating PRs ([d69ad56](https://github.com/frostlogic-ab/oIDE/commit/d69ad56442769bf94319dfb44277982a78e53ad5))
* **git:** implement auto-stash functionality during merges ([1801249](https://github.com/frostlogic-ab/oIDE/commit/18012491580eb404ca2acc3916e927e1d354acac))
* open pull requests that follow the project's own conventions ([e9fd936](https://github.com/frostlogic-ab/oIDE/commit/e9fd936e0cd510e926d52f139105281c531eadde))
* **review:** push follow-up work to an open pull request ([99d0957](https://github.com/frostlogic-ab/oIDE/commit/99d0957fe7b4cbcbd6f084daa974a915a983b78a))
* **review:** push follow-up work to an open pull request ([077e55a](https://github.com/frostlogic-ab/oIDE/commit/077e55afb0b2813d391481b0358ff208dec97a4a))


### Fixed

* **agent-core:** status-only follow-ups return to Ready for review ([183de3c](https://github.com/frostlogic-ab/oIDE/commit/183de3ce107361a3a2907307595b2dca6de1d2c2))
* **agent-core:** status-only follow-ups return to Ready for review ([f0adb5a](https://github.com/frostlogic-ab/oIDE/commit/f0adb5a6fdc7173e44a796d7553f2ac5b3ef30fa))
* **diagnostics:** never put a raw userData path in the report; fix e2e races ([ef85bbe](https://github.com/frostlogic-ab/oIDE/commit/ef85bbe187ca2c439ada1f2c94ebbe0f24ad564b))
* **files:** Enter no longer runs the same search twice; fix editor test race ([e031715](https://github.com/frostlogic-ab/oIDE/commit/e031715408b5276304cf399c40ba9518898f6010))
* fix CSP eval error in artifact preview ([9db87d6](https://github.com/frostlogic-ab/oIDE/commit/9db87d6ddc7fa7164c9460ed13e5af4af61609b2))
* let artifact previews run claude.ai Design exports (allow eval in artifact CSP) ([63df1f7](https://github.com/frostlogic-ab/oIDE/commit/63df1f7c1b48a204de37c8f133b63c455b9c7764))
* make CI green on main (SEC-34 check, Windows holder scan, diagnostics redaction, test races) ([c073c04](https://github.com/frostlogic-ab/oIDE/commit/c073c04676626271ac14d8b74490e792da23e0bc))
* **reliability:** stop the Windows holder scan from autoloading modules ([277bb5c](https://github.com/frostlogic-ab/oIDE/commit/277bb5ceb7d1840b53248486de9105b4177b2ebf))


### Security

* custom model env allow-list with value checks, unspoofable confirmations ([896ca5d](https://github.com/frostlogic-ab/oIDE/commit/896ca5d025354361611aa81319531e5564e42ff3))
* restrict custom model env, bind keys to env, dedicated CLI picker ([ea5cbd9](https://github.com/frostlogic-ab/oIDE/commit/ea5cbd998bd5a6221eb9e3fc08cc8f50190fcbad))

## 0.1.x (after 0.1.0, before automated releases)

Hand-written notes for the work that landed between the internal 0.1.0 build and the first release
cut by release-please. It ships in that first release.

### Added

- Opt-in usage analytics and crash and error reports (Umami), sent from the main process only: a
  first-run question, two switches in Settings › Privacy (both off by default), `DO_NOT_TRACK` and
  `OIDE_TELEMETRY=0` respected, no code, prompts, paths or project information ever sent. See
  [PRIVACY.md](PRIVACY.md).
- Auto-update through electron-updater on GitHub Releases, with stable and beta channels and a
  Settings › Updates section (channel, check now, current version, last check). Updates never install
  without consent and are off in development builds.
- Release CI: tag-driven Windows, macOS and Linux builds to a draft GitHub Release, with signing and
  notarization steps that run only when the signing secrets exist.
- Nightly real-CLI smoke job (opt-in, self-hosted runner) and a weekly CLI compatibility job that
  records fresh fixtures and opens an issue on drift; Dependabot and CodeQL.
- Documentation site (VitePress) with a user guide and an extension author guide.
- Open-source project files: Code of Conduct (Contributor Covenant 2.1), issue and pull request
  templates, this changelog, generated `THIRD_PARTY_NOTICES.md` (shipped in packaged builds, checked in
  CI with `pnpm licenses:check`) and an original app icon.
- Artifact editors: embedded Excalidraw for whiteboards (supersedes ADR 0005), Monaco for docs and
  designs, compare any two versions, rename and delete, and conflict handling when an agent saves
  while you have unsaved edits.
- Extension UI contribution points wired: panels (sandboxed `oide-ext://` frames), commands,
  Settings › Extensions, themes, techniques, deploy targets and artifact types (ADRs 0008, 0009;
  `languages` is deferred).
- Toasts, a live status bar, a shortcuts editor, `/` slash commands and the Review comment side
  (ADRs 0006 and 0007, store migration 2).
- Reliability: per-service crash isolation, rotating redacted logs, Settings › Diagnostics, ordered
  shutdown and Windows process-tree cleanup.
- Milestone gate tests for M2 to M6 (`test/gates/`) and an end-to-end gate spec.

### Security

- All core findings of the 2026-11-24 review are fixed (SEC-01 to SEC-31; one accepted risk), including
  a custom model env allow-list with value checks and confirmations a renderer cannot spoof.
- Local merge now keeps uncommitted worktree changes (review blocker B1).

## [0.1.0] - 2026-11-24

First internal build. Not signed, not published.

### Added

- **Foundations**: pnpm monorepo, hardened Electron shell (context isolation, sandbox, no Node in the
  renderer, strict CSP, blocked navigation, Electron fuses), Zod-validated IPC contract in
  `@oide/protocol`, `node:sqlite` store with migrations and backups, CI on Windows, macOS and Linux,
  unsigned installers (NSIS, zip, dmg, AppImage, deb, rpm).
- **Agents**: the user's own Claude Code CLI driven over stream-json (`ClaudeCliDriver`), parser,
  supervisor with a queue and "Max running", subagent tracking through `parent_tool_use_id`, interrupt
  and permission-mode control requests, `/compact`, resume after restart, plan usage from rate-limit
  events. Verified against real CLI 2.1.325; tests run against `tools/fake-claude`.
- **oIDE MCP server**: permission prompt tool, `submit_for_review`, and `artifacts.*` tools.
- **Screens**: Wall (tiles, inline permission prompts, J/K/N), Spawn (presets, routed subagents,
  techniques, up to six attempts), Focus (transcript, subagent tree, composer, inspector), Source
  control, Review (inline comments back to the agent, PRs via `gh`, local merge), Files (Monaco with
  agent attribution), Artifacts (local designs, docs, whiteboards with history), Marketplace and Settings.
- **Git**: one worktree and `oide/<slug>` branch per agent, overlap detection, merge-tree conflict
  prediction, worktree cleanup and orphan detection.
- **Extensions**: `@oide/extension-api`, manifest schema, extension host in utility processes, MCP tools
  with `read` / `ask` risk labels, installer with integrity check and no install scripts, Add custom (MCP
  URL with OAuth, import from other apps, local command, folder or git), marketplace index tooling and
  the built-in git, browser-preview and themes extensions.
- **Settings and trust**: all Settings sections, custom model endpoints with keys in the OS keychain,
  model version pinning, project `.oide/` files, workspace trust and Bypass guard rails.
- **Product wiki** in `docs/wiki/` and ADRs 0001 to 0004.

### Security

- Adversarial security, brief-conformance and design-conformance reviews before release
  ([review-security](docs/wiki/pages/review-security.md)). Fixed the extension and custom-tool
  findings (native confirmations, origin-bound credentials, per-agent proxy secrets, project-scoped
  artifact reads); core findings were still open in this build (fixed since, see 0.1.x).

### Known issues

- Merging a worktree locally ignored uncommitted worktree changes (review blocker B1; fixed since).
- Extension UI contribution points (panels, themes, techniques, languages, deploy targets, artifact
  types) were not wired yet (wired since, except `languages`).
- Builds are unsigned: Windows SmartScreen warns, and macOS needs a right-click › Open.

[0.1.0]: https://github.com/frostlogic-ab/oIDE/releases/tag/v0.1.0
