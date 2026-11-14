/** Builds the display + control web apps into dist/web (done automatically by `serve`). */
import { defaultWebDir } from "../src/service/index.ts";
import { buildWeb } from "../src/service/webBuild.ts";

await buildWeb(defaultWebDir());
console.log(`Built web apps into ${defaultWebDir()}`);
