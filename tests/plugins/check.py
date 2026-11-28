"""Check the packaged native plugin implementation without an external account."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import uuid
from fixture import http_fixture


def check(executable, assets):
    with tempfile.TemporaryDirectory() as profile, http_fixture() as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        with subprocess.Popen([executable, assets, profile], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, text=True, encoding='utf-8') as host:
            assert 'origin' in json.loads(host.stdout.readline())
            def rpc(action, plugin, **values):
                req = str(uuid.uuid4())
                message = {'Id': req, 'Type': 'workspace-plugins', 'Action': action,
                           'Payload': json.dumps(dict(pluginId=plugin, **values))}
                host.stdin.write(json.dumps(message)+'\n')
                host.stdin.flush()
                result = json.loads(host.stdout.readline())
                assert result['id'] == req and result['channel'] == 'workspace-plugins'
                return result

            try:
                configs = [
                    dict(kind='stdio', command=sys.executable, args=[str(Path(__file__).with_name('fixture.py').resolve()), '--check-env'],
                         environment={'WORKSPACE_PLUGIN_FIXTURE': 'value-for-this-session'}),
                    dict(kind='http', endpoint='http://127.0.0.1:'+str(server.server_port)+'/mcp', token='fixture-session-secret'),
                ]
                for config in configs:
                    plugin = str(uuid.uuid4())
                    hello = rpc('connect', plugin, **config)
                    assert {t['name'] for t in hello.get('value', {}).get('tools', [])} == {'find_minutes','count_notes'}, hello
                    tools = {t['name']: t for t in hello['value']['tools']}
                    assert tools['find_minutes']['readOnly'] is True and tools['find_minutes']['destructive'] is False
                    assert tools['count_notes']['readOnly'] is not True
                    # A reloaded WebView can explicitly reconnect to the same native host.
                    assert 'tools' in rpc('connect', plugin, **config)['value']
                    result = rpc('call',plugin,tool='find_minutes',arguments={'query':'交付日期'})
                    assert 'KM-42：交付日期已确认。' in result['value']['text'], result
                    result = rpc('call',plugin,tool='count_notes',arguments={})
                    assert json.loads(result['value']['text']) == {'count':2}
                    assert rpc('call',plugin,tool='find_minutes',arguments={'query':'error'})['error'] == 'tool'
                    assert 'error' not in rpc('disconnect',plugin)
                    assert rpc('call',plugin,tool='count_notes',arguments={})['error'] == 'offline'
                    print('PASS',config['kind'],'connection, paged discovery, text, JSON, tool error and disconnect',flush=True)
                rejected = rpc('connect', str(uuid.uuid4()), **{**configs[1], 'token':'wrong-token'})
                assert 'error' in rejected and 'wrong-token' not in repr(rejected)
            finally:
                host.stdin.close()
                server.shutdown()


if __name__ == '__main__':
    check(*sys.argv[1:3])
