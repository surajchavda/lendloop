import { connect } from "node:net";

// Free means nothing answers on either loopback address. Trying to listen is not
// enough: on macOS a wildcard listen succeeds while 127.0.0.1 is already taken.
const answers = (port, host) =>
  new Promise((resolve) => {
    const socket = connect({ port, host });
    const done = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.once("connect", () => done(true)).once("error", () => done(false));
    socket.setTimeout(1000, () => done(false));
  });

export async function portFree(port) {
  const results = await Promise.all([answers(port, "127.0.0.1"), answers(port, "::1")]);
  return !results.includes(true);
}
