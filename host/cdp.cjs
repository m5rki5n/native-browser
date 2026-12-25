// A small Chrome DevTools Protocol client. Iframes in other processes share the connection through sessions.
class Connection {
  constructor(url) {
    this.pending = new Map();
    this.listeners = new Map();
    this.nextId = 0;
    this.socket = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => {
      this.socket.addEventListener('open', resolve, { once: true });
      this.socket.addEventListener('error', () => reject(new Error('Could not connect to the page')), { once: true });
    });
    this.opened.catch(() => {});
    this.closed = new Promise((resolve) => this.socket.addEventListener('close', resolve, { once: true }));
    this.closed.then(() => {
      for (const { reject } of this.pending.values()) reject(new Error('Connection closed'));
      this.pending.clear();
    });
    this.socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      if (message.id !== undefined) {
        const call = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) call?.reject(new Error(message.error.message));
        else call?.resolve(message.result);
      } else this.listeners.get(message.sessionId || '')?.(message.method, message.params);
    });
  }

  send(method, params = {}, sessionId) {
    if (this.socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Connection closed'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }));
    });
  }

  close() { this.socket.close(); }
}

module.exports = { Connection };
