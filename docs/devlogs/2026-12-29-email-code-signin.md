# Email-code sign-in

- The sign-in page can email an 8-digit code instead of asking for a password. Password sign-in is unchanged.
- A code works once, lasts 10 minutes and allows five tries. A new one can be asked for after a minute, five times an hour.
- Asking gives the same reply for any address.
- Mail goes through Resend if `RESEND_API_KEY` and `LOGIN_EMAIL_FROM` are set, otherwise through the connected Google account with the same address.
- Over MCP, a whole thread is withheld if it holds a sign-in code email, so an MCP key cannot become a web session. A code someone retypes or quotes into a new thread under another subject is not detected.
- "Sign out everywhere" also cancels a pending code.
