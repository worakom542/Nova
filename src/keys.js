'use strict';

const crypto = require('crypto');

const HOUR = 3600e3;
const DAY = 24 * HOUR;
// no 0/O/1/I so keys are easy to read and type
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomGroup(length) {
  let out = '';
  for (let i = 0; i < length; i += 1) out += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return out;
}

function generateKeyString(prefix) {
  return `${prefix}-${randomGroup(4)}-${randomGroup(4)}-${randomGroup(4)}-${randomGroup(4)}`;
}

function normalizeKey(key) {
  return String(key || '').trim().toUpperCase();
}

// the device id is only ever stored as a hash
function hashHwid(hwid) {
  return crypto.createHash('sha256').update(`nova-hwid:${hwid}`).digest('hex');
}

function fail(reason, message, extra) {
  return Object.assign({ ok: false, reason, message }, extra || {});
}

class KeyService {
  constructor(store, cfg) {
    this.store = store;
    this.cfg = cfg;
  }

  // ---- helpers -----------------------------------------------------------------------------
  user(id) {
    const users = this.store.data.users;
    if (!users[id]) users[id] = { blacklisted: false, reason: '', lastFreeAt: 0, hwidResets: [], keys: 0 };
    return users[id];
  }

  isActive(rec, now = Date.now()) {
    return !rec.revoked && (rec.expiresAt === null || now < rec.expiresAt);
  }

  getKey(raw) {
    return this.store.data.keys[normalizeKey(raw)] || null;
  }

