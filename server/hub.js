import { randomInt, randomUUID } from 'node:crypto';
import { RULES, advance, createGame, move, nextTime } from './rules.js';
import { snapshot } from './ladder.js';

export function matchRange(ms) {
  return ms >= 60000 ? Infinity : 100 + Math.floor(ms / 5000) * 60;
}

const fields = new Map(
  Object.entries({
    hello: ['token', 'name', 'proof'],
    rename: ['name'],
    queue: [],
    cancel: [],
    leave: ['id'],
    rematch: ['id'],
    ack: ['id'],
    ping: [],
    move: ['id', 'seq', 'i', 'r', 'c'],
  }),
);

function validCommand(cmd) {
  if (cmd == null || !fields.has(cmd.type)) return false;
  if (Object.keys(cmd).some((k) => k !== 'type' && !fields.get(cmd.type).includes(k))) return false;
  if (['rematch', 'ack', 'move'].includes(cmd.type) && typeof cmd.id !== 'string') return false;
  return true;
}

// The hub is a single authority. The transport owns framing, connection limits,
// and heartbeats. Each connection must expose send(message) and close(code).
export class Arena {
  constructor(db, rules = RULES, now = Date.now()) {
    this.db = db;
    this.rules = rules;
    this.online = new Map();
    this.queue = new Map();
    this.games = new Set();
    this.playing = new Map();
    this.offers = new Map();
    this.nextSearch = 0;
    for (const game of db.recover()) {
      for (const player of game.players) {
        player.connected = false;
        player.reconnectUntil ??= now + rules.grace;
      }
      this.register(game);
      this.flush(game, now);
    }
  }

  send(key, message) {
    const peer = this.online.get(key);
    if (!peer) return;
    if (message.profile) message.proof = this.db.sign(key, message.profile);
    peer.send(message);
  }

  state(game, now, event) {
    for (const [i, p] of game.players.entries()) {
      this.send(p.key, snapshot(game, i, now, event));
    }
  }

  reject(peer, code, now, resync = false) {
    peer.send({ type: 'error', code });
    const seat = this.playing.get(peer.key);
    if (seat && resync) peer.send(snapshot(seat.game, seat.i, now));
  }

  hello(peer, cmd, now) {
    const { key, token, profile, error } = this.db.identify(cmd.token, cmd.name, cmd.proof);
    if (error) return this.reject(peer, error, now);
    const old = this.online.get(key);
    peer.key = key;
    this.online.set(key, peer);
    if (old) {
      this.queue.delete(key);
      old.send({ type: 'error', code: 'replaced' });
      old.close(4001);
    }
    this.send(key, { type: 'hello', token, profile });
    const seat = this.playing.get(key);
    if (seat) {
      const { game, i } = seat;
      if (!this.flush(game, now)) return;
      const p = game.players[i];
      p.connected = true;
      p.reconnectUntil = null;
      this.db.save(game);
      this.state(game, now, { type: 'resume', who: i });
    } else {
      const pending = this.db.pending(key);
      if (pending) this.send(key, pending);
    }
  }

  disconnect(peer, now = Date.now()) {
    const key = peer.key;
    if (!key || this.online.get(key) !== peer) return;
    this.online.delete(key);
    this.queue.delete(key);
    const seat = this.playing.get(key);
    if (!seat || !this.flush(seat.game, now)) return;
    const { game, i } = seat;
    const p = game.players[i];
    p.connected = false;
    p.reconnectUntil = now + this.rules.grace;
    this.db.save(game);
    this.state(game, now, { type: 'offline', who: i });
  }

