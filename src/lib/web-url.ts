// A link the client will open: a web address, never a javascript: or data:
// one. The routes that save a link (a project's links and files, a booking's
// contract and payments) check it with this one rule.

import { z } from "zod";

export const webUrl = z
  .string()
  .trim()
  .max(2000)
  .url()
  .refine((u) => /^https?:\/\//i.test(u));
