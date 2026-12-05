import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import { Readable } from "node:stream";

export type ProxyEnvironment = Record<string, string | undefined>;

function withoutBrackets(host: string): string {
  return host.replace(/^\[|\]$/g, "").toLowerCase();
}

function isLoopback(hostname: string): boolean {
  const host = withoutBrackets(hostname);
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    /^127\./.test(host)
  );
}

function defaultPort(url: URL): string {
  return url.port || (url.protocol === "https:" ? "443" : "80");
}

function noProxyMatches(target: URL, value: string | undefined): boolean {
  if (!value) return false;
  const host = withoutBrackets(target.hostname);
  const port = defaultPort(target);
  for (const raw of value.split(",")) {
    let entry = raw.trim().toLowerCase();
    if (!entry) continue;
    if (entry === "*") return true;
    let entryPort: string | undefined;
    if (entry.startsWith("[")) {
      const end = entry.indexOf("]");
      if (end >= 0) {
        const remainder = entry.slice(end + 1);
        if (remainder.startsWith(":")) entryPort = remainder.slice(1);
        entry = entry.slice(1, end);
      }
    } else if (entry.split(":").length === 2) {
      const [name, candidate] = entry.split(":");
      entry = name;
      entryPort = candidate;
    }
    entry = entry.replace(/^\*\./, ".").replace(/\.$/, "");
    const match =
      host === entry ||
      (entry.startsWith(".") && (host === entry.slice(1) || host.endsWith(entry))) ||
      host.endsWith(`.${entry}`);
    if (match && (!entryPort || entryPort === port)) return true;
  }
  return false;
}

/** The proxy to use for a target URL, after applying NO_PROXY. */
export function proxyFor(
  target: URL,
  env: ProxyEnvironment = process.env,
): URL | undefined {
  if (isLoopback(target.hostname)) return undefined;
  if (noProxyMatches(target, env.NO_PROXY ?? env.no_proxy)) return undefined;
  const raw =
    target.protocol === "https:"
      ? env.HTTPS_PROXY ?? env.https_proxy ?? env.ALL_PROXY ?? env.all_proxy
      : env.HTTP_PROXY ?? env.http_proxy ?? env.ALL_PROXY ?? env.all_proxy;
  if (!raw?.trim()) return undefined;
  try {
    const proxy = new URL(raw.includes("://") ? raw : `http://${raw}`);
    if (proxy.protocol !== "http:" && proxy.protocol !== "https:") return undefined;
    return proxy;
  } catch {
    return undefined;
  }
}

function proxyAuthorization(proxy: URL): string | undefined {
  if (!proxy.username && !proxy.password) return undefined;
  const user = decodeURIComponent(proxy.username);
  const password = decodeURIComponent(proxy.password);
  return `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
}

function headersFor(init: HeadersInit | undefined, target: URL): http.OutgoingHttpHeaders {
  const headers = new Headers(init);
  if (!headers.has("host")) headers.set("host", target.host);
  return Object.fromEntries(headers.entries());
}

function requestBody(init: RequestInit): string | Buffer | undefined {
  const body = init.body;
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return body;
  if (body instanceof Buffer) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof URLSearchParams) return body.toString();
  return undefined;
}

function responseFrom(
  incoming: http.IncomingMessage,
  method: string,
): Response {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
    } else {
      headers.set(name, value);
    }
  }
  const status = incoming.statusCode ?? 502;
  const noBody = method === "HEAD" || status === 204 || status === 304;
  const body = noBody
    ? null
    : (Readable.toWeb(incoming) as unknown as ReadableStream<Uint8Array>);
  return new Response(body, {
    status,
    statusText: incoming.statusMessage,
    headers,
  });
}

async function connectTunnel(
  target: URL,
  proxy: URL,
  signal: AbortSignal | undefined,
): Promise<tls.TLSSocket> {
  const port = defaultPort(target);
  const authorization = proxyAuthorization(proxy);
  const module = proxy.protocol === "https:" ? https : http;
  return await new Promise<tls.TLSSocket>((resolve, reject) => {
    const request = module.request({
      hostname: proxy.hostname,
      port: proxy.port ? Number(proxy.port) : proxy.protocol === "https:" ? 443 : 80,
      method: "CONNECT",
      path: `${withoutBrackets(target.hostname)}:${port}`,
      headers: {
        Host: `${withoutBrackets(target.hostname)}:${port}`,
        ...(authorization ? { "Proxy-Authorization": authorization } : {}),
      },
      signal,
      agent: false,
    });
    request.once("connect", (response, socket, head) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`The proxy refused the connection (HTTP ${response.statusCode ?? 0}).`));
        return;
      }
      if (head.length > 0) socket.unshift(head);
      const servername = withoutBrackets(target.hostname);
      const secure = tls.connect({
        socket,
        servername: /^\d+\.\d+\.\d+\.\d+$/.test(servername) ? undefined : servername,
        ALPNProtocols: ["http/1.1"],
      });
      secure.once("secureConnect", () => resolve(secure));
      secure.once("error", reject);
    });
    request.once("error", reject);
    request.end();
  });
}

/**
 * Fetch through HTTPS_PROXY/HTTP_PROXY/ALL_PROXY, honoring NO_PROXY.
 * Without a matching proxy it delegates to the platform fetch.
 */
export async function fetchWithProxy(
  input: string | URL,
  init: RequestInit = {},
  env: ProxyEnvironment = process.env,
): Promise<Response> {
  const target = input instanceof URL ? new URL(input.href) : new URL(input);
  const proxy = proxyFor(target, env);
  if (!proxy) return fetch(input, init);

  const method = (init.method ?? "GET").toUpperCase();
  const signal = init.signal ?? undefined;
  const headers = headersFor(init.headers, target);
  const body = requestBody(init);
  if (body !== undefined) headers["content-length"] = Buffer.byteLength(body);
  const authorization = proxyAuthorization(proxy);
  if (authorization && target.protocol === "http:") {
    headers["proxy-authorization"] = authorization;
  }

  if (target.protocol === "http:") {
    const module = proxy.protocol === "https:" ? https : http;
    return await new Promise<Response>((resolve, reject) => {
      const request = module.request(
        {
          hostname: proxy.hostname,
          port: proxy.port ? Number(proxy.port) : proxy.protocol === "https:" ? 443 : 80,
          method,
          path: target.href,
          headers,
          signal,
          agent: false,
        },
        (response) => resolve(responseFrom(response, method)),
      );
      request.once("error", reject);
      if (body !== undefined) request.write(body);
      request.end();
    });
  }

  const socket = await connectTunnel(target, proxy, signal);
  return await new Promise<Response>((resolve, reject) => {
    const request = https.request(
      {
        hostname: withoutBrackets(target.hostname),
        port: target.port ? Number(target.port) : 443,
        method,
        path: `${target.pathname}${target.search}`,
        headers,
        signal,
        agent: false,
        createConnection: () => socket,
      },
      (response) => resolve(responseFrom(response, method)),
    );
    request.once("error", reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}
