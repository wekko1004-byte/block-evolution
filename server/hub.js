import { randomInt, randomUUID } from 'node:crypto';
import { RULES, advance, createGame, move, nextTime } from './rules.js';
import { snapshot } from './ladder.js';
import { chooseComputer, computerDelay } from './computer.js';

export const COMPUTER_WAIT = 8000;
export const ROOM_LIFETIME = 180000;

export function matchRange(ms) {
  return ms >= 60000 ? Infinity : 100 + Math.floor(ms / 5000) * 60;
}

const fields = new Map(
  Object.entries({
    hello: ['token', 'name', 'proof'],
    rename: ['name'],
    queue: ['allowAI'],
    practice: [],
    host: [],
    join: ['code'],
    cancel: [],
    leave: ['id'],
    rematch: ['id'],
    ack: ['id'],
    ping: [],
    move: ['id', 'seq', 'i', 'r', 'c', 'rises'],
  }),
);

function validCommand(cmd) {
  if (cmd == null || !fields.has(cmd.type)) return false;
  if (cmd.type === 'queue' && 'allowAI' in cmd && typeof cmd.allowAI !== 'boolean') return false;
  if (cmd.type === 'join' && (typeof cmd.code !== 'string' || !/^[1-9]\d{5}$/.test(cmd.code))) return false;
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
    // Friend invites are ephemeral. They never enter the ranked queue.
    this.rooms = new Map();
    this.hosts = new Map();
    this.nextSearch = 0;
    for (const game of db.recover()) {
      for (const player of game.players) {
        if (player.ai) continue;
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
      if (p.ai) continue;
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
    this.send(key, { type: 'hello', token, profile, computerWait: COMPUTER_WAIT, rooms: true });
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
      else if (this.hosts.has(key)) this.hostRoom(peer, now, true);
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
        this.dropRoom(key);
        this.dropOffer(key);
        if (!this.queue.has(key)) {
          const { name, rating } = this.db.user(key);
          // Old clients don't display an AI badge. They stay in the human pool.
          const aiAt = cmd.allowAI === true ? now + COMPUTER_WAIT : null;
          this.queue.set(key, { key, name, rating, since: now, aiAt });
        }
        const { since, aiAt } = this.queue.get(key);
        return peer.send({ type: 'queued', since, aiAt, now });
      }
      case 'practice':
        return this.practice(key, now);
      case 'host':
        return this.hostRoom(peer, now);
      case 'join':
        return this.joinRoom(peer, cmd.code, now);
      case 'cancel':
      case 'leave':
        this.queue.delete(key);
        this.dropRoom(key);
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
    game.players.forEach((p, i) => {
      if (!p.ai) this.playing.set(p.key, { game, i });
    });
  }

  dropRoom(key) {
    const code = this.hosts.get(key);
    if (!code) return;
    this.rooms.delete(code);
    this.hosts.delete(key);
  }

  hostRoom(peer, now, resume = false) {
    const { key } = peer;
    let room = this.rooms.get(this.hosts.get(key));
    if (room && now >= room.until) {
      this.dropRoom(key);
      room = null;
    }
    if (!room) {
      if (resume) return;
      if (this.rooms.size >= 512) return this.reject(peer, 'server_busy', now);
      this.queue.delete(key);
      this.dropOffer(key);
      let code;
      do {
        code = String(randomInt(100000, 1000000));
      } while (this.rooms.has(code));
      room = { key, code, until: now + ROOM_LIFETIME };
      this.rooms.set(code, room);
      this.hosts.set(key, code);
    }
    peer.send({ type: 'room', code: room.code, until: room.until, now });
  }

  joinRoom(peer, code, now) {
    if (peer.nextJoin > now) return this.reject(peer, 'rate', now);
    peer.nextJoin = now + 1000;
    const room = this.rooms.get(code);
    if (!room || room.key === peer.key || now >= room.until) return this.reject(peer, 'invalid_room', now);
    if (!this.online.has(room.key)) return this.reject(peer, 'host_offline', now);
    const users = [room.key, peer.key].map((key) => ({ key, ...this.db.user(key) }));
    this.start(users, now, 'friend');
  }

  practice(key, now) {
    const { name, rating } = this.db.user(key);
    const practice = this.db.casual(key, 'practice', rating);
    this.start(
      [
        { key, name, rating },
        { ai: true, name: '電腦', rating: practice.rating },
      ],
      now,
      'practice',
    );
  }

  start(users, now, kind = 'ranked') {
    const game = createGame(randomUUID(), users, randomInt(0x100000000), now, this.rules);
    game.kind = kind;
    if (users[1].ai) {
      game.players[1].ai = true;
      game.computerAt = game.start + computerDelay(users[1].rating);
    }
    this.register(game);
    for (const p of game.players) {
      if (p.ai) continue;
      this.queue.delete(p.key);
      this.dropRoom(p.key);
      this.dropOffer(p.key, true);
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
    // The same arbiter validates both seats. Resolve timers before playing
    // and never replay a burst of missed computer turns after a server stall.
    if (game.kind === 'practice' && game.computerAt <= now) {
      const { b, parts, pending, moves, rating } = game.players[1];
      const view = { b, parts, pending: pending.map(({ rows, at }) => ({ rows, at })) };
      const choice = chooseComputer(view, rating);
      if (!choice) {
        this.finish(game, { winner: 0, reason: 'blocked' }, now);
        return false;
      }
      const cmd = { id: game.id, seq: moves + 1, ...choice };
      const out = move(game, 1, cmd, now, this.rules);
      game.computerAt = now + computerDelay(rating);
      if (!out.finish) this.db.save(game);
      if (out.event) this.state(game, now, out.event);
      if (out.finish) {
        this.finish(game, out.finish, now);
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
      kind: game.kind || 'ranked',
      keys: game.players.filter((p) => !p.ai).map((p) => p.key),
      accepted: new Set(),
      until: now + this.rules.rematch,
    };
    for (const [i, p] of game.players.entries()) {
      if (p.ai) continue;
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
    if (offer.kind === 'practice') return this.practice(peer.key, now);
    if (offer.keys.some((k) => !this.online.has(k))) return this.reject(peer, 'opponent_left', now);
    offer.accepted.add(peer.key);
    if (offer.accepted.size === 2) {
      const users = offer.keys.map((key) => ({ key, ...this.db.user(key) }));
      this.dropOffer(peer.key, false);
      return this.start(users, now, offer.kind);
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
      // An eligible human arriving on the timeout tick has first priority.
      for (const { key, aiAt } of this.queue.values()) {
        if (aiAt !== null && now >= aiAt) this.practice(key, now);
      }
      for (const { key, until } of this.rooms.values()) {
        if (now >= until) {
          this.dropRoom(key);
          this.send(key, { type: 'error', code: 'room_expired' });
        }
      }
      for (const [key, offer] of this.offers) {
        if (now > offer.until) {
          for (const k of offer.accepted) this.send(k, { type: 'error', code: 'expired' });
          this.dropOffer(key, false);
        }
      }
    }
    for (const game of this.games) {
      if (nextTime(game) <= now || game.computerAt <= now) this.flush(game, now);
    }
  }
}
