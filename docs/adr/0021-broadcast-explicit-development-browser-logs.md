# Broadcast explicit development browser logs

In development, explicit `browserLog` calls write to the server console and broadcast live to all connected browsers. This avoids recipient tracking and means every connected browser can see development OTPs and magic links. Ordinary console calls stay unchanged.

`stack dev` wires the backend. Vite supplies best-effort delivery without replay. Backend-only apps retain console output. Built apps exclude the active integration from browser output and server execution. Calls are inert, including console output, regardless of runtime mode.
