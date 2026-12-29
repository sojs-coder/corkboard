/** The signed-in Corkboard account is part of the key, including on deletion. */
export function googleTokenCache(now = Date.now) {
  const entries = new Map<string, { token: string; until: number }>();
  const key = (owner: string, connection: string) => JSON.stringify([owner, connection]);
  return {
    set(owner: string, connection: string, token: string, expiresIn: number) {
      entries.set(key(owner, connection), {token, until:now() + (expiresIn - 60) * 1000});
    },
    get(owner: string, connection: string) {
      const k = key(owner,connection);
      const entry = entries.get(k);
      if (!entry) return undefined;
      if (entry.until > now()) return entry.token;
      entries.delete(k);
      return undefined;
    },
    delete(owner: string, connection: string) {
      entries.delete(key(owner,connection));
    },
  };
}
