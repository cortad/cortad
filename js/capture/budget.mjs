// The bytes model calls may hold in memory at once, waiting for the flush to read them. Past either
// limit a call keeps what it has and records that it was cut.
export const MOST_CALL = 4 * 1024 * 1024;
const MOST_HELD = 64 * 1024 * 1024;
let held = 0;

export function room(call, n) {
  if (call.http.bytes + n > MOST_CALL || held + n > MOST_HELD) { call.http.cut = true; return false; }
  call.http.bytes += n;
  held += n;
  return true;
}

export function release(call) {
  held -= call.http?.bytes ?? 0;
  call.http = null;
}
