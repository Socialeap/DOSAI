import { Buffer } from 'node:buffer';
import { once } from 'node:events';
import { Agent, createServer, request as requestHttp } from 'node:http';
import { duplexPair } from 'node:stream';
import { connect, createSecureContext, TLSSocket } from 'node:tls';
import { hydrogenApiReviewRequest } from '../../../tools/local-coordination-pilot/hydrogen-api-review.mjs';
import { maxTurnBytes } from '../../../tools/local-coordination-pilot/managed-turn.mjs';

const host = 'generativelanguage.googleapis.com';
const expected = Object.freeze({
  ...hydrogenApiReviewRequest, origin: 'https://' + host, maxAttempts: 1, followRedirects: false,
});

async function readBounded(stream) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > maxTurnBytes) throw new Error('Offline TLS body limit exceeded.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

// The TLS and HTTP parsers operate on paired memory streams. There is no
// listener, DNS lookup, default HTTP agent, API key, or provider I/O.
export function createHydrogenMemoryTlsFixture({ key, cert, ca, respond }) {
  if (![key, cert, ca].every(bytes => Buffer.isBuffer(bytes) && bytes.length > 0) || typeof respond !== 'function') {
    throw new Error('Offline TLS requires explicit test key, certificate, trust, and responder.');
  }
  const context = createSecureContext({ key, cert, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' });
  return async (request, { signal }) => {
    if (!request || Object.keys(request).length !== Object.keys(expected).length ||
        !Object.entries(expected).every(([name, value]) => Object.hasOwn(request, name) && request[name] === value)) {
      throw new Error('Offline TLS request differs from the pinned route or body.');
    }
    signal.throwIfAborted();
    const [left, right] = duplexPair();
    const serverPeer = new TLSSocket(right, { isServer: true, secureContext: context });
    const client = connect({ socket: left, ca, servername: host, rejectUnauthorized: true,
      minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' });
    const agent = new Agent({ keepAlive: false, maxSockets: 1 });
    let connected = false;
    agent.createConnection = () => {
      if (connected) throw new Error('Offline TLS fixture admits one HTTP connection.');
      connected = true;
      return client;
    };
    serverPeer.on('error', error => client.destroy(error));
    const server = createServer({ maxHeaderSize: 8192 }, async (incoming, outgoing) => {
      try {
        const body = await readBounded(incoming);
        if (incoming.method !== expected.method || incoming.url !== expected.path ||
            incoming.headers.host !== host || incoming.headers.authorization !== undefined ||
            incoming.headers['x-goog-api-key'] !== undefined || body.toString('utf8') !== expected.body) {
          throw new Error('Unexpected offline HTTP request.');
        }
        const reply = await respond({ serverName: serverPeer.servername, protocol: serverPeer.getProtocol() }, signal);
        signal.throwIfAborted();
        outgoing.writeHead(reply.status, {
          'content-type': 'application/json', 'content-length': reply.body.length,
          connection: 'close', ...(reply.location ? { location: reply.location } : {}),
        });
        outgoing.end(reply.body);
      } catch {
        outgoing.destroy();
      }
    });

    try {
      await once(client, 'secureConnect', { signal });
      if (!client.authorized || client.getProtocol() !== 'TLSv1.3') {
        throw new Error('Offline TLS peer was not verified.');
      }
      signal.throwIfAborted();
      server.emit('connection', serverPeer);
      return await new Promise((resolve, reject) => {
        const outgoing = requestHttp({
          agent, path: expected.path, method: expected.method, signal, maxHeaderSize: 8192,
          headers: { host, 'content-type': 'application/json', 'content-length': Buffer.byteLength(expected.body),
            connection: 'close' },
        }, incoming => {
          readBounded(incoming).then(body => resolve({ status: incoming.statusCode, body }), reject);
        });
        outgoing.once('error', reject);
        outgoing.end(expected.body);
      });
    } finally {
      agent.destroy();
      client.destroy();
      serverPeer.destroy();
      left.destroy();
      right.destroy();
    }
  };
}
