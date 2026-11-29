"""A local MCP test server with paged tools, stdio and Streamable HTTP/SSE."""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

QUERY_TOOL = {
    'name': 'find_minutes', 'title': '检索会议纪要', 'description': '按关键词查询测试资料。',
    'annotations': {'readOnlyHint': True, 'destructiveHint': False},
    'inputSchema': {'type': 'object', 'required': ['query'], 'properties': {
        'query': {'type': 'string', 'title': '关键词'}}, 'additionalProperties': False},
}
STATS = {'name': 'count_notes', 'description': 'Count the available notes.',
         'inputSchema': {'type': 'object', 'properties': {}, 'additionalProperties': False}}


def respond(message):
    if 'id' not in message:
        return None
    method = message['method']
    reply = {'jsonrpc': '2.0', 'id': message['id']}
    if method == 'initialize':
        result = {'protocolVersion': '2025-11-25', 'capabilities': {'tools': {}},
                  'serverInfo': {'name': 'workspace-fixture', 'version': '1.0'}}
    elif method == 'tools/list':
        result = {'tools': [STATS]} if message.get('params', {}).get('cursor') == 'page2' else {
            'tools': [QUERY_TOOL], 'nextCursor': 'page2'}
    elif method == 'tools/call':
        params = message['params']
        if params['name'] == 'count_notes':
            result = {'content': [], 'structuredContent': {'count': 2}}
        else:
            query = params['arguments']['query']
            if query == 'error':
                result = {'isError': True, 'content': [{'type': 'text', 'text': 'fixture rejected the query'}]}
            elif query == 'auto-delivery':
                result = {'content': [], 'structuredContent': {'results': [
                    {'title': '交付日程', 'content': 'KM-AUTO-42 已确认交付日程。', 'url': 'https://example.org/confirmed'}
                ]}}
            elif query == 'duplicate-sources':
                result = {'content': [], 'structuredContent': {'results': [
                    {'title': '交付日程', 'content': 'KM-AUTO-42 已确认交付日程。', 'url': 'https://example.org/confirmed#date'},
                    {'title': '交付负责人', 'content': 'KM-MERGED-42 已确认负责人。', 'url': 'https://example.org/confirmed?utm_source=fixture#owner'},
                    {'title': '验收纪要', 'content': 'KM-NOTES-42 验收规则。', 'url': 'https://example.org/meeting'}
                ]}}
            elif query == 'sources':
                result = {'content': [], 'structuredContent': {'results': [
                    {'title': '项目交付', 'content': 'KM-42 交付记录', 'contentUrl': 'https://example.org/delivery',
                     'referenceId': 'record-42'},
                    {'title': '未定稿', 'content': 'EXCLUDED-984', 'url': 'https://example.org/draft'},
                    {'title': '项目交付补充', 'content': 'KM-43 交付补充', 'url': 'https://example.org/delivery'}
                ]}}
            else:
                result = {'content': [{'type': 'text', 'text': 'KM-42：' + query + '已确认。'}],
                          'structuredContent': {'record': 'KM-42'}}
    elif method == 'ping':
        result = {}
    else:
        reply['error'] = {'code': -32601, 'message': 'Method not found'}
        return reply
    reply['result'] = result
    return reply


class HTTP(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_error(405)

    def do_DELETE(self):
        self.send_response(204)
        self.end_headers()

    def do_POST(self):
        if self.path != '/mcp':
            self.send_error(404)
            return
        if self.headers.get('Authorization') != 'Bearer fixture-session-secret':
            self.send_error(401)
            return
        if self.headers.get('Transfer-Encoding', '').lower() == 'chunked':
            parts = []
            while True:
                size = int(self.rfile.readline().split(b';')[0].strip(), 16)
                if not size:
                    self.rfile.readline()
                    break
                parts.append(self.rfile.read(size))
                self.rfile.readline()
            body = b''.join(parts)
        else:
            body = self.rfile.read(int(self.headers.get('Content-Length', 0)))
        request = json.loads(body)
        method = request.get('method')
        if method not in ('initialize', 'server/discover') and self.headers.get('Mcp-Session-Id') != 'fixture-session':
            self.send_error(400)
            return
        reply = respond(request)
        if reply is None:
            self.send_response(202)
            self.end_headers()
            return
        sse = method in ('tools/list', 'tools/call')
        body = json.dumps(reply, ensure_ascii=False).encode()
        if sse:
            body = b'event: message\ndata: ' + body + b'\n\n'
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream' if sse else 'application/json')
        if method == 'initialize':
            self.send_header('Mcp-Session-Id', 'fixture-session')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def http_fixture():
    return ThreadingHTTPServer(('127.0.0.1', 0), HTTP)


if __name__ == '__main__':
    if '--check-env' in sys.argv and os.getenv('WORKSPACE_PLUGIN_FIXTURE') != 'value-for-this-session':
        sys.exit('Missing fixture environment')
    for line in sys.stdin.buffer:
        reply = respond(json.loads(line))
        if reply is not None:
            print(json.dumps(reply), flush=True)
