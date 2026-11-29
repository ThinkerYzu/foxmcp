"""Console recording must tolerate page values and methods that throw."""

import ast
from pathlib import Path

import pytest
import pytest_asyncio

from test_config import profile_connection
from test_file_loading import browser_request, open_fixture, upload_page  # noqa: F401


@pytest_asyncio.fixture
async def console_page(server_with_extension, upload_page, monkeypatch):  # noqa: F811
    server = server_with_extension["server"]
    tab_id = await open_fixture(server, upload_page)
    profile_id = profile_connection(server).profile_id
    script_dir = Path(__file__).resolve().parents[2] / "predefined-ex"
    monkeypatch.setenv("FOXMCP_EXT_SCRIPTS", str(script_dir))
    tool = await server.mcp_tools.mcp.get_tool("content_execute_predefined")

    async def execute(script):
        result = await browser_request(
            server, "content.execute_script", {"tabId": tab_id, "script": script}
        )
        return result["result"]

    async def read_console():
        reply = await tool.fn(profile_id=profile_id, tab_id=tab_id, script_name="read-console.py")
        assert reply.startswith("Predefined script 'read-console.py' result"), reply
        return ast.literal_eval(reply.split("\n", 1)[1])

    try:
        yield execute, read_console
    finally:
        await browser_request(server, "tabs.close", {"tabId": tab_id})


@pytest.mark.asyncio
async def test_console_still_runs_with_an_unformattable_argument(console_page):
    execute, read_console = console_page
    assert (await read_console())["started"] is True
    result = await execute("""window.wrappedJSObject.eval(`
        (() => {
          const {proxy, revoke} = Proxy.revocable({}, {});
          revoke();
          console.log('still runs', proxy);
          return true;
        })()
    `)""")
    assert result is True
    assert (await read_console())["entries"] == [
        {"level": "log", "message": "still runs [unformattable]"}
    ]


@pytest.mark.asyncio
async def test_throwing_console_property_does_not_abort_recorder_setup(console_page):
    execute, read_console = console_page
    await execute("""window.wrappedJSObject.eval(`
        Object.defineProperty(console, 'info', {
          get() { throw new Error('info unavailable'); },
        });
        true;
    `)""")
    assert await read_console() == {"started": True, "entries": []}
    await execute("""window.wrappedJSObject.eval("console.warn('still recording'); true;")""")
    assert await read_console() == {
        "started": False,
        "entries": [{"level": "warn", "message": "still recording"}],
    }
