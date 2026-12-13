"""Shared Z-Library bridge for both MCP stdio server and Web API CLI calls."""

from __future__ import annotations

import base64
import json
import os
import re
import sys
from pathlib import Path
from typing import Any

from Zlibrary import Zlibrary

SERVER_INFO = {"name": "zlibrary-api-mcp", "version": "0.1.0"}
PROTOCOL_VERSION = "2024-11-05"

TOOLS: list[dict[str, Any]] = [
    {
        "name": "zlibrary_search",
        "title": "Search Z-Library Books",
        "description": (
            "Search books on Z-Library by keyword, author, ISBN, year range, language, or file extension."
        ),
        "annotations": {"readOnlyHint": True, "destructiveHint": False},
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Search query (title, author, ISBN, topic)."},
                "year_from": {"type": "integer", "description": "Optional start publication year."},
                "year_to": {"type": "integer", "description": "Optional end publication year."},
                "languages": {"type": "string", "description": "Optional language filter (e.g. english, chinese)."},
                "extensions": {"type": "string", "description": "Optional format filter (e.g. pdf, epub, mobi)."},
                "order": {"type": "string", "description": "Optional sort order (e.g. popular, bestmatch, date, title)."},
                "page": {"type": "integer", "description": "Page number (default 1)."},
                "limit": {"type": "integer", "description": "Results per page (default 10)."},
            },
            "required": ["query"],
        },
    },
    {
        "name": "zlibrary_book_info",
        "title": "Get Book Details",
        "description": "Get detailed metadata and available formats for a Z-Library book.",
        "annotations": {"readOnlyHint": True, "destructiveHint": False},
        "inputSchema": {
            "type": "object",
            "properties": {
                "book_id": {"type": "string", "description": "Book ID."},
                "hash_id": {"type": "string", "description": "Book hash ID."},
                "switch_language": {"type": "string", "description": "Optional UI language."},
            },
            "required": ["book_id", "hash_id"],
        },
    },
    {
        "name": "zlibrary_most_popular",
        "title": "Get Most Popular Books",
        "description": "Fetch currently most popular books on Z-Library.",
        "annotations": {"readOnlyHint": True, "destructiveHint": False},
        "inputSchema": {
            "type": "object",
            "properties": {
                "switch_language": {"type": "string", "description": "Optional UI language."},
            },
        },
    },
    {
        "name": "zlibrary_downloads_left",
        "title": "Check Downloads Left",
        "description": "Check remaining daily download quota for the authenticated Z-Library account.",
        "annotations": {"readOnlyHint": True, "destructiveHint": False},
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "zlibrary_download_book",
        "title": "Download Z-Library Book",
        "description": "Download a book file from Z-Library to a local directory.",
        "annotations": {"readOnlyHint": False, "destructiveHint": False},
        "inputSchema": {
            "type": "object",
            "properties": {
                "book_id": {"type": "string", "description": "Book ID."},
                "hash_id": {"type": "string", "description": "Book hash ID."},
                "save_dir": {
                    "type": "string",
                    "description": "Target directory to save the downloaded file (defaults to ~/Downloads/zlibrary).",
                },
            },
            "required": ["book_id", "hash_id"],
        },
    },
]


# action -> (Zlibrary method, needs book_id, needs hash_id)
SIMPLE_ACTIONS: dict[str, tuple[str, bool, bool]] = {
    "profile": ("getProfile", False, False),
    "recently": ("getRecently", False, False),
    "recommended": ("getUserRecommended", False, False),
    "similar": ("getSimilar", True, True),
    "saved": ("getUserSaved", False, False),
    "downloaded": ("getUserDownloaded", False, False),
    "save_book": ("saveBook", True, False),
    "unsave_book": ("unsaveUserBook", True, False),
    "delete_book": ("deleteUserBook", True, False),
    "send_to": ("sendTo", True, True),
    "languages": ("getLanguages", False, False),
    "extensions": ("getExtensions", False, False),
    "domains": ("getDomains", False, False),
    "info": ("getInfo", False, False),
    "plans": ("getPlans", False, False),
    "donations": ("getDonations", False, False),
}

