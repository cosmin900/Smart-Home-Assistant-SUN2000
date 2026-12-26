import type { WebSocket } from 'ws';

/** Tiny broadcast hub for live samples / rule events to WebUI clients. */
export class WsHub {
  private readonly clients = new Set<WebSocket>();

  add(socket: WebSocket): void {
    this.clients.add(socket);
    socket.on('close', () => this.clients.delete(socket));
    socket.on('error', () => this.clients.delete(socket));
  }

  broadcast(message: Record<string, unknown>): void {
    const data = JSON.stringify(message);
    for (const socket of this.clients) {
      if (socket.readyState === socket.OPEN) {
        try {
          socket.send(data);
        } catch {
          this.clients.delete(socket);
        }
      }
    }
  }

  get size(): number {
    return this.clients.size;
  }
}
