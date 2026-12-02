import { getPublicConfig } from './db.js';

const clients = new Set();

export async function addSseClient(req, res) {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const client = { res };
  clients.add(client);

  // Send initial state snapshot immediately
  try {
    const initial = JSON.stringify(await getPublicConfig());
    res.write(`event: state\ndata: ${initial}\n\n`);
  } catch {
    // Ignore initial snapshot error if DB is not yet configured
  }

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
      clients.delete(client);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    clients.delete(client);
  });
}

export async function broadcastState() {
  if (!clients.size) return;
  try {
    const payload = `event: state\ndata: ${JSON.stringify(await getPublicConfig())}\n\n`;
    for (const client of clients) {
      try {
        client.res.write(payload);
      } catch {
        clients.delete(client);
      }
    }
  } catch {
    // Ignore broadcast error
  }
}
