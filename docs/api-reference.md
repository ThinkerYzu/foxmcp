# FoxMCP API Reference

Complete reference for all MCP tools and browser functions available through FoxMCP.

## Available MCP Tools

All 49 tools are offered by default. Each section below corresponds to a *group*
that `--disable-tools` can leave unregistered, which is how you shrink what an MCP
client carries in its context. The group name is the tool-name prefix, not the
heading: Tab Management is `tabs`, Web Request Monitoring is `requests`, Debugging
Tools is `debug`. Window Management is the exception: its group is `windows`, but
its tools are named `create_window`, `list_windows` and so on. `--enable-tools` takes the tool names below, for keeping one
tool out of a group you disabled. See
[configuration.md](configuration.md#reducing-the-tool-surface) for the full list
and what each group costs.

Tool descriptions include the client-facing prose before the first structured
docstring section (such as `Args:` or `Returns:`). This keeps usage, lifecycle
and side-effect guidance visible to clients. Structured sections stay out of the
description; parameter documentation is supplied separately in the input schema.
Predefined-script listings are appended when that tool is registered.

### Firefox Profiles

`profiles_list(populate=True)` returns an object with a `profiles` array. Each entry
contains `profile_id`, `name`, `name_error`, `extension_version`, and `windows`.
Windows include their tabs, titles and URLs when `populate=True`. A window-query
failure is returned as that profile's `error`, without hiding other profiles.

Every browser tool below requires `profile_id`, even when only one profile is
connected. `profiles_list` and `debug_websocket_status` need no target. IDs for
tabs, windows, groups, containers and monitors belong to their selected profile.
Names are labels, may repeat, and cannot substitute for a routing ID.

| Profile field | Meaning |
|---|---|
| `profile_id` | Server-assigned positive integer target, unique during the server lifetime; replaced on every reconnect. |
| `name` | Local Firefox name, or `null` when unavailable or ambiguous. |
| `name_error` | Name-resolution explanation, or `null` on success. |
| `extension_version` | Reported extension release version, or `null` when unavailable. |
| `windows` | Profile windows, populated with tabs/titles/URLs when requested. |
| `error` | Present when querying this profile's windows failed; other profiles remain listed. |

There is no active-profile setting, `profiles_select` tool or implicit fallback.
A missing/disconnected target fails. Rediscover after any connection loss or
server restart before reusing native object IDs. Both halves must support
protocol 3. IDs are scoped to the server lifetime, so do not persist them as
permanent Firefox profile identifiers.

Names are read from Firefox's local metadata on the server machine. Registered
`profiles.ini` names take precedence, preserving their spelling and case; the
profile-manager database supplies names for profiles without an INI name. On
Linux, a unique held profile lock distinguishes a running profile from stale
copies sharing its extension UUID. Multiple running candidates or unavailable
activity evidence leave duplicate matches ambiguous. Temporary,
inaccessible or ambiguous profiles have `name=null` and an explicit `name_error`;
they remain usable by ID. Names refresh on discovery and need not be unique.
Discovery requires the server to have access to the browser profile files; it
does not rely on an extension-supplied name or a user-entered label.

### Tab Management
- `tabs_list(profile_id, window_id=None, cookie_store_id=None)` - List tabs with optional
  window and cookie-store filters, applied together
  - Each line includes `[window {window_id}, index {index}]` followed by
    `[cookie store {cookie_store_id}]`; the index counts from 0
  - Store metadata from an older extension is reported as unavailable. An
    unverifiable store filter fails instead of returning an unfiltered listing.
- `tabs_create(profile_id, url, active=True, pinned=False, window_id=None, cookie_store_id=None)`
  - Create a tab, optionally selecting a window and cookie store
  - Reports the actual store. Explicit selection requires an updated extension
    and never falls back to the default store.
- `tabs_close(profile_id, tab_id)` - Close specific tab
- `tabs_switch(profile_id, tab_id)` - Switch to specific tab
- `tabs_move(profile_id, tab_ids, window_id=None, index=-1)` - Move tabs to a position, optionally into another window
  - `tab_ids` takes one ID, a list, or a JSON string such as `"[12, 15]"`
  - `index` is the destination, counting from 0; `-1` is the end
  - Without `window_id`, tabs are reordered within the window they are in
  - Reports `Moved {n} of {m}` — Firefox refuses some moves silently, chiefly moving an
    unpinned tab in front of a pinned one, and a refused tab is absent from the result
- `tabs_group(profile_id, tab_ids, group_id=None, title=None, color=None)` - Group tabs into a new group, or into an existing one
  - Without `group_id`, the new group goes in the first tab's window, and tabs from other
    windows move there
  - Reports `Tabs grouped into group {id}`; see [Tab groups](#tab-groups)
- `tabs_ungroup(profile_id, tab_ids)` - Take tabs out of their group
- `tabs_groups_update(profile_id, group_id, title=None, color=None, collapsed=None)` - Change a group's title, colour or collapsed state
- `tabs_groups_query(profile_id, window_id=None, title=None, color=None, collapsed=None)` - List tab groups and their IDs
- `tabs_record_start(profile_id, tab_id, url, interval_ms=500, max_frames=60, scale=0.5, quality=50)` - Record a tab by sending small JPEG screenshots to a receiver on this machine that you run. `url` is an `http://` or `https://` address that takes a POST of each frame, or a `ws://` or `wss://` address that gets a text message and then a binary message per frame (see [receiving frames](#receiving-recording-frames)); only `127.0.0.1`, `localhost` and `[::1]` are accepted. `interval_ms` is an integer from 100 to 5000, `max_frames` from 1 to 300 (it stops there), `scale` a number above 0 and at most 1, `quality` an integer from 1 to 100. The first frame is sent before the call returns, so a receiver that is not there is an error. Every start gets its own recording ID, so several recordings of one tab can run at once and a stop only affects the recording it names. A recording is dropped when the tab closes or the connection ends
- `tabs_record_stop(profile_id, recording_id)` - Stop a recording and report how many frames reached the receiver, how many were skipped, how long the recording ran, and why it ended early, if it did

#### Receiving recording frames
The extension keeps no frames: each one goes to the receiver as soon as it is taken, so the receiver
builds whatever it wants (a GIF, a video). Over HTTP, every frame is a `POST` with
`Content-Type: image/jpeg`, the JPEG as the body, and the headers `X-FoxMCP-Recording` (the
recording ID), `X-FoxMCP-Frame` (the frame number, from 0) and `X-FoxMCP-Time` (an ISO time); the
receiver answers any 2xx status within 10 seconds, and anything else (a redirect, a timeout, another
status) ends the recording; no cookies are sent, on a websocket handshake either. Over a websocket, every frame is a text message
`{"recording": "rec-12", "frame": 0, "time": "..."}` followed by a binary message with the JPEG, and
the receiver closing the connection ends the recording. A frame is skipped, and counted by
`tabs_record_stop`, while the previous one is still on its way. A WebSocket send queue still full
at a capture tick at least 10 seconds after the last send ends the recording with an error. A recording that ends by itself
stays until `tabs_record_stop` reports and removes it. A minimal receiver that saves the frames to a
folder:

```python
import http.server, pathlib

folder = pathlib.Path("frames"); folder.mkdir(exist_ok=True)

class Receiver(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        frame = int(self.headers["X-FoxMCP-Frame"])
        body = self.rfile.read(int(self.headers["Content-Length"]))
        (folder / f"frame-{frame:04d}.jpg").write_bytes(body)
        self.send_response(204); self.end_headers()

http.server.HTTPServer(("127.0.0.1", 8099), Receiver).serve_forever()
```

Pass `http://127.0.0.1:8099/` as `url`; Pillow can turn the saved frames into a GIF afterwards.

#### Screenshots

```python
tabs_capture_screenshot(
    profile_id, filename=None, window_id=None, format="png", quality=90,
    tab_id=None, x=None, y=None, width=None, height=None, scale=None
)
```

Use `tab_id` to capture a specific tab, including a background tab, without
activating it. Otherwise, capture the active tab in `window_id`, or the current
window when `window_id` is omitted. `tab_id` and `window_id` cannot be combined.

Provide `filename` to save the complete image through the MCP server and return
a save confirmation and path. A missing image extension is added automatically.
Without `filename`, the result contains a preview of the first 100 data-URL
characters and the base64 character count. It does not contain the complete image.
`format` is `"png"` or `"jpeg"`; `quality` controls JPEG quality from 1 to 100.

To crop, provide all four of `x`, `y`, `width` and `height` as integer CSS pixels.
The origin is the **top-left corner of the document**: scrolling does not change
the selected region, and regions below the viewport can be captured. `x` and `y`
must be at least 0; `width` and `height` must be greater than 0.

`scale` is the number of output pixels per CSS pixel. It must be finite and
satisfy `0 < scale <= 4`. For a 400 x 200 CSS-pixel crop:

| Scale | Output dimensions in pixels |
|---|---|
| Omitted or `1` | 400 x 200 |
| `0.5` | 200 x 100 |
| `2` | 800 x 400 |

Cropped requests default to scale 1 on every display. Requests without a crop or
an explicit scale retain the target tab's device pixel ratio (DPR).

Screenshots upload PNG/JPEG bytes directly to the originating MCP process over
one-use loopback HTTP URLs. Images larger than the WebSocket's 1 MiB message
budget can be saved without reducing resolution or quality. Python streams to
a temporary file with bounded memory; existing output is replaced only after
both the upload and capture acknowledgement succeed. Without a filename the
same transfer provides the preview and size, then removes the temporary file.

Transfers have a 120-second total deadline (the extension fetch allows 110
seconds) and require Firefox and the MCP process on the same host. Disk space
and Firefox's capture/memory limits still apply. Upload failures return capture
errors and remove staging files. The extension waits for the receiver to finish
receiving and close its staging file before replying.

Use matching server and extension builds. Inline screenshot replies from older
extensions are unsupported. See the
[screenshot protocol](protocol.md#capture-screenshot-of-one-tab).

### Firefox Containers

- `containers_list(profile_id)` returns JSON with `containers` (named identities with
  `cookie_store_id`, `name`, `color`, `icon`) and `default_cookie_store_id`.
- `containers_create(profile_id, name, color="blue", icon="fingerprint")` returns
  `{container: {cookie_store_id, name, color, icon}}` as JSON.
- `containers_update(profile_id, cookie_store_id, name=None, color=None, icon=None)` requires
  at least one property; unspecified properties and identity are preserved.
- `containers_remove(profile_id, cookie_store_id)` returns `{removed: true, cookie_store_id}`.
  Refuses open tabs (`CONTAINER_IN_USE` with `tab_ids`) and default/private stores.
  Removal clears stored site data. The open-tab check cannot exclude races with
  browser UI or other extensions. Containers are never cleaned up on disconnect.

Use opaque IDs from discovery, not names or numeric suffixes. Names may repeat;
IDs belong to the connected profile. `firefox-default` selects normal browsing;
`firefox-private` can only filter listings with existing private access. Explicit
store creation into a private window is refused. Omission preserves existing tab
creation behavior. Invalid/deleted selections fail without opening a fallback tab.
Older extensions must be updated for explicit selection and verified filtering.
Existing tabs cannot change containers in place. Other tools continue by tab ID.

The `containers` group is enabled by default and supports `--disable-tools` and
`--enable-tools`. Disabling discovery does not prevent tab tools from accepting
known store IDs. Required `cookies` permission supports store selection/query;
there are no cookie export/edit tools. Installation can enable Firefox containers;
subsequent user disabling is respected. History and bookmarks remain shared.

### History Operations
- `history_query(profile_id, query, max_results=50)` - Search browser history
- `history_get_recent(profile_id, count=10)` - Get recent history items
- `history_delete_item(profile_id, url)` - Delete all visits for one exact URL;
  leaves tabs, bookmarks and cookies intact. FoxMCP has no history restore tool.

### Bookmark Management
- `bookmarks_list(profile_id, folder_id=None)` - List bookmarks from all folders or a specific folder
  - Returns formatted text with folder (📁) and bookmark (🔖) entries
  - Each item includes unique ID, parent folder ID, and index (position within the parent, from 0)
  - When `folder_id` is provided, returns only direct children of that folder, in order
- `bookmarks_search(profile_id, query)` - Search bookmarks by title or URL
  - Returns formatted text with matching bookmark entries including ID and parent folder ID
- `bookmarks_create(profile_id, title, url, parent_id=None)` - Create bookmark
- `bookmarks_create_folder(profile_id, title, parent_id=None)` - Create bookmark folder
- `bookmarks_update(profile_id, bookmark_id, title=None, url=None)` - Update bookmark or folder title/URL
- `bookmarks_move(profile_id, bookmark_id, parent_id=None, index=None)` - Move a bookmark or folder into another folder, or to another position
  - Needs at least one of `parent_id` and `index`; the bookmark keeps its ID
  - `index` is the final position, counting from 0; omitted, the item goes to the end of the folder
- For `bookmarks_create`, `bookmarks_create_folder` and `bookmarks_move`, `parent_id` must be a folder; a bookmark or separator ID is refused
- `bookmarks_delete(profile_id, bookmark_id)` - Delete bookmark

### Navigation Control
- `navigation_back(profile_id, params)` - Navigate back in tab
- `navigation_forward(profile_id, params)` - Navigate forward in tab
  - For back/forward, `params` is an object such as `{"tab_id": 12}`.
- `navigation_reload(profile_id, tab_id, bypass_cache=False)` - Reload tab
  - Returns when the reload is issued, before page loading completes; may
    discard unsaved page state. Start request monitoring before reloading.
- `navigation_go_to_url(profile_id, tab_id, url)` - Navigate to URL

### Content Access

`content_get_text` and `content_get_html` read the page of a tab. A tab Firefox restored after a
restart or unloaded to save memory (a discarded tab) has no page, so the extension reloads it
and waits up to 15 seconds for it to finish loading before reading it. That runs the page, as
opening the tab would; concurrent requests on the same tab share one reload, and a tab that
cannot be loaded in time is an error, not a retry.

`content_load_file` includes a short handle-lookup snippet and Firefox page-cloning guidance
in its MCP description. See [Loading local files](scripts.md#loading-local-files)
for the complete input-assignment example and transfer details.

- `content_load_file(profile_id, tab_id, path, mime_type=None)` - Load one regular local file into the tab's extension-isolated JavaScript scope. Returns JSON with `file_id`, `name` (basename only), `type`, `size`, `lastModified` and `expires_in_seconds` (300). Use `globalThis.foxmcpFiles.get(file_id)` from `content_execute_script` or a predefined script, and delete the entry after use. MIME is inferred from the filename unless overridden, with `application/octet-stream` as the fallback. Does not select an input or submit a form. Private tabs are refused. See [Loading local files](scripts.md#loading-local-files).
- `content_get_text(profile_id, tab_id, max_length=None)` - Read the main
  document's `document.body.innerText`, without waiting for lazy-loaded content
  - `max_length`: Optional character limit on extracted text (default: unlimited);
    truncated text is followed by an ellipsis
- `content_get_html(profile_id, tab_id)` - Read the main document's current
  `document.documentElement.outerHTML`, truncated to 2,000 characters plus an ellipsis
  when longer. Neither content reader includes iframe documents.
- `content_execute_script(profile_id, tab_id, code)` - Execute JavaScript directly
- `content_execute_predefined(profile_id, tab_id, script_name, script_args="")` - Execute predefined external scripts
- `content_list_downloads(profile_id, limit=10)` - List recent downloads, newest first, with the absolute saved path, URL, state and size. `limit` is an integer from 1 to 100. Private-browsing downloads are left out. `bytes` is the file size, or the bytes received so far when the size is unknown
- `content_watch_download(profile_id, callback_url, timeout=60, download_id=None, url_contains=None)` - Watch for a download, e.g. after an export button, and have Firefox POST how it ended to a receiver you run, so you can do other work meanwhile. It returns a watch ID at once, and the watch is registered before it does, so a download started afterwards cannot be missed. `callback_url` is an `http://` or `https://` address on this machine (`127.0.0.1`, `localhost` or `[::1]`). `timeout` is a number above 0 and at most 3600. `download_id` follows an existing download from `content_list_downloads`; `url_contains` only follows a new download whose Firefox-reported URL contains the text; not together. See [download notices](#download-notices)
- `content_execute_predefined(profile_id, tab_id, script_name, script_args="")` - Execute predefined external scripts. `.py` files use the server's Python interpreter on every platform and need read permission, without requiring a shebang or executable bit. See [script authoring](scripts.md#multi-language-support).
- `content_wait(profile_id, tab_id, script, timeout=10.0, interval=0.2)` - Run `script` in the tab every `interval` seconds until it returns something other than `null` or `undefined`, and return that value (`false` and `0` are values). Use it to wait for an element, text, a URL, an animation, a video or an event; for example `document.querySelector('#done') ? true : null`. `script` is a nonempty string whose last value is the result, and a promise is awaited. `timeout` is a number of seconds above 0 and at most 120, counted after the first run, and `interval` is from 0.1 to 5. A script that throws ends the wait with its error (`SCRIPT_ERROR`); a tab that is loading or navigating is tried again; the wait fails with `WAIT_TIMEOUT` when time runs out. The script runs repeatedly, so it must not change the page. It is subject to the same per-tab approval as `content_execute_script`, asked once

Wait attempt deadlines cover approval and execution. The first attempt has a
90-second deadline; later attempts share the remaining polling budget. Timeout
settles the injected wrapper and releases its consent job, so a later consent
change and script request can proceed. It stops awaiting the returned promise;
it does not terminate synchronous JavaScript or undo side effects. Firefox timer
scheduling can delay timeout delivery. See the
[protocol details](protocol.md#wait).

#### Download notices
`content_watch_download` returns at once with a watch ID, and Firefox sends the outcome later,
as one `POST` with `Content-Type: application/json` to `callback_url`. Run the receiver first,
as a background task that tells you what it gets, then call the tool, then start the download:

```json
{"watchId": "watch-...", "state": "complete", "downloadId": 7,
 "path": "C:\\Users\\you\\Downloads\\export.csv", "bytes": 120,
 "url": "https://example.org/export.csv", "error": null}
```

`state` is `complete`, `interrupted` (with the reason in `error`) or `timeout`. After a
timeout the download fields describe the download that was still going, or are `null` when none
started. By default a watch follows the first download that starts after it was registered.
With `download_id`, it follows that existing download and reports immediately if it has already
ended. Firefox may ask the person to confirm a download first, and the watch includes that time.

With `url_contains`, the watch matches the single URL Firefox reports. For a download started by
clicking a link, that URL can be the redirect destination. For a download started by an extension
through `browser.downloads.download()`, it is the original URL passed to that API. See the
[Firefox redirect behavior report](https://bugzilla.mozilla.org/show_bug.cgi?id=1624757#c8).

The `POST` carries no
cookies, redirects are not followed and a receiver has 10 seconds to answer. A notice that
cannot be delivered is lost, and a watch is dropped when the connection to the server ends. Any
port on this machine is accepted, so the notice, which holds a file path and a URL, goes to
whatever service listens there.

### Web Request Monitoring
- `requests_start_monitoring(profile_id, url_patterns, options=None, tab_id=None)` - Start monitoring web requests
  - `url_patterns`: List of URL patterns to monitor (e.g., `["https://api.example.com/*", "*/api/*"]`)
  - `options`: Optional strict capture settings: `capture_request_bodies` and
    `capture_response_bodies` (booleans, default `true`), `max_body_size` (positive
    integer response bytes, default `50000`) and `content_types_to_capture` (list
    of nonempty strings, default JSON/plain text; empty list selects all supported
    text types). Capture filters, all optional: `methods` and `resource_types` (lists of
    nonempty strings, such as `["POST"]` and `["xmlhttprequest"]`; HTTP methods ignore case)
    capture only matching requests, `min_status` (integer from 100 to 599) lists only
    responses with at least that status, and `failed_only` (boolean, default `false`) lists
    only requests that failed, meaning an error or a status of 400 and above. Unknown fields,
    including `sensitive_headers`, are rejected. Overlapping monitors apply their own body
    policies and filters. See
    [capture options](web-request-monitoring.md#options).
  - `tab_id`: Optional tab ID to monitor (if not provided, monitors all tabs)
  - Returns JSON with `monitor_id` and monitoring status
- `requests_stop_monitoring(profile_id, monitor_id, drain_timeout=5)` - Stop monitoring
  - `monitor_id`: ID of the monitoring session to stop
  - `drain_timeout`: **ignored** — the monitor stops immediately
  - Returns JSON with stop status and statistics
  - Captured data outlives the monitor: the two tools below still answer afterwards
- `requests_list_captured(profile_id, monitor_id, limit=None)` - List captured request summaries
  - Returns JSON with array of request summaries (metadata only, no full content).
    Each entry represents a request chain. `redirects` lists only requests after
    the original, with URL, method and observed status, destination or error.
    Original URL/method stay at the top level; `initial_status_code` and
    `initial_redirect_url` preserve its response. Top-level status/error describe
    the final outcome. Capture selection
    uses the initial URL/method/resource type; outcome filters use the final result.
    See [redirect chains](web-request-monitoring.md#redirect-chains).
  - A request appears once it has completed, so a navigation started a moment ago
    is not in the list yet
  - `MONITOR_NOT_FOUND` for an id that never existed or has been cleared. Monitors
    are cleared when the client that started them disconnects, and when the
    extension loses its connection to the server
  - `limit` (optional, an integer of 1 or more) returns only that many of the last requests
    captured, to keep the answer short on a busy page; the JSON then also has
    `returned_requests`, and `total_requests` still counts everything captured. Anything
    else is rejected by MCP validation before contacting the extension (direct Python
    calls return `{"error": ...}`). To capture less in
    the first place, use the capture filters of `requests_start_monitoring`
- `requests_get_content(profile_id, monitor_id, request_id, include_binary=False, save_request_body_to=None, save_response_body_to=None)` - Get full request/response content
  - Includes original URL/method and response metadata plus the chain's ordered
    `redirects`, excluding the original. Retained response content belongs to the
    final observed request.
  - `include_binary`: **ignored** — non-text bodies never come back as content, only as a size
  - `save_request_body_to`, `save_response_body_to`: **ignored** — `saved_to_file` is always `null`
  - Returns JSON with response headers and bodies allowed by the selected monitor's
    capture policy. `request_headers` is always empty: no listener collects them
  - The request must have been captured by that monitor (`REQUEST_NOT_FOUND`
    otherwise); an unknown monitor returns `MONITOR_NOT_FOUND`. Stopped monitors
    remain readable under their original policies

See [web-request-monitoring.md](web-request-monitoring.md) for the options, the
pattern syntax, where captured data lives, and the full list of parameters that are
accepted and ignored.

#### What response body capture actually delivers

The `webRequest` API does not expose response bodies, so the extension taps the
response stream itself with `webRequest.filterResponseData`. That covers every
matching request, the document load included, and Firefox has already undone any
`Content-Encoding` by the time the bytes arrive — so what you get back is the
real body, not a compressed one.

**You get a body only if you asked for its content type.** `content` is filled
in when the response is text *and* its content type matches
`content_types_to_capture` — which defaults to
`["application/json", "text/plain"]`. An HTML page therefore returns no content
unless you pass `content_types_to_capture: ["text/html"]`. Binary responses
never return content, whatever you pass. In every one of these cases `included`
is `false`, `content` is `null`, and `note` says which reason applied.

**`size_bytes` is the whole body, even when `content` is not.** It counts the
bytes Firefox delivered, so it is right for a body dropped for its content type
and right for one cut short by `max_body_size`; `truncated` is what tells you
the `content` you were given is short of `size_bytes`. It is not read from
`Content-Length`, which compressed HTTP/2 responses routinely omit. `size_bytes` is `null` only when the response could
not be tapped at all: monitoring did not ask for bodies, or Firefox refused the
filter, which it does for a redirect and for a response served from its
alternate-data cache.

`requests_list_captured` is unaffected by any of this. Request metadata comes
from `webRequest` and is captured for every matching request.

### Window Management
- `list_windows(profile_id, populate=True)` - List all browser windows with optional tab details
- `get_window(profile_id, window_id, populate=True)` - Get specific window information
- `get_current_window(profile_id, populate=True)` - Get current active window
- `create_window(profile_id, url=None, window_type="normal", state="normal", focused=True, width=None, height=None, top=None, left=None, incognito=False)` - Create new browser window
  - Firefox always focuses a new window; with `focused=False`, focus goes back to the
    window that had it. The result ends in `(focused)` if the new window has focus
- `close_window(profile_id, window_id)` - Close specific window
- `focus_window(profile_id, window_id)` - Bring window to front and focus it
- `update_window(profile_id, window_id, state=None, focused=None, width=None, height=None, top=None, left=None)` - Update window properties
  - `focused=False` is refused: Firefox cannot take focus away from a window. Call
    `focus_window` on the window that should have it

### Debugging Tools
- `debug_websocket_status()` - Read connected Firefox profile IDs/names, or
  report that none are connected. Does not reconnect extensions or change
  browser state. Use `profiles_list` to discover windows/tabs and choose targets.

## Usage Examples

The examples use an already connected FastMCP `client`. Inspect discovery, then
choose a profile ID for the task. Do not automatically choose the first entry
when several profiles are connected.

```python
import json
import re

discovery = await client.call_tool("profiles_list", {"populate": True})
profiles = json.loads(discovery.content[0].text)["profiles"]
print(profiles)
profile_id = 1  # Use the integer returned by profiles_list().
```

Use that same `profile_id` with IDs discovered in that profile in the following
examples. Replace illustrative tab/window/bookmark IDs with actual results.

### Basic Tab Operations
```python
# List all tabs
tabs = await client.call_tool("tabs_list", {"profile_id": profile_id})

# Create new tab
result = await client.call_tool("tabs_create", {"profile_id": profile_id, "url": "https://example.org"})

# Take screenshot
screenshot = await client.call_tool("tabs_capture_screenshot", {"profile_id": profile_id, "format": "png"})
```

### Gathering Tabs Into Their Own Window
```python
# Find the tabs to gather. Every window is listed, and each line ends with
# "[window {id}, index {n}]", so the tab IDs can be picked out of the listing.
listing = await client.call_tool("tabs_list", {"profile_id": profile_id})

# Open the window they are going to
window = await client.call_tool("create_window", {"profile_id": profile_id, "url": "about:blank"})
window_id = int(re.search(r'ID (\d+)', window.content[0].text).group(1))

# Move them in, keeping the given order, appended at the end
await client.call_tool("tabs_move", {"profile_id": profile_id, "tab_ids": [12, 15, 18], "window_id": window_id})

# Confirm they arrived, and nothing else came along
await client.call_tool("tabs_list", {"profile_id": profile_id, "window_id": window_id})
```

The new window opens with a blank tab of its own, which stays until closed with
`tabs_close`. Its ID is in the scoped `tabs_list` above.

### Reordering Tabs
```python
# Move one tab to the front of its window
await client.call_tool("tabs_move", {"profile_id": profile_id, "tab_ids": 12, "index": 0})

# Move several to the end, in the order given
await client.call_tool("tabs_move", {"profile_id": profile_id, "tab_ids": [12, 15], "index": -1})
```

### History and Bookmarks
```python
# Search history
history = await client.call_tool("history_query", {"profile_id": profile_id, "query": "python", "max_results": 10})

# List bookmarks
bookmarks = await client.call_tool("bookmarks_list", {"profile_id": profile_id})

# Create bookmark
bookmark = await client.call_tool("bookmarks_create", {
    "profile_id": profile_id,
    "title": "Example Site",
    "url": "https://example.org"
})

# Create bookmark folder
folder = await client.call_tool("bookmarks_create_folder", {
    "profile_id": profile_id,
    "title": "My Projects"
})

# Create bookmark in folder
bookmark = await client.call_tool("bookmarks_create", {
    "profile_id": profile_id,
    "title": "Project Repository",
    "url": "https://github.com/example/project",
    "parent_id": "folder_id_here"
})

# Update bookmark title
await client.call_tool("bookmarks_update", {
    "profile_id": profile_id,
    "bookmark_id": "bookmark_id_here",
    "title": "New Title"
})

# Update bookmark URL
await client.call_tool("bookmarks_update", {
    "profile_id": profile_id,
    "bookmark_id": "bookmark_id_here",
    "url": "https://example.org/new"
})

# Rename a folder
await client.call_tool("bookmarks_update", {
    "profile_id": profile_id,
    "bookmark_id": "folder_id_here",
    "title": "Renamed Folder"
})

# Move a bookmark to the top of another folder
await client.call_tool("bookmarks_move", {
    "profile_id": profile_id,
    "bookmark_id": "bookmark_id_here",
    "parent_id": "folder_id_here",
    "index": 0
})
```

### Content Interaction
```python
# Get page text (unlimited)
text = await client.call_tool("content_get_text", {"profile_id": profile_id, "tab_id": 123})

# Get page text with length limit
text = await client.call_tool("content_get_text", {
    "profile_id": profile_id,
    "tab_id": 123,
    "max_length": 1000
})

# Execute JavaScript
result = await client.call_tool("content_execute_script", {
    "profile_id": profile_id,
    "tab_id": 123,
    "code": "document.title"
})
```

### Window Management
```python
# List all windows
windows = await client.call_tool("list_windows", {"profile_id": profile_id, "populate": True})

# Create new window
window = await client.call_tool("create_window", {
    "profile_id": profile_id,
    "url": "https://example.org",
    "width": 800,
    "height": 600
})

# Focus window
await client.call_tool("focus_window", {"profile_id": profile_id, "window_id": 456})
```

### Tab groups

These are Firefox's own tab groups, and need Firefox 139 or later. None of the
four tools activates a tab or focuses a window.

```python
tabs_group(profile_id=profile_id, tab_ids=[12, 15], title="Research", color="blue")
# Tabs grouped into group 1789744400280043
tabs_group(profile_id=profile_id, tab_ids=18, group_id=1789744400280043)
tabs_groups_query(profile_id=profile_id, window_id=1)
# Tab groups (1 found):
# - ID 1789744400280043: Research - blue [window 1]
```

Group IDs are large numbers, not small counters like tab IDs. `tabs_group` reports
one only when it creates the group; `tabs_groups_query` finds any other.

Colours are `blue`, `cyan`, `grey`, `green`, `orange`, `pink`, `purple`, `red` and
`yellow`. Omitting `title` or `color` leaves it as it is, and `title=""` clears it.

Grouping and styling are two calls to Firefox. If the tabs are grouped but the title
or colour cannot be set, `tabs_group` still reports the group, and says what failed:

```
Tabs grouped into group 1789744400280043, but its title/colour could not be set:
<reason>. Retry the styling with tabs_groups_update.
```

What Firefox does on its own:
- A pinned tab is unpinned before it is grouped.
- Private and non-private tabs cannot share a group; the call fails.
- A group whose last tab leaves it is deleted.

For WebSocket protocol details, see [protocol.md](protocol.md).


## Script consent

`content_execute_script` and the generated JavaScript from
`content_execute_predefined` obey the optional extension
[script consent setting](configuration.md#script-injection-consent), off by
default. Each target tab/origin requires its own approval. Requests queue one
tab at a time with a 60-second decision deadline per active prompt; queue wait
is separate. The server allows 300 seconds total for queue wait, approval and
execution. Rejection, prompt expiry and origin changes return a script error
without executing. Timeout does not remember a Deny. Raw/predefined script tool
parameters remain unchanged. Built-in content-reading and file-loading tools
are outside this gate; predefined local generators run before consent.
