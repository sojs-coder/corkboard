// Production entry point (`npm start`). adapter-node caps request bodies at
// BODY_SIZE_LIMIT, 512K by default, which is far below the uploads this board
// accepts (MAX_UPLOAD_MB, default 25). Raise it to the upload limit plus 1 MB
// of headroom for multipart overhead, unless the environment sets it.
process.env.BODY_SIZE_LIMIT ??= String((Number(process.env.MAX_UPLOAD_MB ?? 25) + 1) * 1024 * 1024);

// `next start` forced production mode; adapter-node does not. Without this an
// unset NODE_ENV makes a server with no AUTH_PASSWORD serve the board open
// (authMode() "open" instead of "misconfigured") and cookies non-Secure.
process.env.NODE_ENV ??= "production";

await import("./build/index.js");
