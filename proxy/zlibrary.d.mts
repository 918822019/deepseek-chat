import type { IncomingMessage, ServerResponse } from 'node:http'

export function serveZlibrary(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void>
