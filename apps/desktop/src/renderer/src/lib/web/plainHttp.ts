/**
 * Web mode: this page came over plain HTTP from another computer, so what it sends can be read on the way. HTTPS and the
 * loopback names (an SSH tunnel, the server's own browser) are fine.
 */
export function overPlainHttp({ protocol, hostname }: Pick<Location, 'protocol' | 'hostname'> = location): boolean {
  return protocol === 'http:' && !/^(localhost|.+\.localhost|127(\.\d{1,3}){3}|\[::1\])$/i.test(hostname);
}
