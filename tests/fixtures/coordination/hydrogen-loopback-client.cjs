// Disposable macOS worker. The TLS name is fixed and TCP only dials IPv4 loopback.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const https = require('node:https');
const net = require('node:net');

const host = 'generativelanguage.googleapis.com';
const path = '/v1beta/models/gemini-4-hydrogen:generateContent';
const maxBytes = 16 * 1024;
const port = Number(process.argv[2]);

function checkBindDenied() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', error => {
      if (['EPERM', 'EACCES'].includes(error.code)) resolve();
      else reject(error);
    });
    server.listen(0, '127.0.0.1', () => {
      server.close(() => reject(new Error('Unexpected listener permission.')));
    });
  });
}

async function run() {
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
  await checkBindDenied();
  const body = fs.readFileSync('fixture.json');
  assert.ok(body.length > 0 && body.length <= maxBytes);
  const agent = new https.Agent({ keepAlive: false });
  try {
    return await new Promise((resolve, reject) => {
      const outgoing = https.request({
        host: '127.0.0.1', port, servername: host, path, method: 'POST', agent,
        rejectUnauthorized: true, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3',
        ca: fs.readFileSync('authority.pem'), maxHeaderSize: 8192,
        headers: { host, 'content-type': 'application/json', 'content-length': body.length },
      }, incoming => {
        incoming.on('error', reject);
        if (!incoming.socket.authorized || incoming.socket.getProtocol() !== 'TLSv1.3') {
          incoming.destroy();
          reject(new Error('Unexpected TLS state.'));
          return;
        }
        if (incoming.statusCode !== 200) {
          incoming.destroy();
          resolve({ status: incoming.statusCode, body: '' });
          return;
        }
        let length = 0;
        const chunks = [];
        incoming.on('data', chunk => {
          length += chunk.length;
          if (length > maxBytes) {
            incoming.destroy();
            resolve({ transport: 'OVERSIZED_REJECTED' });
          } else {
            chunks.push(chunk);
          }
        });
        incoming.once('end', () => resolve({ status: 200, body: Buffer.concat(chunks, length).toString('base64') }));
      });
      outgoing.once('error', error => {
        if (error.code === 'ERR_TLS_CERT_ALTNAME_INVALID') resolve({ transport: 'HOSTNAME_REJECTED' });
        else if (error.code === 'DEPTH_ZERO_SELF_SIGNED_CERT') resolve({ transport: 'UNTRUSTED_CERT_REJECTED' });
        else reject(error);
      });
      outgoing.end(body);
    });
  } finally {
    agent.destroy();
  }
}

run().then(reply => process.stdout.write(JSON.stringify(reply) + '\n')).catch(() => {
  process.stderr.write('HOLD. Loopback worker did not qualify.\n');
  process.exitCode = 2;
});
