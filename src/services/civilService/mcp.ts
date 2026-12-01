import type { PluginConfig } from '../pluginConfig.js'

export const examMcp = {
  essay: {
    name: '申论复盘 MCP',
    repo: 'https://github.com/liuyuexi1987/shenlun-review-pro',
    revision: '66c49941aaadc2737e13b6d887363b3950629734',
  },
  jobs: {
    name: '国考岗位 MCP',
    repo: 'https://github.com/Mouseminar/guokao_mcp',
    revision: '89e22c00570b39cd6f3a84c930ec34f69d9519c3',
  },
} as const
export type ExamMcp = keyof typeof examMcp

export function examMcpConfig(
  preset: ExamMcp,
  directory: string,
  interpreter: string,
  positionTable = ''
): PluginConfig {
  const root = directory.trim().replace(/[\\/]+$/, '')
  const absolute = /^(?:[a-z]:[\\/]|\/|\\\\)/i
  const table = positionTable.trim()
  if (
    !absolute.test(root) ||
    root.includes('\0') ||
    !interpreter.trim() ||
    interpreter.includes('\0') ||
    (preset === 'jobs' &&
      table &&
      (!absolute.test(table) || table.includes('\0') || !/\.xlsx?$/i.test(table)))
  ) {
    throw new Error('Invalid local path')
  }
  // The position server's main() binds an SSE port. Run its exported FastMCP object
  // over stdio and keep its log beside the user's local copy of the position table.
  const args =
    preset === 'essay'
      ? [
          '-c',
          // The grading engine spawns Python children and exchanges UTF-8 JSON with them.
          "import os, runpy, sys; os.environ['PYTHONUTF8'] = '1'; runpy.run_path(sys.argv[1], run_name='__main__')",
          root + '/plugins/shenlun-review/skills/shenlun-review-pro/scripts/shenlun_mcp_server.py',
        ]
      : [
          '-c',
          [
            'import os, runpy, sys',
            ...(table
              ? [
                  'from pathlib import Path',
                  "os.environ['GUOKAO_EXCEL_PATH'] = str(Path(sys.argv[2]).resolve(strict=True))",
                ]
              : []),
            'os.chdir(sys.argv[1])',
            "runpy.run_path('mcp_server.py')['mcp'].run(transport='stdio')",
          ].join('; '),
          root,
          ...(table ? [table] : []),
        ]
  return {
    id: crypto.randomUUID(),
    kind: 'stdio',
    name: examMcp[preset].name,
    command: interpreter.trim(),
    args: ['-X', 'utf8', ...args],
    researchEnabled: false,
  }
}
