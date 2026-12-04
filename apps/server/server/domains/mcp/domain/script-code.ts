import { stripTypeScriptTypes } from "node:module";

export type PreparedCode =
  | { ok: true; code: string }
  | { ok: false; error: { name: string; message: string; line?: number } };

const FENCE = /^\s*```[A-Za-z]*[ \t]*\n([\s\S]*?)\n?```\s*$/;

const OPEN = "async function f(){";

// Prepended on the script's first line so its line numbers stay the model's; only line 1's columns shift
export const FUNCTIONS =
  'globalThis.functions=((call)=>{const at=(path)=>new Proxy(()=>{},{get:(_,key)=>typeof key!=="string"||key==="then"||key==="toJSON"||key==="valueOf"?undefined:key==="toString"?()=>"[Function: functions"+(path?"."+path.replaceAll("/","."):"")+"]":!path&&key==="call"?call:at(path?path+"/"+key:key),apply:(_,__,args)=>path?(args.length&&args[0]!==undefined?call(path,args[0]):call(path)):(args.length>1&&args[1]!==undefined?call(args[0],args[1]):call(args[0]))});return at("")})(globalThis.call);';
const CLOSE = "\n}";

export function prepareScript(source: string): PreparedCode {
  const fenced = FENCE.exec(source);
  const code = fenced ? `\n${fenced[1]}` : source;
  try {
    // Wrap model scripts and strip types in place so top-level return parses and offsets stay fixed
    const stripped = stripTypeScriptTypes(`${OPEN}${code}${CLOSE}`, { mode: "strip" });
    return { ok: true, code: stripped.slice(OPEN.length, stripped.length - CLOSE.length) };
  } catch (cause) {
    const error = cause as Error & { code?: string; stack?: string };
    const line = /^:(\d+)\n/.exec(error.stack ?? "")?.[1];
    return {
      ok: false,
      error: {
        name: "SyntaxError",
        message: error.message,
        ...(line ? { line: Math.min(Number(line), code.split("\n").length) } : {}),
      },
    };
  }
}
