import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";

export async function loadMailHandler(name, env, dependencies) {
  const functions = new URL("../supabase/functions/", import.meta.url);
  const [transport, handler] = await Promise.all([
    readFile(new URL("_shared/resend.ts", functions), "utf8"),
    readFile(new URL(name + "/index.ts", functions), "utf8"),
  ]);
  const source = transport.replace(/^export /m, "") + "\n" + handler.replace(/^import .*?;\r?\n/gm, "");
  let serve;
  runInNewContext(stripTypeScriptTypes(source), {
    URL, Response, AbortSignal,
    Deno: { env: { get: key => env[key] }, serve: callback => { serve = callback; } },
    ...dependencies,
  });
  return serve;
}
