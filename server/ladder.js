import { DatabaseSync } from 'node:sqlite';
import { createHash, createHmac, timingSafeEqual, randomBytes, randomInt } from 'node:crypto';
import { dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import { adaptRating, computerLevel } from './computer.js';

// Only a digest is stored. A public name is neither unique nor an identity.
const digest = (token) => createHash('sha256').update(token).digest('hex');

export function validName(value) {
  if (typeof value !== 'string') return null;
  const name = value.normalize('NFC').trim().replace(/ +/g, ' ');
  return /^[\p{L}\p{N}_ -]{1,12}$/u.test(name) && /[\p{L}\p{N}]/u.test(name) ? name : null;
}

export function rank(rating) {
  if (rating >= 1800) return '大師';
  if (rating >= 1600) return '鑽石';
  if (rating >= 1400) return '白金';
  if (rating >= 1200) return '黃金';
  if (rating >= 1000) return '白銀';
  return '青銅';
}

export function elo(a, b, winner) {
  if (winner === null) return [0, 0];
  const expected = 1 / (1 + 10 ** ((b - a) / 400));
  const diff = Math.round(32 * ((winner === 0 ? 1 : 0) - expected));
  const value = Math.max(-a, Math.min(b, diff));
  return [value, -value];
}

// No object from the database or simulation is forwarded verbatim.
// This also hides the opponent's hand and all future-deal state.
function visible(p, self) {
  const {
    name,
    rating,
    b,
    score,
    combo,
    maxCombo,
    lines,
    attack,
    cancelled,
    pending,
    connected,
    reconnectUntil,
    moves,
  } = p;
  return {
    name,
    rating,
    rank: p.ai ? computerLevel(rating) : rank(rating),
    ai: Boolean(p.ai),
    b,
    parts: self ? p.parts : [],
    score,
    combo,
    maxCombo,
    lines,
    attack,
    cancelled,
    pending,
    connected,
    reconnectUntil,
    moves,
    rises: p.rises ?? 0,
  };
}

export function snapshot(game, i, now, event) {
  const { id, start, end, overtime, players } = game;
  const message = {
    type: 'state',
    kind: game.kind || 'ranked',
    id,
    start,
    end,
    now,
    overtime,
    me: visible(players[i], true),
    op: visible(players[1 - i], false),
  };
  if (event) {
    message.event = { ...event };
    if (event.who !== undefined) message.event.who = i === event.who ? 'me' : 'op';
  }
  return message;
}

export class Ladder {
  constructor(path, signingKey) {
    this.signingKey = signingKey;
    if (signingKey && Buffer.byteLength(signingKey) < 32) {
      throw new Error('ARENA_SIGNING_KEY must be at least 32 bytes long');
    }
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const db = (this.db = new DatabaseSync(path));
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 2000;
      CREATE TABLE IF NOT EXISTS players (
        key TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        rating INTEGER NOT NULL DEFAULT 1000,
        wins INTEGER NOT NULL DEFAULT 0,
        losses INTEGER NOT NULL DEFAULT 0,
        draws INTEGER NOT NULL DEFAULT 0,
        unacked TEXT
      );
      CREATE TABLE IF NOT EXISTS history (
        key TEXT NOT NULL REFERENCES players(key),
        id TEXT NOT NULL,
        at INTEGER NOT NULL,
        record TEXT NOT NULL,
        PRIMARY KEY(key, id)
      );
      CREATE INDEX IF NOT EXISTS history_recent ON history(key, at DESC);
      CREATE TABLE IF NOT EXISTS casual (
        key TEXT NOT NULL REFERENCES players(key),
        kind TEXT NOT NULL CHECK(kind IN ('friend','practice')),
        data TEXT NOT NULL,
        PRIMARY KEY(key,kind)
      );
      CREATE TABLE IF NOT EXISTS active (id TEXT PRIMARY KEY, game TEXT NOT NULL);
    `);
    this.insert = db.prepare('INSERT INTO players(key,name) VALUES(?,?)');
    this.get = db.prepare('SELECT name,rating,wins,losses,draws FROM players WHERE key=?');
    this.renameStmt = db.prepare('UPDATE players SET name=? WHERE key=?');
    this.getCasual = db.prepare('SELECT data FROM casual WHERE key=? AND kind=?');
    this.saveCasual = db.prepare(
      'INSERT INTO casual(key,kind,data) VALUES(?,?,?) ON CONFLICT(key,kind) DO UPDATE SET data=excluded.data',
    );
    this.profileHistory = db.prepare(
      'SELECT record FROM history WHERE key=? ORDER BY at DESC, rowid DESC LIMIT 30',
    );
    this.getUnacked = db.prepare('SELECT unacked FROM players WHERE key=?');
    this.setUnacked = db.prepare('UPDATE players SET unacked=? WHERE key=?');
    this.ackStmt = db.prepare(
      "UPDATE players SET unacked=NULL WHERE key=? AND json_extract(unacked,'$.id')=?",
    );
    this.saveGame = db.prepare(
      'INSERT INTO active(id,game) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET game=excluded.game',
    );
    this.removeGame = db.prepare('DELETE FROM active WHERE id=?');
    this.trimHistory = db.prepare(`
      DELETE FROM history WHERE rowid IN (
        SELECT rowid FROM history WHERE key=? ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET 30
      )
    `);
    this.addRecord = db.prepare('INSERT INTO history(key,id,at,record) VALUES(?,?,?,?)');
    this.updateRating = db.prepare(
      'UPDATE players SET rating=rating+?,wins=wins+?,losses=losses+?,draws=draws+? WHERE key=?',
    );
  }

  user(key) {
    return this.get.get(key);
  }

  casual(key, kind, rating) {
    const saved = this.getCasual.get(key, kind);
    if (saved) return JSON.parse(saved.data);
    const stats = { wins: 0, losses: 0, draws: 0, history: [] };
    if (kind === 'practice') {
      stats.rating = Math.min(1800, Math.max(500, rating));
      stats.calibrated = 0;
    }
    return stats;
  }

  profile(key) {
    const user = this.user(key);
    if (!user) return null;
    const history = this.profileHistory.all(key).map((row) => JSON.parse(row.record));
    const practice = this.casual(key, 'practice', user.rating);
    return { ...user, rank: rank(user.rating), history, practice, friend: this.casual(key, 'friend') };
  }

  // Optional portable receipt for disposable filesystems. A valid receipt can
  // recreate ONLY the same missing identity, never replace an existing record.
  // A durable database remains necessary to prevent rollback after disk loss.
  sign(key, profile) {
    if (!this.signingKey) return undefined;
    const data = Buffer.from(JSON.stringify({ v: 1, profile })).toString('base64url');
    const sig = createHmac('sha256', this.signingKey)
      .update(key + '.' + data)
      .digest('base64url');
    return data + '.' + sig;
  }

  restore(key, proof) {
    if (!this.signingKey || typeof proof !== 'string' || proof.length > 30000 || this.user(key)) return null;
    const parts = proof.split('.');
    if (parts.length !== 2 || !/^[a-zA-Z0-9_-]{43}$/.test(parts[1])) return null;
    const [data, sig] = parts;
    const actual = createHmac('sha256', this.signingKey)
      .update(key + '.' + data)
      .digest('base64url');
    if (!timingSafeEqual(Buffer.from(actual), Buffer.from(sig))) return null;
    const { v, profile } = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (v !== 1) return null;
    const { name, rating, wins, losses, draws, history } = profile;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.insert.run(key, name);
      this.updateRating.run(rating - 1000, wins, losses, draws, key);
      // Original V40 receipts contain only the ranked profile.
      for (const kind of ['practice', 'friend']) {
        if (profile[kind]?.history.length) this.saveCasual.run(key, kind, JSON.stringify(profile[kind]));
      }
      for (const record of history.reverse()) {
        this.addRecord.run(key, record.id, record.at, JSON.stringify(record));
      }
      this.db.exec('COMMIT');
      return this.profile(key);
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  identify(token, requestedName, proof) {
    if (token == null || token === '') {
      const name =
        requestedName == null || requestedName === ''
          ? '旅人' + randomInt(1000, 10000)
          : validName(requestedName);
      if (!name) return { error: 'invalid_name' };
      token = randomBytes(32).toString('base64url');
      this.insert.run(digest(token), name);
    }
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return { error: 'invalid_token' };
    const key = digest(token);
    const profile = this.profile(key) || this.restore(key, proof);
    return profile ? { key, token, profile } : { error: 'invalid_token' };
  }

  rename(key, requestedName) {
    const name = validName(requestedName);
    if (!name) return null;
    this.renameStmt.run(name, key);
    return this.profile(key);
  }

  save(game) {
    this.saveGame.run(game.id, JSON.stringify(game));
  }

  *recover() {
    const saved = this.db.prepare('SELECT game FROM active').all();
    for (const row of saved) yield JSON.parse(row.game);
  }

  ack(key, id) {
    this.ackStmt.run(key, id);
  }

  pending(key) {
    const row = this.getUnacked.get(key);
    return row?.unacked ? { ...JSON.parse(row.unacked), profile: this.profile(key) } : null;
  }

  settle(game, { winner, reason }, now) {
    // Consume the active match, save BOTH records, and replace the reconnect
    // receipts in a single transaction. A repeated settlement is a no-op.
    const { players, id, kind = 'ranked' } = game;
    // Repeated instant surrender must not produce ladder points. A surrender
    // before playing the opening tray still counts as a loss in the record.
    const early = reason === 'forfeit' && players[1 - winner].moves < 3;
    const deltas = early || kind !== 'ranked' ? [0, 0] : elo(players[0].rating, players[1].rating, winner);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (this.removeGame.run(id).changes !== 1) {
        this.db.exec('ROLLBACK');
        return null;
      }
      const receipts = players.map((p, i) => {
        if (p.ai) return null;
        const op = players[1 - i];
        const result = winner === null ? 'draw' : winner === i ? 'win' : 'loss';
        const delta = deltas[i];
        const record = {
          id,
          at: now,
          opponent: op.ai ? '電腦 · ' + computerLevel(op.rating) : op.name,
          result,
          score: p.score,
          opScore: op.score,
          attack: p.attack,
          cancelled: p.cancelled,
          maxCombo: p.maxCombo,
          delta,
          reason,
        };
        const receipt = {
          type: 'result',
          kind,
          id,
          now,
          me: visible(p, true),
          op: visible(op, false),
          result,
          reason,
          delta,
        };
        if (kind !== 'ranked') {
          const stats = this.casual(p.key, kind, p.rating);
          stats.history = [record, ...stats.history.slice(0, 9)];
          stats[result === 'win' ? 'wins' : result === 'loss' ? 'losses' : 'draws']++;
          if (op.ai && p.moves >= 3 && result !== 'draw' && reason !== 'disconnect' && reason !== 'forfeit') {
            stats.rating = adaptRating(
              op.rating,
              {
                result,
                moves: p.moves,
                score: p.score,
                lines: p.lines,
                duration: Math.max(0, now - game.start),
              },
              stats.calibrated,
            );
            stats.calibrated++;
          }
          this.saveCasual.run(p.key, kind, JSON.stringify(stats));
        } else {
          this.addRecord.run(p.key, id, now, JSON.stringify(record));
          this.trimHistory.run(p.key);
          this.updateRating.run(
            delta,
            Number(result === 'win'),
            Number(result === 'loss'),
            Number(result === 'draw'),
            p.key,
          );
        }
        this.setUnacked.run(JSON.stringify(receipt), p.key);
        return { ...receipt, profile: this.profile(p.key) };
      });
      this.db.exec('COMMIT');
      return receipts;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close() {
    this.db.close();
  }
}