_BOOK_PROPS = {
    "book_id": {"type": "string", "description": "Book ID."},
    "hash_id": {"type": "string", "description": "Book hash ID."},
}
_PAGING_PROPS = {
    "order": {"type": "string", "description": "Optional sort order."},
    "page": {"type": "integer", "description": "Page number."},
    "limit": {"type": "integer", "description": "Results per page."},
}


def _simple_tool(name: str, title: str, description: str, props: dict[str, Any], required: list[str], read_only: bool) -> dict[str, Any]:
    return {
        "name": name,
        "title": title,
        "description": description,
        "annotations": {"readOnlyHint": read_only, "destructiveHint": name == "zlibrary_delete_book"},
        "inputSchema": {"type": "object", "properties": props, "required": required},
    }


TOOLS.extend(
    [
        _simple_tool("zlibrary_profile", "Get Profile", "Get the authenticated Z-Library user profile.", {}, [], True),
        _simple_tool("zlibrary_recently", "Recently Added", "Fetch recently added books.", {}, [], True),
        _simple_tool("zlibrary_recommended", "Recommended Books", "Fetch books recommended for the account.", {}, [], True),
        _simple_tool("zlibrary_similar", "Similar Books", "Find books similar to a given book.", _BOOK_PROPS, ["book_id", "hash_id"], True),
        _simple_tool("zlibrary_saved", "Saved Books", "List books saved by the account.", _PAGING_PROPS, [], True),
        _simple_tool("zlibrary_downloaded", "Download History", "List books previously downloaded by the account.", _PAGING_PROPS, [], True),
        _simple_tool("zlibrary_save_book", "Save Book", "Add a book to the account's saved list.", {"book_id": _BOOK_PROPS["book_id"]}, ["book_id"], False),
        _simple_tool("zlibrary_unsave_book", "Unsave Book", "Remove a book from the saved list.", {"book_id": _BOOK_PROPS["book_id"]}, ["book_id"], False),
        _simple_tool("zlibrary_delete_book", "Delete From History", "Remove a book from the download history.", {"book_id": _BOOK_PROPS["book_id"]}, ["book_id"], False),
        _simple_tool(
            "zlibrary_send_to",
            "Send Book",
            "Send a book to the account's email or Kindle address.",
            {**_BOOK_PROPS, "to_type": {"type": "string", "enum": ["email", "kindle"], "description": "Delivery target."}},
            ["book_id", "hash_id", "to_type"],
            False,
        ),
        _simple_tool("zlibrary_languages", "List Languages", "List supported search languages.", {}, [], True),
        _simple_tool("zlibrary_extensions", "List Extensions", "List supported file formats.", {}, [], True),
        _simple_tool("zlibrary_domains", "List Domains", "List available Z-Library domains.", {}, [], True),
        _simple_tool("zlibrary_info", "Site Info", "Get general Z-Library site info.", {}, [], True),
        _simple_tool("zlibrary_plans", "Donation Plans", "Get available plans.", {}, [], True),
        _simple_tool("zlibrary_donations", "Donations", "Get the account's donation records.", {}, [], True),
    ]
)


def _configure_stdio() -> None:
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")


def _safe_filename(name: str) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", name).strip()
    return cleaned or "zlibrary_book"


def _create_client(creds: dict[str, Any] | None = None) -> Zlibrary:
    creds = creds or {}
    remix_userid = creds.get("remix_userid") or os.environ.get("ZLIBRARY_REMIX_USERID")
    remix_userkey = creds.get("remix_userkey") or os.environ.get("ZLIBRARY_REMIX_USERKEY")
    email = creds.get("email") or os.environ.get("ZLIBRARY_EMAIL")
    password = creds.get("password") or os.environ.get("ZLIBRARY_PASSWORD")
    domain = (creds.get("domain") or os.environ.get("ZLIBRARY_DOMAIN") or "").strip()
    proxy = (creds.get("proxy") or os.environ.get("ZLIBRARY_PROXY") or "").strip()

    if proxy:
        os.environ["HTTP_PROXY"] = proxy
        os.environ["HTTPS_PROXY"] = proxy

    client = Zlibrary()
    if domain:
        domain = domain.removeprefix("https://").removeprefix("http://").strip("/")
        client._Zlibrary__domain = domain

    if remix_userid and remix_userkey:
        res = client.loginWithToken(str(remix_userid).strip(), str(remix_userkey).strip())
    elif email and password:
        res = client.login(str(email).strip(), str(password))
    else:
        raise ValueError(
            "Missing Z-Library credentials. Provide remix_userid & remix_userkey or email & password."
        )

    if not client.isLoggedIn():
        msg = (res or {}).get("error") or (res or {}).get("message") or "Z-Library authentication failed"
        raise ValueError(str(msg))
    return client


