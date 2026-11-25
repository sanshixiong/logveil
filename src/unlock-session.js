'use strict';

const crypto = require('node:crypto');
const net = require('node:net');

const SECRET = 'personalLogReader.unlockSession';
const AUTH = `${SECRET}.authentication`;

class UnlockSession {
  constructor(secrets, storagePath) {
    this.secrets = secrets;
    const identity = crypto.createHash('sha256').update(storagePath.toLowerCase()).digest('hex').slice(0, 32);
    this.pipe = `\\\\.\\pipe\\personal-log-reader-${identity}`;
    this.server = null;
    this.client = null;
    this.peers = new Set();
    this.id = null;
    this.closed = false;
    this.connecting = null;
  }

  async start() {
    return this.connect();
  }

  async connect() {
    if (this.closed) throw new Error('Unlock session is closed');
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await this.join();
        } catch (error) {
          if (this.closed || attempt >= 4 || !['ECONNREFUSED', 'ENOENT', 'ECONNRESET', 'EPIPE'].includes(error.code)) throw error;
          await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)));
        }
      }
    })();
    try {
      return await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  async join() {
    const server = net.createServer();
    const leader = await new Promise((resolve, reject) => {
      server.once('error', error => error.code === 'EADDRINUSE' ? resolve(false) : reject(error));
      server.listen(this.pipe, () => resolve(true));
    });
    if (leader) {
      if (this.closed) {
        server.close();
        throw new Error('Unlock session is closed');
      }
      this.server = server;
      this.id = this.id || crypto.randomBytes(32).toString('hex');
      const authentication = (async () => {
        let token = await this.secrets.get(AUTH);
        if (!token) {
          token = crypto.randomBytes(32).toString('hex');
          await this.secrets.store(AUTH, token);
        }
        if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid unlock session authentication');
        return token;
      })();
      server.on('connection', socket => {
        this.peers.add(socket);
        socket.unref();
        socket.setTimeout(5000, () => socket.destroy());
        socket.on('error', error => console.error('LogVeil: unlock session connection failed', error));
        socket.on('close', () => this.peers.delete(socket));
        let challenge = '';
        const receiveChallenge = async chunk => {
          challenge += chunk.toString('utf8');
          if (challenge.length < 64) return;
          socket.removeListener('data', receiveChallenge);
          socket.pause();
          if (!/^[a-f0-9]{64}$/.test(challenge)) return socket.destroy();
          try {
            const token = await authentication;
            if (socket.destroyed) return;
            const signature = crypto.createHmac('sha256', Buffer.from(token, 'hex'))
              .update(`${challenge}:${this.id}`).digest('hex');
            socket.setTimeout(0);
            socket.write(`${this.id}:${signature}\n`);
            socket.resume();
          } catch (error) {
            console.error('LogVeil: unlock session authentication failed', error);
            socket.destroy();
          }
        };
        socket.on('data', receiveChallenge);
      });
      server.on('error', error => console.error('LogVeil: unlock session server failed', error));
      server.unref();
      try {
        await authentication;
      } catch (error) {
        server.close();
        this.server = null;
        this.id = null;
        throw error;
      }
      return this.id;
    }
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(this.pipe);
      this.client = socket;
      let data = '';
      let connected = false;
      let verifying = false;
      const challenge = crypto.randomBytes(32).toString('hex');
      socket.once('connect', () => socket.write(challenge));
      socket.setTimeout(5000, () => socket.destroy(new Error('Unlock session connection timed out')));
      socket.on('data', async chunk => {
        if (verifying) return socket.destroy(new Error('Invalid unlock session response'));
        data += chunk.toString('utf8');
        if (data.length > 130) return socket.destroy(new Error('Invalid unlock session response'));
        if (data.endsWith('\n')) {
          verifying = true;
          socket.pause();
          const match = /^([a-f0-9]{64}):([a-f0-9]{64})\n$/.exec(data);
          if (!match) return socket.destroy(new Error('Invalid unlock session response'));
          try {
            const token = await this.secrets.get(AUTH);
            if (!token || !/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid unlock session authentication');
            const signature = crypto.createHmac('sha256', Buffer.from(token, 'hex'))
              .update(`${challenge}:${match[1]}`).digest();
            if (!crypto.timingSafeEqual(signature, Buffer.from(match[2], 'hex'))) throw new Error('Invalid unlock session authentication');
            this.id = match[1];
            connected = true;
            socket.setTimeout(0);
            socket.resume();
            resolve(this.id);
          } catch (error) {
            socket.destroy(error);
          }
        }
      });
      socket.once('error', error => {
        if (!connected) reject(error);
        else console.error('LogVeil: unlock session connection failed', error);
      });
      socket.once('close', () => {
        if (this.client === socket) this.client = null;
        if (!connected) {
          reject(new Error('Unlock session connection closed'));
        } else if (!this.closed) {
          this.connect().catch(error => {
            this.id = null;
            console.error('LogVeil: unlock session reconnect failed', error);
          });
        }
      });
      socket.unref();
    });
  }

  async sessionId() {
    if (!this.id || this.connecting) return this.connect();
    return this.id;
  }

  secretKey(file) {
    return `${SECRET}.${crypto.createHash('sha256').update(file).digest('hex')}`;
  }

  async get(file) {
    const id = await this.sessionId();
    const value = await this.secrets.get(this.secretKey(file));
    if (!value) return null;
    const saved = JSON.parse(value);
    if (saved.session !== id) {
      await this.secrets.delete(this.secretKey(file));
      return null;
    }
    if (typeof saved.header !== 'string' || typeof saved.key !== 'string' ||
      !/^[a-f0-9]{80}$/.test(saved.header) || !/^[a-f0-9]{64}$/.test(saved.key) ||
      !Number.isSafeInteger(saved.size) || saved.size < 0) throw new Error('Invalid saved unlock key');
    return { header: Buffer.from(saved.header, 'hex'), key: Buffer.from(saved.key, 'hex'), size: saved.size };
  }

  async set(file, access) {
    const id = await this.sessionId();
    await this.secrets.store(this.secretKey(file), JSON.stringify({
      session: id, header: access.header.toString('hex'), key: access.key.toString('hex'), size: access.size
    }));
  }

  dispose() {
    this.closed = true;
    if (this.client) this.client.destroy();
    for (const socket of this.peers) socket.destroy();
    if (this.server) this.server.close();
    this.id = null;
  }
}

module.exports = { UnlockSession };
