import { chromium } from 'playwright';
import type { AuthService } from '../src/auth/service.js';
import { resolve } from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { pino } from 'pino';
import { createApp } from '../src/app.js';

export const origin = 'http://localhost:3000';

export async function startPurchaseBrowser(auth: AuthService) {
  const build = resolve(process.env.PURCHASE_BUILD_DIR || '../frontend/build');
  const web = express();
  web.use(express.static(build,{index:false}));
  web.get('/business-v2', (_,res)=>res.sendFile(resolve(build,'app.html')));
  web.use(createApp({CORS_ORIGINS:[origin]},pino({level:'silent'}),async()=>{},auth));
  const server = web.listen(3000,'127.0.0.1');
  await once(server,'listening');
  try {
    // Keep the browser on the fixture's IPv4 listener even when a dev server uses ::1.
    const browser = await chromium.launch({channel:'chrome',headless:true,
      args:['--host-resolver-rules=MAP localhost 127.0.0.1']});
    return {browser, server};
  } catch (error) {
    server.close();
    throw error;
  }
}
