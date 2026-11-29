# Predefined Scripts

Every browser tool requires an explicit `profile_id` from `profiles_list` in
addition to the action-specific arguments. Tab and monitor IDs are local to that
profile; see [profile discovery](api-reference.md#firefox-profiles).

Predefined scripts are external scripts that generate JavaScript code dynamically and execute it in browser tabs. This powerful feature allows you to create reusable, parameterized browser automation scripts that can be called via the `content_execute_predefined` MCP tool.

## How Predefined Scripts Work

1. **Script Execution**: External script runs with optional arguments
2. **JavaScript Generation**: Script outputs JavaScript code to stdout
3. **Browser Injection**: Generated JavaScript is executed in the specified browser tab
4. **Result Return**: Execution result is returned to the caller

## Creating Predefined Scripts

### 1. Setup Script Directory

When `FOXMCP_EXT_SCRIPTS` is unset, FoxMCP finds shipped examples relative to
the server installation. Direct launches look for `predefined-scripts/` first
and fall back to the source checkout's `predefined-ex/`. The Python package
uses its bundled `examples/`. These defaults work from any working directory.
Set the variable to your own directory to replace the shipped examples, or set
it to an empty string to disable scripts. Bash must be available to run the
shell examples.

On every platform, `.py` scripts (case-insensitive) run with the same Python
interpreter and environment as the FoxMCP server. They must be readable regular
files; no shebang or executable permission is required. Arguments are passed
literally, without shell evaluation. Scripts print JavaScript to stdout and
use stderr for diagnostics. The generator timeout is 30 seconds.

For `.sh` scripts on Windows, install [Git for Windows](https://gitforwindows.org/).

FoxMCP looks for Git Bash beside `git.exe` and in the standard Git installation directories.\
For a custom location, set the executable path before starting the server:

```powershell
$env:FOXMCP_BASH = 'C:\Program Files\Git\bin\bash.exe'
```

Restart FoxMCP after changing its environment.
The WSL `bash.exe` alias is not used automatically.\
Save shell scripts with LF line endings; this repository enforces LF for the bundled shell examples.\
Windows does not need the `chmod` step below.

Set the environment variable to point to your scripts directory:
```bash
export FOXMCP_EXT_SCRIPTS="/path/to/your/scripts"
```

### 2. Claude Code Integration

[claude-ex/CLAUDE.md.template](../claude-ex/CLAUDE.md.template) is a sample
`CLAUDE.md` for the project where you *use* FoxMCP, not for this repository.
Copy it into that project's directory and edit it there; do not copy it over
this checkout's own `CLAUDE.md`:

```bash
cp claude-ex/CLAUDE.md.template /path/to/your/project/CLAUDE.md
```

The sample shows how to:
- Describe FoxMCP and when the agent may use browser tools
- Call predefined scripts, with arguments as a JSON array string
- Note what the bundled example scripts do
- Wrap injected JavaScript in a function

It does not teach script authoring; see [creating scripts](#3-create-executable-script).
The server already lists every available script in the
`content_execute_predefined` description, as described in
[Telling AI Tools What a Script Does](#telling-ai-tools-what-a-script-does).

### 3. Create Executable Script

Scripts must output JavaScript to stdout. Python files must be readable; other
scripts must be executable. Shell example:

**Simple Example** (`get_title.sh`):
```bash
#!/bin/bash
# Simple script that gets page title
echo "(function() { return document.title; })()"
```

**Parameterized Example** (`get_page_info.sh`):
```bash
#!/bin/bash
# Script that takes info type as argument
info_type="${1:-title}"
case "$info_type" in
  "title") echo "(function() { return document.title; })()" ;;
  "url") echo "(function() { return window.location.href; })()" ;;
  "text") echo "(function() { return document.body.innerText.substring(0, 500); })()" ;;
  *) echo "(function() { return document.title + ' - Unknown info type'; })()" ;;
esac
```

**Advanced Example** (`add_banner.sh`):
```bash
#!/bin/bash
# Script that adds a banner with custom message and color
message="${1:-Hello World!}"
color="${2:-blue}"
cat << EOF
(function() {
  const banner = document.createElement('div');
  banner.style.cssText = 'position:fixed;top:0;left:0;width:100%;background:${color};color:white;text-align:center;padding:10px;z-index:9999;';
  banner.textContent = '${message}';
  document.body.insertBefore(banner, document.body.firstChild);
  return 'Banner added: ${message}';
})()
EOF
```

### 4. Make Scripts Executable

```bash
chmod +x /path/to/your/scripts/*.sh
```

## Using Predefined Scripts

### Via MCP Tools

**No Arguments**:
```json
{
  "name": "content_execute_predefined",
  "arguments": {
    "profile_id": 1,
    "tab_id": 123,
    "script_name": "get_title.sh",
    "script_args": ""
  }
}
```

**Single Argument**:
```json
{
  "name": "content_execute_predefined",
  "arguments": {
    "profile_id": 1,
    "tab_id": 123,
    "script_name": "get_page_info.sh",
    "script_args": "[\"url\"]"
  }
}
```

**Multiple Arguments**:
```json
{
  "name": "content_execute_predefined",
  "arguments": {
    "profile_id": 1,
    "tab_id": 123,
    "script_name": "add_banner.sh",
    "script_args": "[\"Welcome to our site!\", \"green\"]"
  }
}
```

### Via Claude Code

Once configured with Claude Code, you can use natural language:

```
User: "Add a red banner saying 'Under Maintenance' to the current page"
Claude: I'll add a maintenance banner to your page using a predefined script.
```

Claude Code will call:
```
content_execute_predefined(profile_id=profile_id, tab_id=current_tab, script_name="add_banner.sh", script_args='["Under Maintenance", "red"]')
```

## Script Output Types

Predefined scripts output JavaScript code that gets executed in the browser tab. **Recommended practice** is to wrap code in an immediately invoked function expression (IIFE) for better isolation:

```bash
#!/bin/bash
# Simple value return (wrapped in IIFE for isolation)
echo "(function() { return document.title; })()"
```

```bash
#!/bin/bash
# Complex operations with return value
echo "(function() { return 'Script completed: ' + document.title; })()"
```

```bash
#!/bin/bash
# Execute actions and return status messages
echo "(function() { document.body.style.backgroundColor = 'lightblue'; return 'Background changed successfully'; })()"
```

**Benefits of IIFE pattern:**
- Prevents variable conflicts with page code
- Creates isolated scope for script execution
- Enables proper return value handling
- Follows JavaScript best practices

## Security Features

- ✅ **Path Traversal Protection**: Script names cannot contain `..`, `/`, or `\`
- ✅ **Character Validation**: Only alphanumeric, underscore, dash, and dot allowed
- ✅ **Directory Containment**: Scripts must be within `FOXMCP_EXT_SCRIPTS` directory
- ✅ **Executable Validation**: Scripts must have execute permissions
- ✅ **JSON Validation**: Arguments must be valid JSON array of strings
- ✅ **Timeout Protection**: Scripts timeout after 30 seconds
- ✅ **Audit Logging**: Every invocation and every refusal is logged

### What Gets Logged

Script execution is the one place an MCP client can run a program on your machine, so the server records each attempt. A normal run produces three lines:

```
INFO:server.mcp_tools:Running predefined script 'bugzilla-comment.sh' in tab 17 with 'Please run mozregression to find the regression window.'
INFO:server.mcp_tools:Predefined script 'bugzilla-comment.sh' generated 133 bytes of JavaScript in 0.2s; injecting into tab 17
INFO:server.mcp_tools:Predefined script 'bugzilla-comment.sh' completed in tab 17 (https://bugzilla.mozilla.org/show_bug.cgi?id=1992198)
```

Refusals and failures are logged at `WARNING`, so `grep WARNING` finds everything that did not go to plan:

```
WARNING:server.mcp_tools:Predefined script refused: name '../../../etc/passwd' contains a path separator or '..'
WARNING:server.mcp_tools:Predefined script 'broken.sh' exited 2 after 0.4s: 'cannot reach the page'
```

Two deliberate choices about content:

- **Arguments are logged**, truncated at 120 characters with the full length noted. Knowing that `element-send-message.sh` ran without knowing what it sent is not an audit trail. The consequence is that message and comment text reaches the log file, which on the default setup is `foxmcp.log` in plain text — readable by anything running as you, which under FoxMCP's threat model can already read the browser profile.
- **The generated JavaScript is never logged**, only its size. A DOM-walking script runs to tens of kilobytes and would bury everything else.

The completion line names the **URL**, not just the tab id, because the tab may have navigated between the caller choosing it and the script running — the URL is what says where the code actually landed.

## Best Practices

1. **Error Handling**: Always include error handling in your scripts
2. **Validation**: Validate input arguments before using them
3. **Documentation**: Give every script a `foxmcp-description` line; see [Telling AI Tools What a Script Does](#telling-ai-tools-what-a-script-does)
4. **Testing**: Test scripts independently before using with FoxMCP
5. **Security**: Never accept untrusted input or execute dangerous commands

## Telling AI Tools What a Script Does

`content_execute_predefined`'s description lists every script it can run, so an
MCP client knows the names and what each one is for without being told
anywhere else. Two lines in a script's header control its entry:

```bash
#!/bin/bash
# foxmcp-description: In a YouTube tab, play, pause or toggle the video and report its state
# foxmcp-args: [play|pause|toggle]
```

which the client sees as:

```
Available scripts:
- youtube-play-pause.sh [play|pause|toggle]: In a YouTube tab, play, pause or toggle the video and report its state
```

- Both lines must be in the first 30 lines. Any comment syntax works (`#`, `//`,
  `--`), since the server looks for the text `foxmcp-description:` itself.
- `foxmcp-args` is optional. Leave it out for a script that takes no arguments.
- Each value is cut at 200 characters.

**Without the marker**, the first line of the script's opening comment block is
used instead, skipping the shebang, blank comments, editor settings and lines
starting with `Copyright`, `SPDX-`, `Usage:`, `Example:` or `Arguments:`. That
line is often just a title ("DOM Summarization Script"), so add the marker to
any script an agent should pick correctly. A script with no usable comment at
all is listed by name only, on an `Also available, without a description` line.

**Only scripts the tool would run are listed:** readable `.py` files and
other executable regular files
directly in the directory, named with letters, digits, `.`, `_` and `-`, not starting with
a dot.

**The list is read when the server starts.** A script you add later runs at once
but is listed only after a restart. Under `--stdio` that happens whenever your
MCP client starts the server.

**Print usage on bad arguments.** When a script exits non-zero, the error the
client gets carries its stdout and stderr (each cut at 2,000 characters), so a
usage message tells an agent that guessed wrong how to call the script:

```
Error: Script 'gcal-cal-event-js.sh' failed with exit code 1.
stdout: Usage: /path/to/your/scripts/gcal-cal-event-js.sh "Event Title" day time
```

The script name in it is the full path, because the server runs the script by
its absolute path.

Each listed script costs roughly 35 tokens of every client's context. A large
directory of scripts an agent never needs is worth splitting out.

## Loading local files

Call `content_load_file(profile_id, tab_id, path, mime_type=None)` first. Python reads the
regular file and streams it over a temporary localhost HTTP URL to the extension.
The result contains its original basename, MIME type, size, modification time
and a `file_id`; it contains neither the local directory nor file bytes.
An explicit `mime_type` overrides filename inference. Unknown extensions use
`application/octet-stream`.

The download starts during the tool call; a successful result means it has
finished and the handle is ready. The fetch timeout is 110 seconds. If loading
fails, retry the tool to create a new transfer.

The File is available in that tab's extension-isolated scope:

```javascript
const file = globalThis.foxmcpFiles.get(fileId);
```

The handle expires five minutes after loading finishes, and navigation destroys
the map. An already assigned file input remains valid after handle expiry or
deletion. Delete the
entry after use with `globalThis.foxmcpFiles.delete(fileId)`. The page cannot
read this map directly. Clone the File into the page before assigning it through
the page's own DataTransfer; [set-file-input.py](../predefined-ex/set-file-input.py)
demonstrates this and dispatches `input` and `change` events. The package and
GitHub installer include it; for a custom collection, copy that Python
example into `FOXMCP_EXT_SCRIPTS`. Choose `profile_id` from `profiles_list` and a tab in that profile. Then call:

```python
content_load_file(profile_id=profile_id, tab_id=17, path="/home/me/reports/report.pdf",
                  mime_type="application/pdf")
# Returns JSON including file_id, name="report.pdf", type and size.
content_execute_predefined(profile_id=profile_id, tab_id=17, script_name="set-file-input.py",
                           script_args='["<returned file_id>", "input[type=file]"]')
```

Loading does not click a button, open a picker, choose an input, or submit a
form. Scripts can implement those page-specific steps, including interception
of dynamically created inputs. The example replaces the input's selection
with one file; compose a DataTransfer with several loaded handles for multiple
files. Folder traversal and relative-path metadata are not part of this initial
single-file primitive. Private tabs are refused.

Large responses can use Firefox temporary disk storage because fetching happens
in the background page. Do not convert the Blob or File to an ArrayBuffer merely
to wrap it: `new File([blob], name, {type})` preserves the existing backing blob.
The receiving site's own reads may still allocate the whole file.

## Example Script Collection

Create a collection of useful scripts:

**`dom-summarize.sh`** - Simplify DOM tree for AI agent understanding:
```bash
#!/bin/bash
# Simplifies complex DOM trees into a readable hierarchical structure showing
# only interactive elements that users see and interact with. This allows AI
# agents to easily understand page components without parsing full HTML.
#
# Features:
# - Extracts visible interactive elements (input, textarea, select, button, a, option)
# - Assigns persistent dsid attributes for future reference and interaction
# - Shows hierarchical nesting with indentation
# - Flattens non-interesting containers for clarity
#
# Arguments:
#   $1 - Optional: "onscreen" to filter only elements visible in viewport
#   $2 - Optional: "withpos" to include position/size (only with "onscreen")
# Usage:
#   dom-summarize.sh                    # All visible elements
#   dom-summarize.sh onscreen           # Only viewport-visible elements
#   dom-summarize.sh onscreen withpos   # With position info (x,y,width,height)
```
See `predefined-ex/dom-summarize.sh` for full implementation.

**`read-console.py`** - Read what the page logged to its console:
```python
# foxmcp-description: Read what the page logged to its console and its uncaught errors; ...
# foxmcp-args: [--level log|info|warn|error|debug|uncaught] [--pattern TEXT] [--limit 1-500] [--clear]
```
Recording starts with the first call on a page, because wrapping `console` on every page from the
start would change stack locations and cost time on pages nobody is debugging, and it ends when
the tab navigates. So call it once before the action to debug, and again afterwards:
```json
{"name": "content_execute_predefined", "arguments": {"profile_id": 1, "tab_id": 123,
 "script_name": "read-console.py", "script_args": "[\"--level\", \"error\", \"--clear\"]"}}
```
It answers `{"started": true, "entries": []}` on that first call and then the entries
(`log`, `info`, `warn`, `error`, `debug`, plus `uncaught` errors and unhandled promise rejections,
which `--level error` includes). At most 500 entries are kept, each cut to 2,000 characters.
The entries live in the tab's script scope as `globalThis.foxmcpConsole`. See
`predefined-ex/read-console.py`.

**`extract_links.sh`** - Extract all links from page:
```bash
#!/bin/bash
echo "(function() { return Array.from(document.links).map(link => ({text: link.textContent.trim(), url: link.href})).slice(0, 10); })()"
```

**`highlight_text.sh`** - Highlight text on page:
```bash
#!/bin/bash
search_text="${1:-example}"
cat << EOF
(function() {
  const searchText = '${search_text}';
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  const textNodes = [];
  while (node = walker.nextNode()) {
    if (node.textContent.toLowerCase().includes(searchText.toLowerCase())) {
      textNodes.push(node);
    }
  }
  textNodes.forEach(textNode => {
    const parent = textNode.parentNode;
    const wrapper = document.createElement('span');
    wrapper.style.backgroundColor = 'yellow';
    wrapper.textContent = textNode.textContent;
    parent.replaceChild(wrapper, textNode);
  });
  return 'Highlighted ' + textNodes.length + ' instances of "' + searchText + '"';
})()
EOF
```

**`count_elements.sh`** - Count specific elements:
```bash
#!/bin/bash
element_type="${1:-div}"
echo "(function() { return document.querySelectorAll('${element_type}').length + ' ${element_type} elements found'; })()"
```

## Advanced Features

### Error Handling in Scripts

```bash
#!/bin/bash
# Script with proper error handling
if [ -z "$1" ]; then
  echo "(function() { return 'Error: Missing required argument'; })()"
  exit 1
fi

search_term="$1"
cat << EOF
(function() {
  try {
    const elements = document.querySelectorAll('*');
    let count = 0;
    elements.forEach(el => {
      if (el.textContent.toLowerCase().includes('${search_term}'.toLowerCase())) {
        count++;
      }
    });
    return 'Found "' + '${search_term}' + '" in ' + count + ' elements';
  } catch (error) {
    return 'Script error: ' + error.message;
  }
})()
EOF
```

### Multi-language Support

Python generators use the server interpreter on Windows, Linux and macOS,
including its virtual environment. Other languages use executable scripts and
their shebang on Linux/macOS; Windows shell scripts require Git Bash.

Use `json.dumps` to embed argument values safely in generated JavaScript:

**Python Example** (`greet.py`):
```python
# foxmcp-description: Return a greeting from the page
# foxmcp-args: <name>
import json
import sys

if len(sys.argv) != 2:
    print("Usage: greet.py <name>", file=sys.stderr)
    sys.exit(1)

message = json.dumps("Hello " + sys.argv[1])
print(f"(() => {message})()")
```

## Testing Scripts

Test your scripts independently before using with FoxMCP:

```bash
# Test script output
./your_script.sh "test argument"

# Should output valid JavaScript
# Example output: (function() { return 'Hello test argument'; })()
```

## Troubleshooting

### Common Issues

1. **Script not found**: Check `FOXMCP_EXT_SCRIPTS` environment variable
2. **Permission denied**: Python scripts need read permission; other scripts need execute permission (`chmod +x script.sh` on Linux/macOS).
3. **Invalid JavaScript**: Test script output manually
4. **Timeout errors**: Optimize script for faster execution (< 30 seconds)
5. **Argument parsing**: Ensure arguments are properly escaped and validated

### Debug Logging

The server logs script execution at `INFO`, so run it in the foreground to watch
scripts resolve and execute. There is no verbosity flag.

For the browser side of a failing script, set `ENABLE_DEBUG_LOGGING_TO_SERVER = true`
in `extension/background.js` — see [Debug Logging](configuration.md#debug-logging).
