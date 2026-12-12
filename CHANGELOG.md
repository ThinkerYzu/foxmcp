# Changelog

All notable changes to FoxMCP will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Direct binary screenshot uploads to the requesting MCP frontend, allowing
  images beyond the WebSocket payload limit. Files stream to disk and replace
  destinations only after upload and capture acknowledgement succeed.
- Capture filters for HTTP methods, resource types, minimum status and failures,
  plus a strict `requests_list_captured` limit and returned-request count.
- A `redirects` array of follow-on requests in captured summaries and content
  reads, with URL, method, status, destination and failure. Original URL/method
  and initial response status/destination stay at the top level.

### Changed

- Screenshot control requests require an upload grant. Inline data-URL replies
  and their compatibility path are removed; the extension replies only after
  the receiver acknowledges completed reception.
- Predefined `.py` scripts use the server's Python interpreter on every platform.
  Readable Python files are discoverable and runnable without a shebang or
  executable permission; shell script behavior is preserved.

- Enforce fixed tool counts and complete archive tool coverage during release
  rehearsals and tagged releases, while ordinary CI keeps functional checks
  running without blocking tool additions on catalog totals.

### Fixed

- Keep the Firefox connection open when large tab inventories exceed 1 MiB.
  Incoming Firefox WebSocket messages are limited to 64 MiB, and incoming
  local proxy requests retain their existing limit.
- Direct server launches discover shipped predefined scripts from the
  installation directory. Explicit script-directory settings still take
  precedence, and an empty setting disables scripts.
- Return capture errors for screenshot upload deadlines on Python 3.10 as well
  as newer runtimes, preserving destination files and transfer cleanup.
- Select redirected request chains by their initial URL, method and resource
  type, independently of other monitors. Capture network events once and keep
  response content associated with the final observed hop.

- Validate monitoring capture options, reject unsupported fields, honor the
  request-body toggle and isolate body policies across overlapping monitors.
  Content reads now require the request to belong to the selected monitor.

## [1.7.0] - 2026-11-07

### Added

- Official MCP Registry metadata and release publishing after PyPI succeeds.
  Manual release rehearsals validate the entry without publishing.

- Optional per-tab/origin consent for raw and predefined agent scripts, controlled
  by a default-off extension toggle. Sequential prompts activate each target tab
  and focus its window, with a 60-second decision deadline. Firefox Desktop 149+
  opens the toolbar popup automatically; older Firefox uses a toolbar-click
  fallback. Decisions reset on origin changes, tab closure and browser/extension
  restart. Toggle changes wait for pending injections to finish. Choosing Allow
  or Deny closes the popup before approved injection or the next prompt starts.
  Approval prompts hide connection and configuration controls. Pending prompt
  presentation recovers after same-origin history navigation or delayed window
  focus, retaining the original deadline.


### Changed

- Allow 300 seconds for raw and predefined script tool responses, covering
  consent queue wait, approval and execution. Retain protocol ID 3 and existing
  request/response messages; no server transport changes are required.
- Separate `MCPFrontend` from `BrowserServer`, with direct local access or
  `RemoteBrowser` forwarding chosen at construction. Architecture diagrams and
  source names now match. Browser-only workers construct no MCP frontend;
  shared-stdio frontends construct no browser listener or registry. CLI, tool
  schemas remain unchanged. The refactor alone retained protocol ID 3.

### Fixed

- With script approval disabled, origin-change events no longer cancel script
  execution. Enabled approval retains origin checks and stale-target rejection.
- Correct protocol examples, extension permission/content-script references and
  script setup instructions. Clarify the response-body retention limit.
- Correct developer Makefile lifecycle sequencing, Firefox path quoting and
  virtualenv overrides; isolate regression probes from inherited overrides.

- Preserve client-facing tool guidance across docstring paragraphs without
  including internal structured sections. Clarify connection discovery, tab
  closure, page reads, reloads and monitor lifecycle; correct the claim that
  stopping a monitor waits for in-flight requests. Tool names, input/output
  schemas and extension protocol remain unchanged.

- Hold Windows worker execution until the WMI broker has a stable process
  handle, preventing a short-lived worker from disappearing before its exit
  status can be observed. Preserve hidden launch, environment and independent
  worker lifetime; bound the startup wait if the broker disappears.

- Treat interrupted shared-server discovery reads and other network failures as
  temporary unavailability, allowing startup to recover when an owner closes an
  accepted connection during shutdown. Keep rejecting incompatible discovery
  responses; browser commands are never replayed.

## [1.6.0] - 2026-10-30

### Added

- Windows PowerShell installation and generated startup scripts. CI tests packaged installation and native script/worker execution on Windows with Python 3.10/3.14 and PowerShell 5.1/7. Both PowerShell installers are tracked by release/version checks.
- Concurrent Firefox profiles and `profiles_list`, exposing real Firefox profile names, windows and tabs to every MCP client. Local metadata lookup supports Windows, macOS and Linux, including XDG; unavailable or ambiguous names remain explicitly unknown.

### Changed

