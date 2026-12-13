import type { IncomingMessage, ServerResponse } from 'node:http'

export function serveLocalPublish(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void>
