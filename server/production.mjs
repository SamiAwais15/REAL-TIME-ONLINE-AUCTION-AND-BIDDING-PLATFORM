// One Railway replica owns the database volume, Socket.IO rooms and auction worker.
// A managed Mongo replica set can replace the embedded one via MONGODB_URI.
import { spawn } from 'node:child_process';
import { mkdirSync, chownSync, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import mongoose from 'mongoose';

let db;
let web;
let stopping = false;

async function stop(code) {
  if (stopping) return;
  stopping = true;
  const deadline = setTimeout(() => process.exit(1), 25000);
  for (const child of [web, db]) {
    if (!child || child.exitCode !== null || child.signalCode !== null || !child.pid) continue;
    await new Promise(resolve => { child.once('exit', resolve); child.kill('SIGTERM'); });
  }
  clearTimeout(deadline);
  process.exit(code);
}

function run(program, args, env) {
  const child = spawn(program, args, { stdio: 'inherit', env });
  child.once('error', err => { console.error(program, err.code); stop(1); });
  child.once('exit', code => {
    if (!stopping) { console.error(program, 'exited', code); stop(1); }
  });
  return child;
}

async function start() {
  const embedded = !process.env.MONGODB_URI;
  const path = '/persist/mongodb';
  if (embedded) {
    if (!readFileSync('/proc/self/mountinfo', 'utf8').includes(' /persist ')) {
      throw new Error('Attach persistent storage at /persist before starting.');
    }
    mkdirSync(path, { recursive: true, mode: 0o700 });
  }
  if (process.getuid() === 0) {
    const row = readFileSync('/etc/passwd', 'utf8').split('\n').find(line => line.startsWith('mongodb:'));
    const [, , uid, gid] = row.split(':');
    if (embedded) chownSync(path, Number(uid), Number(gid));
    process.setgroups([]);
    process.setgid(Number(gid));
    process.setuid(Number(uid));
  }
  if (embedded) {
    db = run('mongod', ['--bind_ip','127.0.0.1','--port','27017','--dbpath',path,
      '--replSet','lotline','--oplogSize','50','--wiredTigerCacheSizeGB','0.25',
      '--setParameter','indexBuildMinAvailableDiskSpaceMB=64',
      '--setParameter','diagnosticDataCollectionEnabled=false','--quiet'], { PATH: process.env.PATH });
    const base = 'mongodb://127.0.0.1:27017/lotline';
    const client = new mongoose.mongo.MongoClient(base + '?directConnection=true', { serverSelectionTimeoutMS: 45000 });
    try {
      await client.connect();
      const admin = client.db('admin');
      try {
        await admin.command({ replSetGetStatus: 1 });
      } catch (err) {
        if (err.code !== 94) throw err;
        await admin.command({ replSetInitiate: { _id: 'lotline', members: [{ _id: 0, host: 'localhost:27017' }] } });
      }
      for (let n = 0; n < 120; n++) {
        if ((await admin.command({ hello: 1 })).isWritablePrimary) break;
        if (n === 119) throw new Error('Database primary unavailable');
        await delay(500);
      }
    } finally {
      await client.close();
    }
    process.env.MONGODB_URI = base + '?replicaSet=lotline&directConnection=true';
    process.env.LOTLINE_VOLUME = path;
  }
  web = run(process.execPath, ['src/index.js'], process.env);
}

process.on('SIGTERM', () => stop(0));
process.on('SIGINT', () => stop(0));
start().catch(err => { console.error('Startup failed:', err.name, err.code ?? err.message); stop(1); });
