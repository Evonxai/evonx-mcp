#!/usr/bin/env node
import { main } from "./index.js";

main().catch((error) => {
  console.error("[evonx-mcp] fatal:", error);
  process.exit(1);
});
