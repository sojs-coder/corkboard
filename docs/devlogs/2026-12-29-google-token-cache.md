# 2026-12-29: Scope Google credential caching to the owning account

Token creation, refresh, lookup, expiry and deletion now use the same pair of account and connection IDs. The database lookup already checks both. Local tests cover independent cache entries and expiry. No production connections or credentials were used.
