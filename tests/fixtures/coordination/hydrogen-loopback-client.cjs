// Runs only in the disposable macOS fixture. TLS names the provider but the
// only dial address is numeric IPv4 loopback and the only trust is a test cert.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const https = require('node:https');
const net = require('node:net');

const host = 'generativelanguage.googleapis.com';
const path = '/v1beta/models/gemini-4-hydrogen:generateContent';
const maxBytes = 16 * 1024;
const [portText] = process.argv.slice(2);
const port = Number(portText);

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
        if (incoming.statusCode >= 300 && incoming.statusCode < 400) {
          incoming.destroy();
          resolve('REDIRECT_REJECTED');
          return;
        }
        if (incoming.statusCode !== 200 || !incoming.socket.authorized || incoming.socket.getProtocol() !== 'TLSv1.3') {
          incoming.destroy();
          reject(new Error('Unexpected response or TLS state.'));
          return;
        }
        let length = 0;
        const chunks = [];
        incoming.on('error', reject);
        incoming.on('data', chunk => {
          length += chunk.length;
          if (length > maxBytes) {
            incoming.destroy();
            resolve('OVERSIZED_REJECTED');
          } else {
            chunks.push(chunk);
          }
        });
        incoming.once('end', () => {
          const expected = '{"candidates":[{"finishReason":"STOP","content":{"role":"model","parts":[{"text":"{\\"finding\\":\\"missing_validation\\"}"}]}}],"modelVersion":"gemini-4-hydrogen"}';
          if (Buffer.concat(chunks).toString('utf8') === expected) resolve('TLS_1_3_REVIEW_RECEIVED');
          else reject(new Error('Unexpected synthetic result.'));
        });
      });
      outgoing.once('error', error => {
        if (error.code === 'ERR_TLS_CERT_ALTNAME_INVALID') resolve('HOSTNAME_REJECTED');
        else if (error.code === 'DEPTH_ZERO_SELF_SIGNED_CERT') resolve('UNTRUSTED_CERT_REJECTED');
        else reject(error);
      });
      outgoing.end(body);
    });
  } finally {
    agent.destroy();
  }
}

run().then(result => process.stdout.write(result + '\n')).catch(() => {
  process.stderr.write('HOLD. Loopback worker did not qualify.\n');
  process.exitCode = 2;
});
