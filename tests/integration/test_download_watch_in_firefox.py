"""Download observation through the Firefox extension's normal protocol handlers."""

import asyncio
import json
from pathlib import Path
import uuid
import zipfile

import pytest

from test_config import profile_connection
from test_file_loading import browser_request, upload_page  # noqa: F401


# Supply controlled download records and delay one lookup inside the test XPI.
# The production request handler, socket lifecycle and watch logic run unchanged.
TEST_CONTROLS = r"""
(() => {
  const handleTest = handleTestAction;
  let releaseSearch;
  let queries = [];
  handleTestAction = async (id, action, data) => {
    switch (action) {
      case 'test.downloads.configure':
        browser.downloads.search = async query => {
          queries.push(query);
          if (query.id !== undefined && data.delayLookup && !releaseSearch) {
            await new Promise(resolve => { releaseSearch = resolve; });
          }
          if (query.id !== undefined) return data.items.filter(item => item.id === query.id);
          return data.items.slice(0, query.limit);
        };
        break;
      case 'test.downloads.release':
        releaseSearch();
        // Let the resumed handler and any follow-up download lookup settle.
        await new Promise(resolve => setTimeout(resolve, 0));
        break;
      case 'test.downloads.state':
        break;
      default:
        return handleTest(id, action, data);
    }
    sendResponse(id, action, {
      pending: Boolean(releaseSearch), watches: downloadWatches.size, queries
    });
  };
})();
"""


@pytest.fixture
def firefox_extension(tmp_path):
    root = Path(__file__).resolve().parents[2]
    source = root / "dist/packages/foxmcp@codemud.org.xpi"
    target = tmp_path / "download-watch-test.xpi"
    with zipfile.ZipFile(source) as original, zipfile.ZipFile(target, "w") as custom:
        for item in original.infolist():
            contents = original.read(item.filename)
            if item.filename == "manifest.json":
                manifest = json.loads(contents)
                manifest["background"]["scripts"].append("download-test-controls.js")
                contents = json.dumps(manifest).encode()
            custom.writestr(item, contents)
        custom.writestr("download-test-controls.js", TEST_CONTROLS)
    return target


def download_item(download_id, *, private=False):
    return {
        "id": download_id,
        "incognito": private,
        "state": "in_progress",
        "url": "https://example.org/export.csv",
        "fileSize": -1,
        "bytesReceived": 0,
    }


@pytest.mark.asyncio
@pytest.mark.parametrize("private_count", [1, 21])
async def test_download_limit_excludes_private_entries(server_with_extension, private_count):
    server = server_with_extension["server"]
    items = [download_item(index, private=True) for index in range(private_count)]
    items.extend([download_item(100), download_item(101)])
    await browser_request(server, "test.downloads.configure", {"items": items})

    result = await browser_request(server, "content.list_downloads", {"limit": 1})
    assert [item["id"] for item in result["downloads"]] == [100]
    state = await browser_request(server, "test.downloads.state", {})
    expected_queries = [{"orderBy": ["-startTime"], "limit": 21}]
    if private_count == 21:
        expected_queries.append({"orderBy": ["-startTime"]})
    assert state["queries"] == expected_queries


@pytest.mark.asyncio
async def test_download_lookup_cannot_register_on_replacement_socket(
    server_with_extension, upload_page  # noqa: F811
):
    server = server_with_extension["server"]
    original = profile_connection(server)
    await browser_request(server, "test.downloads.configure", {
        "items": [download_item(7)], "delayLookup": True
    })
    watch = asyncio.create_task(original.send_request_and_wait({
        "id": str(uuid.uuid4()),
        "type": "request",
        "action": "content.watch_download",
        "data": {"callbackUrl": upload_page, "timeoutMs": 60000, "downloadId": 7},
    }))
    try:
        for _ in range(50):
            state = await browser_request(server, "test.downloads.state", {})
            if state["pending"]:
                break
            await asyncio.sleep(0.02)
        assert state["pending"], state

        await original.extension_connection.close()
        assert "disconnect" in (await watch)["error"].lower()
        assert await server.wait_for_extension_connection(timeout=10)
        assert profile_connection(server) is not original

        state = await browser_request(server, "test.downloads.release", {})
        assert state["watches"] == 0, state
    finally:
        if not watch.done():
            watch.cancel()
            await asyncio.gather(watch, return_exceptions=True)