def _format_book(book: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": book.get("id"),
        "hash": book.get("hash"),
        "title": book.get("title"),
        "author": book.get("author"),
        "year": book.get("year"),
        "language": book.get("language"),
        "extension": book.get("extension"),
        "filesizeString": book.get("filesizeString") or book.get("filesize"),
        "cover": book.get("cover"),
        "description": book.get("description"),
        "href": book.get("href"),
    }


def handle_action(action: str, payload: dict[str, Any]) -> dict[str, Any]:
    if action == "status":
        return {"ok": True, "version": SERVER_INFO["version"]}

    client = _create_client(payload.get("credentials") or payload)

    if action == "login":
        profile = client.getProfile()
        user = (profile or {}).get("user") or {}
        downloads_left = client.getDownloadsLeft()
        return {
            "ok": True,
            "user": {
                "id": user.get("id"),
                "email": user.get("email"),
                "name": user.get("name"),
                "remix_userid": str(user.get("id", "")),
                "remix_userkey": user.get("remix_userkey", ""),
                "downloads_limit": user.get("downloads_limit"),
                "downloads_today": user.get("downloads_today"),
            },
            "downloads_left": downloads_left,
        }

    if action == "search":
        query = payload.get("query") or payload.get("message")
        if not query or not str(query).strip():
            raise ValueError("Missing search query")
        ext = payload.get("extensions")
        extensions = [ext] if isinstance(ext, str) and ext.strip() else ext
        res = client.search(
            message=str(query).strip(),
            yearFrom=payload.get("year_from") or payload.get("yearFrom"),
            yearTo=payload.get("year_to") or payload.get("yearTo"),
            languages=payload.get("languages") or None,
            extensions=extensions or None,
            order=payload.get("order") or None,
            page=payload.get("page") or 1,
            limit=payload.get("limit") or 10,
        )
        if not res or not res.get("success", True):
            raise ValueError((res or {}).get("error") or "Search failed")
        books = [_format_book(b) for b in (res.get("books") or [])]
        return {
            "ok": True,
            "books": books,
            "pagination": res.get("pagination"),
            "exactBooksCount": res.get("exactBooksCount"),
        }

    if action == "most_popular":
        res = client.getMostPopular(switch_language=payload.get("switch_language"))
        if not res or not res.get("success", True):
            raise ValueError((res or {}).get("error") or "Failed to fetch popular books")
        books = [_format_book(b) for b in (res.get("books") or [])]
        return {"ok": True, "books": books}

    if action == "book_info":
        book_id = payload.get("book_id") or payload.get("id")
        hash_id = payload.get("hash_id") or payload.get("hash")
        if not book_id or not hash_id:
            raise ValueError("Missing book_id or hash_id")
        info = client.getBookInfo(book_id, str(hash_id), switch_language=payload.get("switch_language"))
        formats = client.getBookForamt(book_id, str(hash_id))
        return {"ok": True, "info": info, "formats": formats}

    if action == "downloads_left":
        return {"ok": True, "downloads_left": client.getDownloadsLeft()}

    if action == "download":
        book_id = payload.get("book_id") or payload.get("id")
        hash_id = payload.get("hash_id") or payload.get("hash")
        if not book_id or not hash_id:
            raise ValueError("Missing book_id or hash_id")
        result = client.downloadBook({"id": book_id, "hash": str(hash_id)})
        if not result:
            raise ValueError("Failed to download book file (empty response or quota reached)")
        filename, content = result
        safe_name = _safe_filename(filename)
        if payload.get("return_base64"):
            return {
                "ok": True,
                "filename": safe_name,
                "size": len(content),
                "content_base64": base64.b64encode(content).decode("ascii"),
            }
        save_dir = Path(payload.get("save_dir") or (Path.home() / "Downloads" / "zlibrary"))
        save_dir.mkdir(parents=True, exist_ok=True)
        target = save_dir / safe_name
        target.write_bytes(content)
        return {"ok": True, "filename": safe_name, "path": str(target), "size": len(content)}

    if action in SIMPLE_ACTIONS:
        method, needs_book, needs_hash = SIMPLE_ACTIONS[action]
        args: list[Any] = []
        if needs_book:
            book_id = payload.get("book_id") or payload.get("id")
            if not book_id:
                raise ValueError("Missing book_id")
            args.append(book_id)
        if needs_hash:
            hash_id = payload.get("hash_id") or payload.get("hash")
            if not hash_id:
                raise ValueError("Missing hash_id")
            args.append(str(hash_id))
        if action == "send_to":
            to_type = str(payload.get("to_type") or "").strip().lower()
            if to_type not in ("email", "kindle"):
                raise ValueError("to_type must be 'email' or 'kindle'")
            args.append(to_type)
        kwargs: dict[str, Any] = {}
        if action in ("saved", "downloaded"):
            kwargs = {
                k: payload[k] for k in ("order", "page", "limit") if payload.get(k) not in (None, "")
            }
        elif action in ("plans", "info") and payload.get("switch_language"):
            kwargs = {"switch_language": payload["switch_language"]}
        res = getattr(client, method)(*args, **kwargs)
        if isinstance(res, dict) and res.get("success") is False:
            raise ValueError(res.get("error") or res.get("message") or f"{action} failed")
        if isinstance(res, dict) and isinstance(res.get("books"), list):
            res = {**res, "books": [_format_book(b) for b in res["books"]]}
        return {"ok": True, "data": res}

    raise ValueError(f"Unknown action: {action}")


