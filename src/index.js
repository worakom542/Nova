'use strict';

const cfg = require('./config');
const { Store } = require('./store');
const { KeyService } = require('./keys');
const { createApi } = require('./api');

async function main() {
  const store = new Store(cfg.dataFile);
  const keys = new KeyService(store, cfg);
  const api = createApi({ keys, cfg });

  const port = await api.listen(cfg.port);
  console.log(`[api] listening on port ${port}  ->  /api/validate  /api/ping${cfg.serveScript ? '  /api/script' : ''}`);
  if (!cfg.publicUrl) console.log('[api] tip: set PUBLIC_URL in .env so the bot can show users the right address');

  // tidy up old expired keys now and then
  const timer = setInterval(() => {
    const removed = keys.cleanup();
    if (removed) console.log(`[store] removed ${removed} long expired key(s)`);
  }, 6 * 3600e3);
  if (timer.unref) timer.unref();

  if (cfg.token && cfg.clientId) {
    const { startBot } = require('./bot');
    await startBot({ keys, cfg });
  } else {
    console.warn('[bot] DISCORD_TOKEN or CLIENT_ID is missing - the web API is running, but the Discord bot is not.');
  }

  const stop = () => {
    console.log('\n[store] saving...');
    store.flush();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
