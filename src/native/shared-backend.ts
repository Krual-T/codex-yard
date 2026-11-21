import { once } from 'node:events';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import WebSocket, { WebSocketServer } from 'ws';
import { isRecord } from '../../lib/codex-protocol.ts';
import { handoffAttachments, type StageAttachment } from './attachment-handoff.ts';

/** A one-to-one transport: the desktop still owns initialization, request IDs and approvals. */
export async function createSharedBackendForwarder(options: { socketPath: string; port: number; stageAttachment?: StageAttachment }) {
  const server = createServer((_request, response) => { response.writeHead(404).end(); });
  const clients = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  server.on('upgrade', (request, socket, head) => {
    const address = server.address();
    const port = address && typeof address !== 'string' ? address.port : options.port;
    // Like the CLI's native TCP transport, this endpoint is for native clients.
    // Browser clients use Yard's authenticated/same-origin HTTP and WS boundary.
    if ('origin' in request.headers || ![`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(request.headers.host ?? '')) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); return;
    }
    if (request.url !== '/rpc') {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); return;
    }
    clients.handleUpgrade(request, socket, head, client => clients.emit('connection', client, request));
  });
  const upstreams = new Set<WebSocket>();
  clients.on('connection', client => {
    const upstream = new WebSocket('ws://localhost/rpc', {
      createConnection: () => createConnection({ path: options.socketPath }),
      handshakeTimeout: 8000, perMessageDeflate: false,
    });
    upstreams.add(upstream);
    const ready = once(upstream, 'open');
    // Install rejection handling immediately, even if the client has not sent a frame.
    void ready.catch(() => {});
    let incoming = Promise.resolve();
    function close() {
      if (client.readyState === WebSocket.OPEN) client.close(1011, 'Shared backend connection closed');
      if (upstream.readyState === WebSocket.OPEN) upstream.close();
      else if (upstream.readyState === WebSocket.CONNECTING) upstream.terminate();
    }
    client.on('error', close);
    client.on('close', close);
    upstream.on('error', close);
    upstream.on('close', () => { upstreams.delete(upstream); close(); });
    upstream.on('message', (data, isBinary) => {
      if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary });
    });
    client.on('message', (data, isBinary) => {
      let message: unknown;
      if (!isBinary) { try { message = JSON.parse(data.toString()); } catch { /* Let the backend report invalid JSON. */ } }
      // An approval response belongs to an already running request. It must
      // remain deliverable while a different input is copying an attachment.
      if (isRecord(message) && !('method' in message) && 'id' in message && ('result' in message || 'error' in message)) {
        void ready.then(() => {
          if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
        }).catch(close);
        return;
      }
      // Preserve admission order for requests and notifications, including inputs.
      incoming = incoming.then(async () => {
        await ready;
        if (client.readyState !== WebSocket.OPEN || upstream.readyState !== WebSocket.OPEN) return;
        try {
          const transformed = await handoffAttachments(message, options.stageAttachment);
          upstream.send(transformed === message ? data : JSON.stringify(transformed), { binary: isBinary });
        } catch (error) {
          if (isRecord(message) && (typeof message.id === 'number' || typeof message.id === 'string')) {
            client.send(JSON.stringify({ ...(message.jsonrpc ? { jsonrpc: message.jsonrpc } : {}), id: message.id,
              error: { code: -32602, message: 'Attachment transfer failed: ' + (error instanceof Error ? error.message : String(error)) } }));
          }
        }
      }).catch(close);
    });
  });
  server.listen(options.port, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Shared backend did not bind a TCP port.');
  return { port: address.port, async close() {
    for (const client of clients.clients) client.terminate();
    for (const upstream of upstreams) upstream.terminate();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    clients.close();
  } };
}
