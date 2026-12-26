// Writes what the stand-in Studio holds to its file, before the site is built.
// The fakes that read it (tests/e2e/support/fake-providers.mjs) are plain Node
// and can't import the documents themselves. Run with tsx.

import { writeStudio } from "./studio";

writeStudio();
