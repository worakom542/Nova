'use strict';

const fs = require('fs');
const path = require('path');

/**
 * A very small JSON "database". Everything lives in memory and is written to disk shortly after a change.
 * Writes go to a temp file first and are then renamed, so a crash can never leave a half written file.
 * For a key bot with a few thousand keys this is plenty; swap it for SQLite if you ever need more.
 */
class Store {
  constructor(file) {
    this.file = file;
    this.data = { keys: {}, users: {}, stats: { created: Date.now(), ok: 0, fail: 0 } };
    this._timer = null;
    this._load();
  }

  _load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = Object.assign(this.data, parsed);
      this.data.keys = this.data.keys || {};
      this.data.users = this.data.users || {};
      this.data.stats = Object.assign({ created: Date.now(), ok: 0, fail: 0 }, this.data.stats);
    } catch (err) {
      if (err.code !== 'ENOENT') {
        // unreadable file: keep a copy of it instead of silently overwriting it
        try {
          fs.copyFileSync(this.file, `${this.file}.corrupt-${Date.now()}`);
        } catch {
          /* ignore */
        }
        console.error('[store] could not read the database, starting empty:', err.message);
      }
    }
  }

  /** schedule a write (many changes in a row are written once) */
  save() {
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      this.flush();
    }, 250);
    if (this._timer.unref) this._timer.unref();
  }

  /** write right now */
  flush() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { Store };
