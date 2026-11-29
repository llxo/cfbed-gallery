import { handleRequest } from '../server/core';

interface Env {
  ASSETS?: {
    fetch(request: Request): Promise<Response>;
  };
  [key: string]: unknown;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/')) {
      const stringEnv: Record<string, string> = {};
      for (const [key, value] of Object.entries(env)) {
        if (typeof value === 'string') {
          stringEnv[key] = value;
        }
      }

      return handleRequest(request, stringEnv, {
        trustPlatform: 'cloudflare',
      });
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Not Found', { status: 404 });
  },
};
