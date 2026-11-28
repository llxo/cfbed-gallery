import { handleRequest } from '../../server/core.ts';

export default async (
  request: Request,
  context?: { ip?: string }
): Promise<Response> => {
  const env =
    typeof (globalThis as any).Netlify?.env?.toObject === 'function'
      ? (globalThis as any).Netlify.env.toObject()
      : typeof process !== 'undefined'
      ? (process.env as Record<string, string>)
      : {};

  return handleRequest(request, env, {
    trustPlatform: 'netlify',
    clientIp: context?.ip,
  });
};