  keysOf(userId) {
    return Object.values(this.store.data.keys)
      .filter((k) => k.ownerId === userId)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  activeKeyOf(userId) {
    return this.keysOf(userId).find((k) => this.isActive(k)) || null;
  }

  // ---- creating keys -----------------------------------------------------------------------
  /**
   * hours = null makes a lifetime key.
   * startOnFirstUse = the timer only starts the first time the key is used (good for keys you sell).
   */
  createKey({ type = 'free', ownerId = null, createdBy = null, hours = null, startOnFirstUse = false, note = '' } = {}) {
    let key;
    do {
      key = generateKeyString(this.cfg.keyPrefix);
    } while (this.store.data.keys[key]);
    const now = Date.now();
    const lifetime = hours === null || hours === undefined;
    const rec = {
      key,
      type,
      ownerId,
      createdBy,
      createdAt: now,
      durationMs: lifetime ? null : hours * HOUR,
      expiresAt: lifetime || startOnFirstUse ? null : now + hours * HOUR,
      activatedAt: lifetime || startOnFirstUse ? null : now,
      hwid: null,
      revoked: false,
      revokedReason: '',
      uses: 0,
      lastUsedAt: 0,
      note: String(note || '').slice(0, 200),
    };
    this.store.data.keys[key] = rec;
    this.store.save();
    return rec;
  }

  /** the free key a member gets from /getkey */
  issueFreeKey(userId) {
    const u = this.user(userId);
    if (u.blacklisted) {
      return fail('blacklisted', `You are blacklisted${u.reason ? `: ${u.reason}` : '.'}`);
    }
    const existing = this.activeKeyOf(userId);
    if (existing) return { ok: true, existing: true, record: existing };

    const now = Date.now();
    const wait = u.lastFreeAt + this.cfg.getKeyCooldownMinutes * 60e3 - now;
    if (wait > 0) {
      return fail('cooldown', 'You have to wait a bit before you can get another key.', { retryAt: now + wait });
    }
    const record = this.createKey({ type: 'free', ownerId: userId, createdBy: userId, hours: this.cfg.freeKeyHours });
    u.lastFreeAt = now;
    u.keys += 1;
    this.store.save();
    return { ok: true, existing: false, record };
  }

  /** link a key that staff created (for example a premium key you sold) to a member */
  redeem(userId, rawKey) {
    const u = this.user(userId);
    if (u.blacklisted) return fail('blacklisted', 'You are blacklisted.');
    const rec = this.getKey(rawKey);
    if (!rec) return fail('invalid', 'That key does not exist.');
    if (rec.revoked) return fail('revoked', 'That key was revoked.');
    if (rec.ownerId && rec.ownerId !== userId) return fail('taken', 'That key already belongs to someone else.');
    if (!this.isActive(rec)) return fail('expired', 'That key has expired.');
    rec.ownerId = userId;
    this.store.save();
    return { ok: true, record: rec };
  }

  // ---- checking keys (what the Lua script calls) -------------------------------------------
  validate(rawKey, rawHwid) {
    const store = this.store;
    const result = this._validate(rawKey, rawHwid);
    store.data.stats[result.ok ? 'ok' : 'fail'] += 1;
    store.save();
    return result;
  }

  _validate(rawKey, rawHwid) {
    const key = normalizeKey(rawKey);
    if (!key) return fail('missing', 'No key was sent.');
    if (key.length > 64) return fail('invalid', 'That key is not valid.');
    const rec = this.store.data.keys[key];
    if (!rec) return fail('invalid', 'That key is not valid.');
    if (rec.revoked) {
      return fail('revoked', `This key was revoked${rec.revokedReason ? `: ${rec.revokedReason}` : '.'}`);
    }
    const owner = rec.ownerId ? this.store.data.users[rec.ownerId] : null;
    if (owner && owner.blacklisted) return fail('blacklisted', 'The owner of this key is blacklisted.');

    const now = Date.now();
    if (rec.expiresAt !== null && now >= rec.expiresAt) {
      return fail('expired', 'This key has expired. Get a new one from Discord.', {
        expires: Math.floor(rec.expiresAt / 1000),
      });
    }

    if (this.cfg.requireHwid) {
      const hwid = String(rawHwid || '').trim();
      if (hwid.length < 6) return fail('hwid_required', 'Your device could not be identified.');
      const hashed = hashHwid(hwid);
      if (rec.hwid && rec.hwid !== hashed) {
        return fail('hwid_mismatch', 'This key is locked to another device. Use /resethwid in Discord to move it.');
      }
      if (!rec.hwid) rec.hwid = hashed;
    }

    // keys that start counting on first use begin now
    if (rec.expiresAt === null && rec.durationMs) {
      rec.expiresAt = now + rec.durationMs;
      rec.activatedAt = now;
    }
    rec.uses += 1;
    rec.lastUsedAt = now;
    return {
      ok: true,
      type: rec.type,
      expires: rec.expiresAt === null ? null : Math.floor(rec.expiresAt / 1000),
      note: rec.note,
      message: 'Key accepted',
    };
  }

  // ---- HWID resets -------------------------------------------------------------------------
  resetHwid(userId) {
    const u = this.user(userId);
    if (u.blacklisted) return fail('blacklisted', 'You are blacklisted.');
    const key = this.activeKeyOf(userId);
    if (!key) return fail('nokey', 'You do not have an active key.');
    if (!key.hwid) return fail('nothing', 'Your key is not locked to a device yet - nothing to reset.');

    const now = Date.now();
    u.hwidResets = (u.hwidResets || []).filter((t) => now - t < 30 * DAY);
    const last = u.hwidResets[u.hwidResets.length - 1] || 0;
    const cooldownEnds = last + this.cfg.hwidResetCooldownHours * HOUR;
    if (cooldownEnds > now) {
      return fail('cooldown', 'You reset your device recently.', { retryAt: cooldownEnds });
    }
    if (u.hwidResets.length >= this.cfg.hwidResetsPerMonth) {
      return fail('limit', `You can only reset your device ${this.cfg.hwidResetsPerMonth} times per 30 days.`, {
        retryAt: u.hwidResets[0] + 30 * DAY,
      });
    }
    key.hwid = null;
    u.hwidResets.push(now);
    this.store.save();
    return { ok: true, record: key };
  }

  // ---- staff tools -------------------------------------------------------------------------
  wipeHwid(rawKey) {
    const rec = this.getKey(rawKey);
    if (!rec) return fail('invalid', 'That key does not exist.');
    rec.hwid = null;
    this.store.save();
    return { ok: true, record: rec };
  }

  revoke(rawKey, reason) {
    const rec = this.getKey(rawKey);
    if (!rec) return fail('invalid', 'That key does not exist.');
    rec.revoked = true;
    rec.revokedReason = String(reason || '').slice(0, 200);
    this.store.save();
    return { ok: true, record: rec };
  }

  unrevoke(rawKey) {
    const rec = this.getKey(rawKey);
    if (!rec) return fail('invalid', 'That key does not exist.');
    rec.revoked = false;
    rec.revokedReason = '';
    this.store.save();
    return { ok: true, record: rec };
  }

  deleteKey(rawKey) {
    const rec = this.getKey(rawKey);
    if (!rec) return fail('invalid', 'That key does not exist.');
    delete this.store.data.keys[rec.key];
    this.store.save();
    return { ok: true, record: rec };
  }

  extend(rawKey, hours) {
    const rec = this.getKey(rawKey);
    if (!rec) return fail('invalid', 'That key does not exist.');
    if (rec.durationMs === null) return fail('lifetime', 'Lifetime keys never expire.');
    const add = hours * HOUR;
    if (rec.expiresAt === null) {
      rec.durationMs += add; // not started yet: the timer is simply longer
    } else {
      rec.expiresAt = Math.max(rec.expiresAt, Date.now()) + add;
    }
    this.store.save();
    return { ok: true, record: rec };
  }

  blacklist(userId, reason) {
    const u = this.user(userId);
    u.blacklisted = true;
    u.reason = String(reason || '').slice(0, 200);
    this.store.save();
    return { ok: true, user: u };
  }

  unblacklist(userId) {
    const u = this.user(userId);
    u.blacklisted = false;
    u.reason = '';
    this.store.save();
    return { ok: true, user: u };
  }

  stats() {
    const now = Date.now();
    const all = Object.values(this.store.data.keys);
    return {
      total: all.length,
      active: all.filter((k) => this.isActive(k, now)).length,
      expired: all.filter((k) => !k.revoked && k.expiresAt !== null && now >= k.expiresAt).length,
      revoked: all.filter((k) => k.revoked).length,
      lifetime: all.filter((k) => k.durationMs === null).length,
      locked: all.filter((k) => k.hwid).length,
      users: Object.keys(this.store.data.users).length,
      blacklisted: Object.values(this.store.data.users).filter((u) => u.blacklisted).length,
      checksOk: this.store.data.stats.ok,
      checksFailed: this.store.data.stats.fail,
    };
  }

  /** removes keys that expired more than 30 days ago */
  cleanup() {
    const now = Date.now();
    let removed = 0;
    for (const [key, rec] of Object.entries(this.store.data.keys)) {
      if (rec.expiresAt !== null && now - rec.expiresAt > 30 * DAY) {
        delete this.store.data.keys[key];
        removed += 1;
      }
    }
    if (removed) this.store.save();
    return removed;
  }
}

module.exports = { KeyService, generateKeyString, normalizeKey, hashHwid };