def _mcp_tool_dispatch(name: str, args: dict[str, Any]) -> dict[str, Any]:
    mapping = {
        "zlibrary_search": "search",
        "zlibrary_book_info": "book_info",
        "zlibrary_most_popular": "most_popular",
        "zlibrary_downloads_left": "downloads_left",
        "zlibrary_download_book": "download",
    }
    for tool in TOOLS:
        tool_name = tool["name"]
        if tool_name not in mapping:
            mapping[tool_name] = tool_name.removeprefix("zlibrary_")
    action = mapping.get(name)
    if not action:
        raise ValueError(f"Unknown tool: {name}")
    return handle_action(action, args)


def _send_mcp(msg: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(msg, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def run_mcp_server() -> None:
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            continue

        req_id = req.get("id")
        method = req.get("method", "")
        params = req.get("params") or {}

        if req_id is None:
            continue

        try:
            if method == "initialize":
                _send_mcp(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "protocolVersion": PROTOCOL_VERSION,
                            "capabilities": {"tools": {}},
                            "serverInfo": SERVER_INFO,
                        },
                    }
                )
            elif method == "ping":
                _send_mcp({"jsonrpc": "2.0", "id": req_id, "result": {}})
            elif method == "tools/list":
                _send_mcp({"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}})
            elif method == "tools/call":
                tool_name = params.get("name", "")
                tool_args = params.get("arguments") or {}
                try:
                    data = _mcp_tool_dispatch(tool_name, tool_args)
                    text = json.dumps(data, ensure_ascii=False, indent=2)
                    _send_mcp(
                        {
                            "jsonrpc": "2.0",
                            "id": req_id,
                            "result": {
                                "content": [{"type": "text", "text": text}],
                                "isError": False,
                            },
                        }
                    )
                except Exception as exc:
                    _send_mcp(
                        {
                            "jsonrpc": "2.0",
                            "id": req_id,
                            "result": {
                                "content": [{"type": "text", "text": str(exc)}],
                                "isError": True,
                            },
                        }
                    )
            else:
                _send_mcp(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "error": {"code": -32601, "message": f"Method not found: {method}"},
                    }
                )
        except Exception as exc:
            _send_mcp(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32603, "message": str(exc)},
                }
            )


def main() -> None:
    _configure_stdio()
    if len(sys.argv) >= 3 and sys.argv[1] == "--cli":
        action = sys.argv[2]
        raw = sys.stdin.read().strip()
        payload = json.loads(raw) if raw else {}
        try:
            result = handle_action(action, payload)
            sys.stdout.write(json.dumps(result, ensure_ascii=False))
        except Exception as exc:
            sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
            sys.exit(1)
        return
    run_mcp_server()


if __name__ == "__main__":
    main()