- **Breaking: protocol ID 3 and explicit browser targets.** Every browser tool requires `profile_id`, including with one connected profile. Update extension and server together. The mandatory profile handshake replaces legacy connections; release-version matching remains advisory. The server assigns increasing integer profile IDs from 1, never reusing IDs during its lifetime. Every reconnect gets a new ID. Extensions never generate, store or receive profile IDs. Rediscover targets after connection loss or server restart.
- **Consistent settings design.** Popup and Options share a minimal light/dark theme, neutral focus styling and a segmented **MCP Server URL** field containing `ws://`, Host and Port. Configuration is always visible. Removed popup boilerplate, the Firefox badge, routine save feedback and the footer divider; validation errors remain visible. Both footers show extension/server release diagnostics and the locally supported protocol ID. Reconnect Interval defaults to 1000ms and accepts 100–30000ms; previously saved longer intervals are capped at 30000ms.
- **Extension settings apply automatically.** Popup and Options use separate Host/Port fields and a Reconnect Interval, saving valid edits after a 500ms pause. Reset immediately persists and applies defaults. Removed Save, Reconnect, Max Retry Attempts and the unused Ping Timeout setting. Retries continue indefinitely at the configured interval; old limits are ignored. The built-in server uses unencrypted WebSocket and does not support TLS configuration.

### Fixed

- Windows predefined Python scripts use the server interpreter; shell scripts locate Git Bash or the explicit FOXMCP_BASH path. Background workers avoid allocating visible consoles. The HTTP helper reports the direct Python command for MCP stdio clients.
- Profile names prefer registered launch names over group labels such as Original profile. Linux discovery uses held profile locks to distinguish running profiles from stale copies sharing an extension UUID; uncertain matches remain ambiguous. Metadata is read-only and protocol ID stays 3.
- Firefox profiles no longer replace each other's connections (#20). Requests, responses and monitor ownership are isolated by connection across HTTP and shared stdio clients. No request falls back to another profile or replays after disconnection.
- Restored test-profile caches rebase the installed extension path and discard stale addon startup metadata, preventing browser tests from silently starting without the extension.
- **Reset works in toolbar popups.** Both views reset immediately without a native confirmation dialog, which could block the Firefox popup.
- **Connection status and settings agree.** Both pages display live connection state, the actual endpoint including test overrides, and the real pending retry delay while preserving unfinished input. Strict validation rejects empty, fractional and out-of-range numeric values. Obsolete reconnect timers and stale socket callbacks cannot close a new connection or clear its request monitors. Background-owned pending saves survive popup closure, and storage failures are reported without claiming success.

### Upgrade notes

- This release changes existing tool calls despite the 1.6.0 version number. Update the server and extension together, restart shared workers, and refresh cached MCP tool schemas. Protocol ID increases from the released 2 to 3; older peers are refused.
- Call `profiles_list` first and pass a returned integer `profile_id` to every browser tool, including with one connected profile. Reconnects assign new IDs, so rediscover targets instead of caching IDs across connections or server restarts.
- On Windows, download both `install-from-github.ps1` and `install-xpi.ps1` from the same release. Use the generated PowerShell helper for HTTP; MCP stdio clients must launch the installed Python interpreter directly. Shell examples require Git Bash or an explicit `FOXMCP_BASH` path.

## [1.5.0] - 2026-10-25

### Added
- **FoxMCP extension icon.** An original fox mark appears in the Firefox toolbar and extension manager.
- **Firefox containers.** Discover, create, update and explicitly remove persistent containers. `tabs_create` accepts `cookie_store_id`, and `tabs_list` reports and filters by store. Invalid selections never open fallback tabs; removal refuses open tabs and clears stored site data. Adds required `contextualIdentities` and `cookies` permissions. Containers survive client disconnects and worker restarts.
- **`--stdio --single-instance` shares the Firefox connection across chats.** Clients discover and forward browser commands on the existing extension port, joining a manually started server or starting a detached worker. The port binding arbitrates startup, with no discovery files or file locks. Each chat keeps its own MCP tools and scripts. Automatic workers stop after 60 seconds without clients; manual servers retain their lifetime. Windows workers survive client Job Object cleanup. Use `--single-instance-idle-timeout` to change the idle interval.
- **Extension/server version warnings.** Both peers announce their release version on WebSocket connection. The toolbar popup displays both versions and refreshes while open; mismatches warn inside it and in the server log, without opening an automatic dialog or notification. Older peers remain usable with unavailable-version diagnostics, and reconnecting clears the previous server's version.
- **Installable Python distribution and `foxmcp` command.** The server can run through `uvx foxmcp` after the first PyPI publication, with `--stdio` for a client-managed process or HTTP by default. Executable examples ship in the package and are enabled unless `FOXMCP_EXT_SCRIPTS` is explicitly set. Source and GitHub archive startup keep their existing behavior. CI tests wheel and sdist installation outside the checkout on Python 3.10/3.14; tag releases reuse those artifacts for GitHub provenance and PyPI Trusted Publishing with attestations.
- **`tabs_capture_screenshot` takes a `tab_id`, so a background tab can be captured.** The tool used `tabs.captureVisibleTab`, which only sees the tab a window is showing, so capturing a page meant making it the active tab first, or opening a window just to have somewhere to point `window_id`. With `tab_id` the extension asks Firefox's `tabs.captureTab` for that one tab, wherever it is, and nothing is switched. It is a new action in the extension, so against an older extension the tool says it is too old and what to do instead; without `tab_id` nothing changes.

### Changed
- **Forwarding protocol ID increases from 1 to 2.** The existing tab-list response now includes cookie-store metadata and supports a store filter. Explicit container creation uses a new browser action so older extensions reject it before opening a URL. Update both halves together; existing shared workers must be restarted before new clients can join them.


### Fixed
- **Firefox manifest warning.** Removed unsupported `license` metadata; MIT licensing remains in LICENSE and package metadata.
- **Source-install CI tool count.** The screenshot override check includes the four new container tools.