  receive(peer, cmd, now = Date.now()) {
    if (!validCommand(cmd)) return this.reject(peer, 'invalid', now, cmd?.type === 'move');
    if (!peer.key && cmd.type === 'hello') return this.hello(peer, cmd, now);
    const key = peer.key;
    if (!key || this.online.get(key) !== peer) return this.reject(peer, 'invalid', now);
    if (cmd.type === 'ping') return peer.send({ type: 'pong', now });
    if (cmd.type === 'ack') return this.db.ack(key, cmd.id);

    const seat = this.playing.get(key);
    if (seat) {
      const { game, i } = seat;
      if (!this.flush(game, now)) return;
      if (cmd.type === 'leave') {
        if (cmd.id !== game.id) return this.reject(peer, 'stale', now, true);
        return this.finish(game, { winner: 1 - i, reason: 'forfeit' }, now);
      }
      if (cmd.type !== 'move') return this.reject(peer, 'in_match', now, true);
      const out = move(game, i, cmd, now, this.rules);
      if (out.error) return this.reject(peer, out.error, now, true);
      if (!out.finish) this.db.save(game);
      this.state(game, now, out.event);
      if (out.finish) this.finish(game, out.finish, now);
      return;
    }

    switch (cmd.type) {
      case 'move':
        return this.reject(peer, 'not_in_match', now);
      case 'queue': {
        this.dropOffer(key);
        if (!this.queue.has(key)) {
          const { name, rating } = this.db.user(key);
          this.queue.set(key, { key, name, rating, since: now });
        }
        return peer.send({ type: 'queued', since: this.queue.get(key).since, now });
      }
      case 'cancel':
      case 'leave':
        this.queue.delete(key);
        this.dropOffer(key);
        return peer.send({ type: 'cancelled' });
      case 'rematch':
        return this.accept(peer, cmd.id, now);
      case 'rename': {
        if (this.queue.has(key)) return this.reject(peer, 'invalid', now);
        const profile = this.db.rename(key, cmd.name);
        if (!profile) return this.reject(peer, 'invalid_name', now);
        return this.send(key, { type: 'profile', profile });
      }
      default:
        return this.reject(peer, 'invalid', now);
    }
  }

  register(game) {
    this.db.save(game);
    this.games.add(game);
    game.players.forEach((p, i) => this.playing.set(p.key, { game, i }));
  }

  start(users, now) {
    const game = createGame(randomUUID(), users, randomInt(0x100000000), now, this.rules);
    this.register(game);
    for (const p of game.players) {
      this.queue.delete(p.key);
      this.dropOffer(p.key, false);
    }
    this.state(game, now);
  }

  match(now) {
    // Oldest first. Narrowest rating difference wins; use a reservoir sample
    // among equal candidates so join order doesn't fix the opponent.
    for (const player of this.queue.values()) {
      const range = matchRange(now - player.since);
      let other = null,
        best = Infinity,
        count = 0;
      for (const p of this.queue.values()) {
        if (p.key === player.key) continue;
        const gap = Math.abs(player.rating - p.rating);
        if (gap > range || gap > best) continue;
        if (gap < best) {
          best = gap;
          count = 0;
        }
        if (randomInt(++count) === 0) other = p;
      }
      if (other) this.start([player, other], now);
    }
  }

  flush(game, now) {
    let at;
    while ((at = nextTime(game)) <= now) {
      const { events, finish } = advance(game, at, this.rules);
      if (!finish) this.db.save(game);
      if (events) for (const event of events) this.state(game, now, event);
      if (finish) {
        this.finish(game, finish, now);
        return false;
      }
    }
    return true;
  }

  finish(game, result, now) {
    const messages = this.db.settle(game, result, now);
    this.games.delete(game);
    const offer = {
      id: game.id,
      keys: game.players.map((p) => p.key),
      accepted: new Set(),
      until: now + this.rules.rematch,
    };
    for (const [i, p] of game.players.entries()) {
      this.playing.delete(p.key);
      this.offers.set(p.key, offer);
      if (messages) this.send(p.key, messages[i]);
    }
  }

  dropOffer(key, notify = true) {
    const offer = this.offers.get(key);
    if (!offer) return;
    for (const k of offer.keys) {
      this.offers.delete(k);
      if (notify && k !== key && offer.accepted.has(k)) {
        this.send(k, { type: 'error', code: 'opponent_left' });
      }
    }
  }

  accept(peer, id, now) {
    const offer = this.offers.get(peer.key);
    if (!offer || offer.id !== id) return this.reject(peer, 'opponent_left', now);
    if (offer.until < now) return this.reject(peer, 'expired', now);
    if (offer.keys.some((k) => !this.online.has(k))) return this.reject(peer, 'opponent_left', now);
    offer.accepted.add(peer.key);
    if (offer.accepted.size === 2) {
      const users = offer.keys.map((key) => ({ key, ...this.db.user(key) }));
      return this.start(users, now);
    }
    for (const k of offer.keys) {
      const me = offer.accepted.has(k);
      this.send(k, { type: 'rematch', id, me, op: !me, until: offer.until });
    }
  }

  tick(now = Date.now()) {
    if (now >= this.nextSearch) {
      this.nextSearch = now + 250;
      if (this.queue.size >= 2) this.match(now);
      for (const [key, offer] of this.offers) {
        if (now > offer.until) {
          for (const k of offer.accepted) this.send(k, { type: 'error', code: 'expired' });
          this.dropOffer(key, false);
        }
      }
    }
    for (const game of this.games) {
      if (nextTime(game) <= now) this.flush(game, now);
    }
  }
}
