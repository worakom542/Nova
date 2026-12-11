'use strict';

// .env support is optional, so the self test also runs without "npm install"
try {
  require('dotenv').config();
} catch {
  /* dotenv is not installed - plain environment variables still work */
}
const path = require('path');

function num(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function bool(name, fallback) {
  const raw = (process.env[name] || '').trim().toLowerCase();
  if (!raw) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw);
}

function list(name) {
  return (process.env[name] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

module.exports = {
  token: process.env.DISCORD_TOKEN || '',
  clientId: process.env.CLIENT_ID || '',
  guildId: process.env.GUILD_ID || '',
  adminRoleIds: list('ADMIN_ROLE_IDS'),
  logChannelId: process.env.LOG_CHANNEL_ID || '',

  port: num('PORT', 3000),
  publicUrl: (process.env.PUBLIC_URL || '').replace(/\/+$/, ''),
  trustProxy: bool('TRUST_PROXY', false),
  rateLimitPerMinute: num('RATE_LIMIT_PER_MINUTE', 40),
  failLimit: num('FAIL_LIMIT', 12),

  keyPrefix: (process.env.KEY_PREFIX || 'NOVA').toUpperCase().replace(/[^A-Z0-9]/g, '') || 'NOVA',
  freeKeyHours: num('FREE_KEY_HOURS', 24),
  getKeyCooldownMinutes: num('GETKEY_COOLDOWN_MINUTES', 60),
  minAccountAgeDays: num('MIN_ACCOUNT_AGE_DAYS', 7),
  requireHwid: bool('REQUIRE_HWID', true),
  hwidResetCooldownHours: num('HWID_RESET_COOLDOWN_HOURS', 24),
  hwidResetsPerMonth: num('HWID_RESETS_PER_MONTH', 3),

  dataFile: path.resolve(process.env.DATA_FILE || './data/db.json'),
  serveScript: bool('SERVE_SCRIPT', false),
  payloadFile: path.resolve(process.env.PAYLOAD_FILE || './payload/NovaUI.lua'),
};
