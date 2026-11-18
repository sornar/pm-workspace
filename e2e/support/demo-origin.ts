export function requireLoopbackDemoUrl(baseURL: string | undefined): URL {
  if (!baseURL) throw new Error('A loopback demo baseURL is required');
  const url = new URL(baseURL);
  const hosts = ['localhost', '127.0.0.1', '[::1]'];
  if (url.protocol !== 'http:' || !hosts.includes(url.hostname) || url.username || url.password) {
    throw new Error('A loopback demo baseURL is required');
  }
  return url;
}
