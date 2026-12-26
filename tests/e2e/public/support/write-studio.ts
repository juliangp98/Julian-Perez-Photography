// Writes what the stand-in Studio holds to the file named on the command line.
// The fakes that read it (tests/e2e/support/fake-providers.mjs) are plain Node
// and can't import the documents themselves. Run with tsx.

import { writeFileSync } from "node:fs";
import { publicStudio } from "./studio";

writeFileSync(process.argv[2], JSON.stringify(publicStudio()));