### Upgrade notes
- Update the Python server and Firefox extension together. Python 3.10+ is required; native tab groups require Firefox 139+.
- The extension adds required `contextualIdentities` and `cookies` permissions. Review any Firefox permission prompt before enabling the updated extension. Containers belong to the Firefox profile. Installing the extension may enable Firefox's container feature; later user disabling is respected.
- Container removal refuses open tabs and clears that container's stored site data. It does not remove the default or private cookie store.
- Restart existing shared workers when upgrading to protocol ID 2. `--single-instance` is opt-in with `--stdio`; manually started servers keep their independent lifetime.
- The Python package and console command are prepared for first publication. Use `uvx foxmcp` only after the release's package is available on PyPI; the GitHub installer remains supported.

## [1.4.0] - 2026-10-18

### Added
- **Release checks exercise the final archives.** CI and releases share lint, Python 3.10/3.14 installation and unit checks, and a full Firefox suite that rejects missing test modules and skipped tests. A clean installation from the final archives must exercise every advertised tool over HTTP and stdio, including tabs/groups, windows, navigation, history, bookmarks, screenshots, request bodies and real file uploads, before the same packages are attested, published and submitted to AMO.
- **The GitHub installer verifies archive checksums and fails on HTTP errors.** `make package` refreshes the checksum manifest on every build. The installer supports `--non-interactive` in an empty directory and includes the predefined file-input helper. Installer tests cover missing assets, invalid checksum manifests, tampering and corrupt archives.
- **`content_load_file` makes a local file available to upload scripts.** FoxMCP streams it over a temporary single-use localhost HTTP URL; the extension background page reads a Blob that Firefox can spool to disk, then delivers a File handle to the target tab. Only the original basename reaches the browser, and callers can override the inferred MIME type. The file handle expires after five minutes or navigation. `predefined-ex/set-file-input.py` demonstrates input assignment and events without adding page interaction tools. Private tabs are refused. Works over HTTP and stdio MCP transports; no new dependency, fixed port, or local-file permission is required. See [Loading local files](docs/scripts.md#loading-local-files).
- **Native tab groups: `tabs_group`, `tabs_ungroup`, `tabs_groups_update`, `tabs_groups_query`.** Group tabs, optionally with a title and colour; take them out again; restyle or collapse a group; and list groups with their IDs. None of them activates a tab or focuses a window. If the tabs are grouped but the title or colour cannot be set, `tabs_group` still reports the group and names what failed. Contributed by kernel-oops in [#8](https://github.com/ThinkerYzu/foxmcp/pull/8). Requires Firefox 139+, and the extension now asks for the `tabGroups` permission.
- **Copy a tab ID from the Firefox tab menu.** Right-click any tab, including a background tab, to see its FoxMCP `tab_id` and click to copy `tab_id = <id>` for use in an MCP instruction. The number identifies the tab you right-clicked and matches `tabs_list`. Contributed by VirgilMing in [#10](https://github.com/ThinkerYzu/foxmcp/pull/10). The extension now asks for the `menus` and `clipboardWrite` permissions, and Firefox asks existing users to accept the second one ("Input data to the clipboard") when they update.
- **`content_execute_predefined` lists the scripts it can run.** Its description named no scripts, so an MCP client knew one only if the user wrote it into something like a `CLAUDE.md`. The server now reads `FOXMCP_EXT_SCRIPTS` at startup and appends one line per script, from `foxmcp-description:` and `foxmcp-args:` lines in the script's header, or from its first comment line when those are missing. Each listed script costs roughly 35 tokens of context. A script added later is listed after the server restarts. See [`docs/scripts.md`](docs/scripts.md#telling-ai-tools-what-a-script-does).
- **`bookmarks_move` moves a bookmark or folder into another folder, or to another position.** The bookmark keeps its ID, which deleting and recreating it did not. `index` is the final position, counting from 0, and `bookmarks_list` now shows each entry's `Index` so a caller can see where things are. Requested in [issue #9](https://github.com/ThinkerYzu/foxmcp/issues/9).
- **A failed predefined script's stdout reaches the caller.** The error carried only stderr, while scripts usually print their usage to stdout, so an agent that guessed the arguments wrong learned nothing from it. Both streams are now included.

### Fixed
- **Remove the invalid `windows` permission entry.** Window management remains available through the Windows API; the final-package smoke test covers its operations.
- **Tiny response bodies keep their content type when captured.** Response-header processing now finishes before response filters can finish, preventing fast responses from being stored as having no MIME type. A real-Firefox regression test verifies ten small JSON responses, and final-package smoke tests verify response bodies over both MCP transports.
- **`create_window(focused=False)` now leaves focus where it was.** Firefox focuses every new window and ignores `focused: false`, so the window opened in front regardless. The extension now hands focus back to the window that had it, and the result says `(focused)` when the new window has focus.
- **`update_window(focused=False)` is refused instead of ignored.** Firefox has no way to take focus away from a window and drops the flag without an error. The tool now says so and points to `focus_window`.
- **A bookmark can no longer be created or moved under another bookmark.** Firefox accepts any existing item as a parent, including a plain bookmark or a separator, and the item placed there is then listed nowhere, while the caller was told it worked. `bookmarks_create`, `bookmarks_create_folder` and `bookmarks_move` now refuse a `parent_id` that is not a folder.
- **`tabs_move` refuses a tab ID that is not a whole, non-negative number.** It turned `1.5` into tab 1 and passed `-1` and `true` on to Firefox; all three are now reported as an invalid tab ID.
- **A request monitor started while an older one is running no longer reads zero.** The extension keeps one record per request id, shared by every monitor that matches it, and a single flag on that record meant the first monitor to match claimed the request outright. Every later monitor listed nothing for as long as the older one stayed active, and a monitor only goes away when `requests_stop_monitoring` names it. What a client sees is a monitor that captures nothing, and since the natural response is to start another one, it then captures nothing however many times it retries. Each monitor now tracks the requests it has listed for itself, so a request matching three monitors appears in all three, which is what [`docs/web-request-monitoring.md`](docs/web-request-monitoring.md#url-patterns) already described. Reported in [issue #7](https://github.com/ThinkerYzu/foxmcp/issues/7).
- **`<all_urls>` as a URL pattern now matches every request instead of none.** Patterns here are globs, not WebExtensions match patterns, so `<all_urls>` carried no wildcard and was tested against each URL as the literal string it is. It is the spelling anyone who has written a WebExtension reaches for first, and it failed silently: a monitor that starts, reports itself active, and never captures anything. It is special-cased alongside the bare `*` now.
- **The extension no longer stops reconnecting after 50 attempts.** Max Retries `-1` is documented as unlimited, but a fixed ceiling of 50 attempts applied to every setting, so about four minutes without a server left the extension disconnected until someone pressed **Reconnect**. Under `--stdio` that was the normal result of closing the MCP client for a while. The extension now retries every **Retry Interval** for 50 attempts and then every 30 seconds for as long as the server stays away. A positive Max Retries still stops after that many attempts. Contributed by MashdorDev in [#11](https://github.com/ThinkerYzu/foxmcp/pull/11).
- **One press of Reconnect no longer leaves the extension cycling its connection.** The popup's **Reconnect** button and its settings save both close the WebSocket and open a new one, but `onclose` could not tell a deliberate close from a dropped connection, so it scheduled a reconnect as well. That timer then closed the healthy socket it found and opened another, whose close scheduled the next: a connect/close cycle every **Retry Interval**, 5 seconds by default, that ran until the browser was restarted. Nothing stopped it, because the 50-attempt ceiling counts from the last successful connection and every cycle connected successfully. The visible cost is on the server, which logs a connection open and closed every few seconds, and in tool calls that land in the gap between two sockets and fail or time out. A close now only schedules a reconnect if the socket that closed is still the live one.

### Changed
- **A request monitor now ends with whoever started it.** Monitors live in the extension, which outlives every server and every client, and only the client that started one knows its `monitor_id` - so a monitor left behind could never be read or stopped again while it went on holding the extension's `webRequest` listeners up and filtering response bodies for a reader that was gone. Two things end one now, on top of `requests_stop_monitoring`: the MCP client that started it disconnecting, which the server notices within a few seconds and stops that client's monitors and no one else's; and the extension losing its connection to the server, which clears every monitor it holds along with their captured data. Under `--stdio` those are the same event, since the server lives and dies with its client. `requests_list_captured` answers `MONITOR_NOT_FOUND` for an id that has been cleared rather than an empty list, because an empty list is also what a healthy monitor returns before anything has completed. As a backstop, a monitor named in anything the extension says that no client owns is stopped on sight, which covers the two halves drifting apart - an extension too old to clear its monitors when a connection ends, against a server that expects it to. See [`docs/web-request-monitoring.md`](docs/web-request-monitoring.md#how-long-a-monitor-lives).
- **`navigation_reload` and `requests_list_captured` say when their results are ready.** Both tool descriptions now name the trap behind the fixes above: `navigation_reload` returns when the reload is issued rather than when the page has loaded, and a request reaches `requests_list_captured` only once it has completed, so listing immediately after a navigation returns an empty list from a monitor that is working.

### Upgrade notes

- Update the Python server and Firefox extension together. Python 3.10+ is required; native tab groups require Firefox 139+.
- The extension adds `tabGroups`, `menus` and `clipboardWrite` permissions. Existing users may need to approve the clipboard permission when updating.
- `content_load_file` reads files on the server machine using Python's OS permissions, independently of Firefox's local-file permission. It is enabled with the `content` group by default; disable that group to omit it.
- Request monitors now stop when their owning MCP client disconnects; losing the extension/server connection clears monitors and their captured data.

## [1.3.0] - 2026-09-07

### Added
- **`--stdio` serves MCP on stdin and stdout, so a client can launch the server itself.** Most MCP clients — Claude Code and Claude Desktop among them — start their servers as child processes and speak to them over pipes; FoxMCP only ever listened on HTTP, so it had to be started by hand and left running, which is what [issue #3](https://github.com/ThinkerYzu/foxmcp/issues/3) asked about. `claude mcp add --scope project foxmcp -- /path/to/venv/bin/python /path/to/server/server.py --stdio` is now enough, and the server lives and dies with the client. The extension side is unchanged: the WebSocket server still listens on 8765 and every tool works as it does over HTTP. Since stdout now carries the JSON-RPC framing, all logging goes to stderr and nothing in `server/` may `print()`. `--stdio` with `--mcp-port` or `--no-mcp` is refused rather than silently ignored, and a server that cannot bind the extension's port says which port and why, then exits non-zero — only one server can serve the extension, and in stdio mode every client launches one. Two costs come with the mode, and both follow from the extension being the side that opens the WebSocket connection. Only one server can serve it, and under stdio every client launches its own, so two `claude` sessions at once leaves the second without browser tools. And tying the server's life to a client leaves a gap at each restart, which the extension gives up on after roughly four minutes with no server to reach. See [`docs/configuration.md`](docs/configuration.md#serving-mcp-over-stdio), [One session at a time](docs/configuration.md#one-session-at-a-time) and [The reconnect gap](docs/configuration.md#the-reconnect-gap) for what to set and when to prefer HTTP.
- **`--enable-tools` keeps one tool out of a group you disabled.** Disabling a group is all-or-nothing, and sometimes a single tool in it is the one worth its tokens: [issue #6](https://github.com/ThinkerYzu/foxmcp/issues/6) asked for a screenshot of the page without the five tab tools that manage tabs, for driving a single-page app. `python server/server.py --disable-tools tabs --enable-tools tabs_capture_screenshot` now does exactly that, and `FOXMCP_ENABLE_TOOLS` does the same for clients that launch the server through a wrapper. The names are the ones the client sees; one that matches no tool is an error, since the symptom would otherwise be the one tool you asked for quietly missing. `tabs_capture_screenshot` is worth naming as the example because it captures the visible tab and takes no tab ID, so it stands on its own — most other tools take a `tab_id` that in practice comes from `tabs_list`. See [`docs/configuration.md`](docs/configuration.md#keeping-one-tool-out-of-a-disabled-group).

## [1.2.0] - 2026-08-14

**This release removes `get_last_focused_window` and seven protocol action names.**
No caller can observe a behavior difference from the tool removal — the tool it
duplicated returns the same window — but a client that names it by hand now gets an
error. See **Removed** below.

### Security
- **Extension WebSocket now accepts only `moz-extension://` origins.** Previously any inbound connection was accepted as the extension. WebSocket handshakes are exempt from the same-origin policy and are never preflighted, so any web page the user visited could connect to the localhost port, displace the real extension — an arriving connection closes the existing one — and answer requests on its behalf with content of its choosing. Non-extension connections are now rejected with a 403 during the handshake, and logged.

  Test clients that stand in for the extension must send an extension origin; use `connect_as_extension()` from `tests/test_config.py`.

### Added
- **`--disable-tools` leaves a tool group unregistered, to keep it out of an MCP client's context.** Every tool description a client is offered stays in its context for the whole session whether or not the tool is ever called, and the full set costs roughly 4,700 tokens — the concern raised in [issue #4](https://github.com/ThinkerYzu/foxmcp/issues/4). The groups are `windows`, `tabs`, `bookmarks`, `navigation`, `content`, `requests`, `history` and `debug`, and all of them remain on by default, so nothing changes for an existing setup. `python server/server.py --disable-tools bookmarks,history` drops nine tools and about 1,000 tokens; `FOXMCP_DISABLE_TOOLS` does the same for clients that launch the server through a wrapper whose arguments you cannot control. An unrecognized group name is an error rather than a warning, because a typo that quietly left the group enabled would defeat the point. See [`docs/configuration.md`](docs/configuration.md#reducing-the-tool-surface) for the per-group cost.
- **`tabs_move` — move tabs to a new position, or into another window.** Takes one tab ID, a list, or a JSON string of IDs, with `index` as the destination (`-1` for the end) and an optional `window_id`. Together with `create_window` this covers gathering the tabs for one site into a window of their own, which was the request in [issue #2](https://github.com/ThinkerYzu/foxmcp/issues/2) — see [`docs/api-reference.md`](docs/api-reference.md#gathering-tabs-into-their-own-window). Firefox refuses some moves without reporting an error, so the result says `Moved {n} of {m}` rather than claiming success.
- **`tabs_list` takes a `window_id`, and reports where each tab sits.** The parameter that was supposed to scope the listing never worked — a `|| true` in the extension made the current-window filter unconditional, so tabs in other windows could not be listed at all, despite the tool documenting itself as listing every tab. An unscoped call now spans every window, as documented, and each line ends with `[window {id}, index {n}]`.
- **A regression test for the MCP port's web-unreachability.** The port has no authentication, and what keeps web pages off it — absent CORS headers, content-type enforcement, and a session id the browser cannot read — is behavior of `fastmcp`/uvicorn rather than of FoxMCP. `tests/integration/test_mcp_port_not_web_reachable.py` asserts all three, so a dependency upgrade that re-opens the port fails the suite instead of passing quietly. No CORS policy was added: the door is already shut, and hand-rolling one risks breaking legitimate MCP clients.
- **Releases are built in public, and say where they came from.** Previously the XPI and server zip were built on the maintainer's machine and uploaded, so installing them meant taking his word that they matched the source — the concern in [issue #1](https://github.com/ThinkerYzu/foxmcp/issues/1). Pushing a `v*` tag now builds them on GitHub Actions from the tagged commit and publishes a signed provenance statement alongside them, which anyone can check without trusting us: `gh attestation verify 'foxmcp@codemud.org.xpi' --repo ThinkerYzu/foxmcp`. `SHA256SUMS` ships as a release asset too. The copy served by addons.mozilla.org is not covered, because Mozilla re-signs the file when it accepts a submission; verify the GitHub asset instead.
- **Audit logging for predefined scripts.** `content_execute_predefined` is the one tool that runs a program on the host, and it previously logged nothing at all — a refused path-traversal attempt and a routine call were equally invisible. Each invocation now logs the script name, arguments and tab at `INFO`, followed by the size of the generated JavaScript and the URL it ran against; every refusal and failure logs at `WARNING`. Arguments are truncated at 120 characters, and the generated JavaScript is never written to the log. See [`docs/scripts.md`](docs/scripts.md#what-gets-logged).

### Removed
- **`release-commands.sh`, the pre-CI release script.** Since 1.2.0 a pushed tag is the entire release, so the script had no job left — but it was worse than idle: it ran `git add -A`, committed the working tree under a "Release v1.1.0" message, and tried to create the `v1.1.0` tag that already exists. It also printed installation instructions that stopped working long ago (`pip install -r requirements.txt`, a repository URL that does not resolve). Everything it did is now in `.github/workflows/release.yml` and `scripts/release-notes.sh`. Nothing referenced it.
- **Seven protocol action names the extension accepted but nothing sent.** Five were old spellings kept as fall-through aliases beside the names that replaced them — `bookmarks.remove`, `content.execute`, `content.html`, `content.text` and `navigation.go`, alongside `bookmarks.delete`, `content.execute_script`, `content.get_html`, `content.get_text` and `navigation.go_to_url`. No tool had sent the old names since before v1.0.0, and their only remaining mention was an unreferenced dispatch table in the test harness, since deleted. The sixth, `tabs.active`, had its own handler returning the active tab of the current window; `tabs_list` reaches the same `browser.tabs.query` and reports the `active` flag, so it added nothing. The seventh, `test.create_test_tabs`, was a test fixture that bulk-created tabs by going around the MCP layer; its only caller was replaced by `tabs_create` in September 2025 — which exercises the layer under test instead of bypassing it — and the handler was left behind. It is the only `test.*` action that never had a method on the server side, and no assertion has ever covered its result. `tabs.update` is deliberately kept: nothing else can change a tab's URL or pinned state in place.
- **`get_last_focused_window`, which could never have returned anything different from `get_current_window`.** Firefox's `ext-windows.js` reads `context.currentWindow || windowTracker.topWindow` for `windows.getCurrent()` and plain `windowTracker.topWindow` for `windows.getLastFocused()`, and `ExtensionParent.sys.mjs` returns `undefined` for `currentWindow` whenever the calling context's `viewType` is `"background"` — the only context this extension has. Both calls therefore evaluated the same expression, and the two tools have returned the same window since v1.0.0. Use `get_current_window`; its description now says it is also the last focused window. Spotted by the reporter of [issue #4](https://github.com/ThinkerYzu/foxmcp/issues/4), who proposed merging the two behind a fallback — the fallback turned out to already be inside `getCurrent`, and to be its only reachable branch here. The `windows.get_last_focused` protocol action is gone with it.

### Fixed
- **`debug_websocket_status` could never report a connection.** It looked for a `connected_clients` collection on the server, which `FoxMCPServer` has never had — it holds a single `extension_connection`, since an arriving extension displaces the previous one — so the tool answered "WebSocket server doesn't track connected clients" whether or not the extension was connected. That is the tool you reach for when the connection is what you doubt, and every other tool answers a missing extension with a 30-second timeout. It now says whether an extension is connected and from which address, and distinguishes "never connected" from "the last connection has closed". Found by installing the extension into a real Firefox profile by hand and asking.
- **`make run-server` ran whatever `python` was on PATH.** Every other Makefile target runs out of `venv/bin`, but this one did not, so on a machine where `python` is another virtual environment — or is not installed, which is normal now that distributions ship only `python3` — starting the server failed on an import of a dependency that was installed all along. `package.json`'s `start` script had the same bug.
- **`debug_websocket_status` was registered by the history group.** Nothing depended on this while every tool was always registered, but it meant the tool you reach for when the connection looks wrong would have disappeared along with an unrelated group. It has its own group now.
- **Response body capture never captured anything.** The extension tried to read bodies by overriding `window.fetch` and `XMLHttpRequest` from a content script, and the override silently did nothing: a content script's `window` is an Xray wrapper, so the assignment landed nowhere and the page kept the native `fetch`. `requests_get_content` therefore returned `included: false` for every request ever made. Bodies now come from `webRequest.filterResponseData`, which taps the response stream in the background script — so the document load is captured too, which the old approach could never have managed, and Firefox has already undone any `Content-Encoding` by the time the bytes arrive. This adds the `webRequestBlocking` permission, which Firefox requires for `filterResponseData`; no listener blocks, cancels or rewrites a request, and the permission carries no new install prompt. At most 200 bodies are held at a time, since a monitor on `*` sees every request the browser makes.
- **`size_bytes` reported 0 for responses whose size was simply unknown.** It was read from `Content-Length`, which compressed HTTP/2 responses routinely omit, with a fallback to `details.responseSize` that returns 0 on Beta and Developer Edition while returning the real figure on Nightly — which is why `test_response_body_capture_verification` passed on the maintainer's machine and failed on CI with no code difference between them. The value is now the bytes actually delivered, counted while the body streams through, and it is correct even when the body itself is withheld for its content type or cut short by `max_body_size`. It is `null`, never 0, when the response could not be tapped at all.
- **A response body, once captured, could not be found again.** When `requests_get_content` had no body stored under the request id it fell back to matching on URL, method and status, comparing against `requestDetail.response_status_code` — a field nothing in the extension ever sets, so the comparison could not succeed. The fallback is gone; bodies are stored under the `webRequest` request id that `requests_list_captured` reports.
- **Tool documentation that MCP clients could not see.** FastMCP builds a tool's description from the docstring summary and body and maps `Args:` onto the input schema, but **discards `Returns:`** — and five tools kept facts a caller needs there. `bookmarks_list` and `bookmarks_search` showed three words each while the ID-and-parent-ID convention that makes `bookmarks_update`/`_delete`/`_create` usable was invisible; `bookmarks_search` never mentioned that it matches bookmarks and never folders. `tabs_capture_screenshot` did not say that its return type changes shape depending on `filename`. `requests_start_monitoring` did not say the response carries the `monitor_id` that its three companion tools require. Those facts are now in the description or on the argument. Twelve other tools have a `Returns:` line that only restates the summary and were left alone.
- **`history_delete_item` raised `NameError` instead of confirming the delete.** Both the success line and the fallback line interpolated `params.url`, but the tool takes `url` directly and has no `params` — a leftover from the Pydantic-model signature the neighbouring navigation tools still use. The delete itself went through, then the tool crashed reporting it, so the caller saw a traceback for work that had already succeeded. Only the error path was under test, which is how it shipped.
- **Release archives kept files that had been deleted from the source tree.** `zip` updates an existing archive rather than replacing it, so once a file entered `foxmcp@codemud.org.xpi` it stayed there through every later build until someone ran `make clean`; the server staging directory was copied into without being cleared and had the same problem. Both are now emptied before each build. `__pycache__` from a local run is also dropped from the server archive, so a build here and a build on CI produce the same contents.

### Documentation
- **The install-from-source instructions did not work.** README told the reader to `pip install -r requirements.txt`, and there is no `requirements.txt` at the repository root — the dependencies live in `server/requirements.txt` and `tests/requirements.txt`. It now says `make install`, which creates `venv/` and installs the server dependencies into it, verified from a fresh clone.
- **Python 3.10 is the floor, and the installer now says so.** `fastmcp` 3 requires it, while `scripts/install-from-github.sh` accepted 3.8 and 3.9 and left pip to fail afterwards with an error that never mentions the Python version. `package.json` claimed `>=3.8` for the same reason. Development and CI run 3.14.
- **Installing an unsigned XPI does not work on release or beta Firefox.** Both enforce extension signing and ignore `xpinstall.signatures.required`; only Nightly, Developer Edition and unbranded builds honour it. README presented the two persistent install methods as if they worked everywhere. They are now marked for what they are, with addons.mozilla.org named as the route for everyone else.
- **`docs/web-request-monitoring.md` documented about twenty tools that were never built** — search, retention policies, storage quotas, session save and load — because the file was an implementation plan presented as reference documentation. It is now a reference for the four tools that exist, covering the pattern syntax, which options do something, where captured data lives and how long it survives.
- **Five parameters are accepted and ignored, and now say so.** `save_request_body_to` and `save_response_body_to` never wrote a file; `include_binary` never changed what came back; `drain_timeout` never delayed a stop; and of the monitoring options, `capture_request_bodies` and `sensitive_headers` are read by nothing. The tool descriptions and the reference docs mark each one rather than leaving a caller to conclude the feature is broken. `requests_get_content` also always returns an empty `request_headers`, which is now documented; no listener collects them.
- **`docs/protocol.md` never documented the `requests.*` messages**, though it presents itself as the complete wire format and the feature shipped in v1.1.0. All four — `start_monitoring`, `list_captured`, `get_content`, `stop_monitoring` — are there now, with their error codes.
- **Neither install path listed its system prerequisites, and both fail without them on a stock Ubuntu.** `make`, `zip` and Python's `venv` module are all absent from a fresh Ubuntu 24.04, so `make install` stopped at "The virtual environment was not created successfully" and `make package` could not build the XPI. README now names them. `scripts/install-from-github.sh` checked for `curl`, `unzip` and `python3` but not for the venv module it uses immediately afterwards: on a machine without `python3-venv` it downloaded and unpacked the whole release, then died on a Python error with no mention of the package to install, leaving five directories and a broken `venv/` behind. It now probes venv creation up front and exits with the apt command to run, before downloading anything.
- **`scripts/install-xpi.sh` told users the extension "should be automatically enabled". It is not.** Firefox installs an extension dropped into a profile from outside the browser in the disabled state and waits for a person to enable it in `about:addons` — verified by installing into a fresh profile and watching the extension sit at `userDisabled: true` while the server logged no connection. The script now says so, as do README's Method 3 and `docs/development.md`; `install-from-github.sh` already did.
- **The repository URL in `package.json` and the extension manifest pointed at a repository that does not exist** (`github.com/foxmcp/foxmcp` rather than `github.com/ThinkerYzu/foxmcp`).

## [1.1.0] - 2025-10-26

### Added
- **Web Request Monitoring API**: Foundation for capturing and inspecting network requests
  - `requests_start_monitoring()`: Start capturing web requests/responses
  - `requests_list_captured()`: Retrieve captured request data
  - `requests_stop_monitoring()`: Stop monitoring and cleanup
  - Two-phase workflow: start monitoring → capture data → stop monitoring
  - Extension integration with comprehensive error handling

- **Bookmark Management Enhancements**
  - Bookmark folder creation support with proper hierarchy
  - Bookmark update functionality for modifying existing bookmarks
  - Enhanced test infrastructure for bookmark operations

- **Predefined Scripts**: Ready-to-use automation scripts
  - `youtube-play-pause.sh`: Control YouTube video playback (play/pause/toggle)
  - `dom-summarize.sh`: Simplify DOM tree for AI agent understanding
  - `gcal-cal-event-js.sh`: Extract specific Google Calendar event details
  - `gcal-daily-events-js.sh`: Get all events for a specific day
  - `gcal-monthly-events-js.sh`: Extract entire month view from calendar
  - All scripts include comprehensive documentation and usage examples

- **Content API Enhancement**
  - Optional `max_length` parameter for `content_get_text` tool
  - Allows truncation of large text extractions for AI context management

- **Installation Options**
  - Firefox Add-ons store installation option documented
  - Simplified installation instructions to single command
  - Updated installation script to include all predefined scripts

- **Test Coverage**: Added comprehensive test for history query filtering
  - Verifies that non-matching entries are excluded from filtered results
  - Tests multiple distinct search terms to ensure proper filtering behavior

- **Timestamp Validation**: Added comprehensive history timestamp validation
  - New `validate_history_item_timestamp()` helper function ensures timestamps are valid
  - Validates timestamp presence, format, range, and reasonableness
  - All history tests now verify timestamps are non-null, positive, and within valid date ranges
  - End-to-end test confirms MCP tools display actual timestamps to AI agents

### Fixed
- **History Query Filtering**: Fixed parameter name mismatch that prevented history search filtering from working correctly
  - Extension now correctly reads `query` parameter (was reading non-existent `text` parameter)
  - History searches now properly filter results based on search query
  - Non-matching entries are correctly excluded from search results
  - All tests updated to use correct `query` parameter per protocol specification

- **History Timestamp Display**: Fixed MCP tools showing "Unknown time" for history items
  - MCP tools now correctly read `lastVisitTime` field (was reading non-existent `visitTime` field)
  - AI agents now see actual timestamps in milliseconds since epoch
  - Affects `history_query` and `history_get_recent` MCP tools
  - Documentation updated to reflect correct field name and format

- **Bookmark Management**: Fixed bookmark management integration test failures
  - Improved test reliability and error handling
  - Enhanced test infrastructure for bookmark operations

- **Google Calendar Scripts**: Fixed gcal-daily-events-js.sh to get current month correctly
  - Script now accurately determines the current month/year
  - Improved date handling for calendar automation

### Changed
- **Infrastructure**: Clear profile cache after packaging extension
  - Ensures clean state for extension testing
  - Prevents stale profile data from affecting tests

- **Documentation**: Enhanced CLAUDE.md with comprehensive instructions
  - Added ENABLE_DEBUG_LOGGING_TO_SERVER debugging documentation
  - Documented all available predefined scripts with usage examples
  - Updated installation instructions with predefined scripts

### Developer Experience
- 211 total tests passing (59 unit + 152 integration)
- All tests enabled and maintaining 100% pass rate
- Enhanced debugging capabilities with configurable logging
- Improved developer documentation and troubleshooting guides

## [1.0.0] - 2024-09-28

### Added
- **Complete Browser Automation**: Full Firefox browser control via MCP protocol
  - Tab management (list, create, close, switch, take screenshots)
  - Window management (list, create, close, focus, resize)
  - Navigation control (back, forward, reload, go to URL)
  - Content access (extract text, HTML, execute JavaScript)
  - History operations (query, search, delete)
  - Bookmark management (list, search, create, delete with folder support)

- **MCP Protocol Integration**: 25+ tools accessible via FastMCP server
  - Dual server architecture (WebSocket + MCP endpoints)
  - Complete request/response correlation with UUID tracking
  - Automatic reconnection and timeout handling
  - Comprehensive error handling and validation

- **Firefox Extension**: Complete WebExtensions-based implementation
  - Background script with persistent WebSocket connection
  - Content scripts for page interaction
  - Popup interface with connection status and configuration
  - Options page for server settings and preferences
  - Storage.sync integration for cross-browser preference sync

- **Development Infrastructure**: Comprehensive build and test system
  - 171 tests (29 unit + 142 integration) with 100% coverage
  - Automated test environment with Firefox integration
  - Dynamic port allocation for test isolation
  - Robust test import system with symbolic links
  - Complete Makefile with development workflow

- **Installation Tools**: Automated setup and deployment
  - Automated extension installation script (`scripts/install-xpi.sh`)
  - Firefox preference configuration (unsigned extension support)
  - Virtual environment setup and dependency management
  - Cross-platform compatibility (Linux, macOS, Windows)

- **Documentation**: Comprehensive guides and references
  - Complete API reference with all 25+ MCP tools
  - Development guide with setup and workflow instructions
  - Architecture documentation with system design
  - Protocol specification with WebSocket message formats
  - Configuration guide for server and extension setup
  - Custom scripts documentation with examples

- **Claude Code Integration**: Ready-to-use MCP client support
  - Example CLAUDE.md templates for script creation assistance
  - Predefined external script system with parameterized execution
  - Browser automation workflow integration
  - Context-aware script development support

- **Security Features**: Robust security model
  - Localhost-only server binding with security enforcement
  - Input validation and sanitization
  - Secure script execution with path validation
  - Minimal required permissions model

### Technical Details
- **WebSocket Protocol**: JSON-based bidirectional communication
- **MCP Server**: FastMCP-powered HTTP server on port 3000
- **WebSocket Server**: Extension communication on port 8765
- **Extension ID**: `foxmcp@codemud.org`
- **Supported Firefox**: All recent versions with WebExtensions support
- **Python Requirements**: Python 3.8+ with asyncio support

### Package Distribution
- **Firefox Extension**: `dist/packages/foxmcp@codemud.org.xpi`
- **Server Package**: `dist/packages/foxmcp-server.zip`
- **Source Code**: Complete repository with build system
- **License**: MIT License with proper attribution

### Performance & Reliability
- **Test Coverage**: 171 automated tests covering all functionality
- **Error Handling**: Comprehensive error recovery and reporting
- **Resource Management**: Proper cleanup and memory management
- **Connection Stability**: Automatic reconnection and health monitoring
- **Cross-Platform**: Tested on Linux, macOS, and Windows

### Initial Release Scope
This v1.0.0 release represents a complete, production-ready browser automation solution that enables AI assistants and automation tools to control Firefox browsers through the standardized Model Context Protocol (MCP).

[Unreleased]: https://github.com/ThinkerYzu/foxmcp/compare/v1.7.0...HEAD
[1.7.0]: https://github.com/ThinkerYzu/foxmcp/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/ThinkerYzu/foxmcp/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/ThinkerYzu/foxmcp/releases/tag/v1.5.0
[1.4.0]: https://github.com/ThinkerYzu/foxmcp/releases/tag/v1.4.0
[1.3.0]: https://github.com/ThinkerYzu/foxmcp/releases/tag/v1.3.0
[1.2.0]: https://github.com/ThinkerYzu/foxmcp/releases/tag/v1.2.0
[1.1.0]: https://github.com/ThinkerYzu/foxmcp/releases/tag/v1.1.0
[1.0.0]: https://github.com/ThinkerYzu/foxmcp/releases/tag/v1.0.0
