import type { Plugin } from "vite";

function endpoint(value: string, protocol: string, key: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${key} must be a valid hosted endpoint`);
  }
  if (url.protocol !== protocol || url.hostname.includes("*") || url.password || url.search || url.hash) {
    throw new Error(`${key} must use ${protocol} with an exact host and no password, query or fragment`);
  }
  return url;
}

/** A second CSP restricts the hosting header's provider allowlist to this build's actual services. */
export function deploymentPolicy(): Plugin {
  let connections: string | undefined;
  return {
    name: "deployment-policy",
    apply: "build",
    configResolved(config) {
      const env = config.env;
      const hosted = ["production", "preview"].some(
        (label) => process.env["VERCEL_ENV"] === label || env["VITE_ENV"] === label,
      );
      if (!hosted) return;
      if (config.build.sourcemap) throw new Error("Hosted builds must omit public source maps");
      if (
        Object.keys(env).some((key) =>
          /^VITE_.*(?:SECRET|PASSWORD|PRIVATE_KEY|AUTH_TOKEN|DATABASE_URL|PEPPER)/i.test(key),
        )
      ) {
        throw new Error("A private credential name has the public VITE_ prefix");
      }
      const http = endpoint(env["VITE_SERVER_HTTP_URL"] ?? "", "https:", "VITE_SERVER_HTTP_URL");
      const ws = endpoint(env["VITE_SERVER_WS_URL"] ?? "", "wss:", "VITE_SERVER_WS_URL");
      if ([http, ws].some((url) => url.username || url.pathname !== "/" || !url.hostname.endsWith(".onrender.com"))) {
        throw new Error("Hosted server URLs must be bare Render origins allowed by vercel.json");
      }
      const sources = ["'self'", http.origin, ws.origin];
      if (env["VITE_SENTRY_DSN"]) sources.push(endpoint(env["VITE_SENTRY_DSN"], "https:", "VITE_SENTRY_DSN").origin);
      connections = `connect-src ${sources.join(" ")}`;
    },
    transformIndexHtml() {
      if (!connections) return [];
      return [
        {
          tag: "meta",
          attrs: { "http-equiv": "Content-Security-Policy", content: connections },
          injectTo: "head-prepend",
        },
      ];
    },
  };
}
