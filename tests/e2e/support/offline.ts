// Imported first by a script that runs the site's own code in a process of its
// own. Any attempt to reach the network, this computer's own ports included,
// ends the process with an error, so a stand-in that's gone round is a failed
// test and never a request to a live service.
//
// It also has packages load as Next loads them for the server: Studio's client
// and what it asks with in the build that goes through the global `fetch`,
// which a script can answer (in plain Node they bring a fetch of their own),
// and `server-only`, which only Next resolves.

import { registerHooks } from "node:module";
import { Socket } from "node:net";

Socket.prototype.connect = function () {
  process.stderr.write("A test script tried to reach the network.\n");
  process.exit(1);
};

const STUDIO_CLIENT = new Set(["@sanity/client", "get-it"]);

registerHooks({
  resolve: (name, context, next) => {
    if (name === "server-only") return next("next/dist/compiled/server-only/empty", context);
    if (STUDIO_CLIENT.has(name)) return next(name, { ...context, conditions: ["react-server", ...context.conditions] });
    return next(name, context);
  },
});
