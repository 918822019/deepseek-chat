import type { IncomingMessage, ServerResponse } from 'node:http'

export function serveExamPapers(req: IncomingMessage, res: ServerResponse, url: URL): void
