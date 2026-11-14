import { defaultWebDir } from "../src/service/index.ts";
import { buildWeb } from "../src/service/webBuild.ts";

/** Build the web apps once for all test files (parallel per-file builds would race on dist/web). */
export default async function setup() {
  await buildWeb(defaultWebDir());
}
