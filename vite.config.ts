import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';
import { handleRequest } from './server/core';

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  // 加载 .env, .env.local 等环境变量注入到 process.env (供 BFF 统一服务读取)
  const env = loadEnv(mode, process.cwd(), '');
  Object.assign(process.env, env);

  return {
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'bff-dev-server',
        configureServer(server) {
          server.middlewares.use(async (req, res, next) => {
            const url = req.url || '';
            const isProxyTarget = url.startsWith('/api/');

            if (!isProxyTarget) {
              return next();
            }

            try {
              const protocol = req.headers['x-forwarded-proto'] || 'http';
              const host = req.headers.host || 'localhost:5173';
              const fullUrl = `${protocol}://${host}${url}`;

              // 收集请求流 Buffer
              let bodyBuffer: Buffer | undefined;
              if (req.method !== 'GET' && req.method !== 'HEAD') {
                const chunks: Buffer[] = [];
                for await (const chunk of req) {
                  chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
                }
                bodyBuffer = Buffer.concat(chunks);
              }

              // 构造标准 Web Request
              const webReq = new Request(fullUrl, {
                method: req.method,
                headers: req.headers as any,
                body: bodyBuffer,
              });

              // 调用统一边缘服务核心
              const webRes = await handleRequest(webReq, process.env as Record<string, string>);

              // 回写状态与标头
              res.statusCode = webRes.status;
              webRes.headers.forEach((val, key) => {
                if (key.toLowerCase() !== 'set-cookie') {
                  res.setHeader(key, val);
                }
              });

              // 单独确保 Set-Cookie 数组完整写入
              const setCookies = (webRes.headers as any).getSetCookie?.();
              if (Array.isArray(setCookies) && setCookies.length > 0) {
                res.setHeader('set-cookie', setCookies);
              } else {
                const singleCookie = webRes.headers.get('set-cookie');
                if (singleCookie) {
                  res.setHeader('set-cookie', singleCookie);
                }
              }

              // 写入响应体（带客户端中断安全保护）
              if (webRes.body) {
                const reader = webRes.body.getReader();
                try {
                  while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    if (res.writableEnded || res.destroyed) break;
                    res.write(value);
                  }
                  if (!res.writableEnded) {
                    res.end();
                  }
                } catch {
                  // 客户端或上游已中止连接，安全关闭响应，避免向 Vite 抛出未捕获异常
                  if (!res.writableEnded) {
                    res.end();
                  }
                }
              } else {
                if (!res.writableEnded) {
                  res.end();
                }
              }
            } catch (err: any) {
              // 若为常规网络连接中止、客户端取消或管道断开，静默兜底处理，绝不弹窗打扰开发调试
              const msg = String(err?.message || err || '');
              if (
                msg.includes('terminated') ||
                msg.includes('aborted') ||
                msg.includes('ECONNRESET') ||
                msg.includes('EPIPE')
              ) {
                if (!res.headersSent && !res.writableEnded) {
                  res.statusCode = 499;
                  res.end();
                }
                return;
              }

              if (!res.headersSent && !res.writableEnded) {
                res.statusCode = 502;
                res.setHeader('content-type', 'application/json');
                res.end(JSON.stringify({ error: msg }));
                return;
              }

              next(err);
            }
          });
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    server: {
      port: 5173,
      host: true,
    },
  };
});
