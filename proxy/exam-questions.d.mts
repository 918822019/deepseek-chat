import type { IncomingMessage, ServerResponse } from 'node:http'

export function serveExamQuestions(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL
): Promise<void>
