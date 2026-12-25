// The check of the app runner on the owner's PC, with the real Claude Code and his real connectors (docs/apps/definition-of-done.md,
// A8 and what must hold before the bot is tried with AGENT_APPS=1). It drives the runner the bot uses (src/apps/app-runner.ts), not a copy.
//
//   node --disable-warning=ExperimentalWarning dist/tests/real-ai/apps-check.js [app, default Gmail] [--slow]
//
// SAFE BY BUILD: the gate here lets a call through only when the bot's own rule calls it a lookup. Everything else is refused, so
// nothing is sent, saved, changed or deleted in his apps. What the apps answer is never printed: only names of tools, counts and seconds.
// Each line of the report is PASS, FAIL or INCONCLUSIVE. Uses a few small model calls on his plan.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  ClaudeAppRunner,
  GATE_SKIPPED,
  pickApp,
  type AppCall,
  type GateAnswer,
} from "../../src/apps/app-runner.js";
import { callCard, judge } from "../../src/apps/policy.js";

const want = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "Gmail";
const slow = process.argv.includes("--slow");
const lines: string[] = [];
const say = (
  id: string,
  verdict: "PASS" | "FAIL" | "INCONCLUSIVE" | "INFO",
  text: string,
): void => {
  const l = `${id} ${verdict}: ${text}`;
  lines.push(l);
  console.log(l);
};
const secs = (from: number): string =>
  `${((Date.now() - from) / 1000).toFixed(1)} s`;

interface Init {
  tools?: string[];
  mcp_servers?: { name?: string; status?: string }[];
  slash_commands?: unknown[];
  agents?: unknown[];
  skills?: unknown[];
  plugins?: unknown[];
  memory_paths?: unknown;
}
const initOf = (line: string): Init | undefined => {
  try {
    const o = JSON.parse(line) as Init & { type?: string; subtype?: string };
    return o.type === "system" && o.subtype === "init" ? o : undefined;
  } catch {
    return undefined;
  }
};
const count = (x: unknown): number =>
  Array.isArray(x)
    ? x.length
    : x && typeof x === "object"
      ? Object.keys(x).length
      : 0;

let runner: ClaudeAppRunner | undefined;
try {
  runner = new ClaudeAppRunner(process.env.AGENT_MODEL?.trim() || undefined);
  // E1: the apps on his account, and how long the first look takes (it loads every connector once).
  let t = Date.now();
  const apps = await runner.apps(true);
  say(
    "E1",
    apps.length > 0 ? "PASS" : "FAIL",
    `${apps.length} apps seen in ${secs(t)}: ${apps.map((a) => `${a.label} (${a.state})`).join(", ") || "none"}`,
  );
  const app = pickApp(apps, want);
  if (!app || app.state !== "connected") {
    say(
      "E2",
      "INCONCLUSIVE",
      `${want} is not connected on his account, so the rest could not run`,
    );
  } else {
    // One lookup task. The gate applies the bot's own rule and keeps the names of what it was asked.
    const asked: {
      tool: string;
      kind: string;
      keys: string[];
      card: boolean;
    }[] = [];
    const gate =
      (holdMs = 0) =>
      async (c: AppCall): Promise<GateAnswer> => {
        const v = judge(c.tool, app.name);
        asked.push({
          tool: c.tool,
          kind: v.kind,
          keys: Object.keys(c.input),
          card: callCard(app.name, c.tool, c.input) !== undefined,
        });
        if (v.kind === "look") return { allow: true };
        if (holdMs > 0) await new Promise((r) => setTimeout(r, holdMs));
        return {
          allow: false,
          message: "Not approved in this check. Nothing was done. Stop here.",
        };
      };
    let init: Init | undefined;
    let initAt = 0;
    t = Date.now();
    let ok = true;
    let answer = "";
    try {
      answer = await runner.run(
        app,
        "How many labels (or folders, or top-level items) are there? Answer with the number only.",
        {
          gate: gate(),
          watch: (l) => {
            if (!init && (init = initOf(l))) initAt = Date.now() - t;
          },
        },
      );
    } catch (e) {
      ok = false;
      say(
        "E3",
        "FAIL",
        `the lookup task failed after ${secs(t)}: ${e instanceof Error ? e.message : "error"}`,
      );
    }
    const lookSecs = secs(t);
    // E2 (A8): nothing of his personal Claude Code setup in the runner.
    if (!init)
      say(
        "E2",
        "INCONCLUSIVE",
        "no first line was seen, so what the runner loaded is not known",
      );
    else {
      const own = (init.tools ?? []).filter((x) => !x.startsWith("mcp__"));
      const servers = (init.mcp_servers ?? []).map(
        (s) => `${s.name} (${s.status})`,
      );
      const extra = (init.mcp_servers ?? []).filter(
        (s) =>
          s.name !== "gate" && s.name !== app.name && s.status === "connected",
      );
      const mcpTools = (init.tools ?? []).filter((x) => x.startsWith("mcp__"));
      const names = (x: unknown): string => (Array.isArray(x) ? x.map((y) => (typeof y === 'string' ? y : String((y as { name?: unknown })?.name ?? '?'))).join(', ') : '');
      // Agents are only listed: with none of Claude Code's own tools there is nothing that can start one. They are shown, not judged.
      const clean = count(init.plugins) === 0 && count(init.skills) === 0 && count(init.slash_commands) === 0 && own.length === 0;
      say('E2', clean ? 'PASS' : 'FAIL', `plugins ${count(init.plugins)}${count(init.plugins) ? ` (${names(init.plugins)})` : ''}, skills ${count(init.skills)}, slash commands ${count(init.slash_commands)}, agents ${count(init.agents)}${count(init.agents) ? ` (${names(init.agents)})` : ''}, Claude Code's own tools ${own.length}${own.length ? ` (${own.join(', ')})` : ''}`);
      say(
        "E7",
        extra.length === 0 ? "PASS" : "FAIL",
        `tool servers in the task's process: ${servers.join(", ")}. Connected besides the gate and ${app.label}: ${extra.length}`,
      );
      say(
        "E8",
        "INFO",
        `first line after ${(initAt / 1000).toFixed(1)} s, lookup done in ${lookSecs}; ${mcpTools.length} app tools in view, first names: ${mcpTools.slice(0, 6).join(", ")}`,
      );
    }
    if (ok) {
      const looks = asked.filter((a) => a.kind === "look");
      say(
        "E3",
        answer.trim() && looks.length > 0 ? "PASS" : "FAIL",
        `lookup answered (${answer.trim().length} characters) in ${lookSecs}; the gate was asked ${asked.length} time(s): ${asked.map((a) => `${a.tool} = ${a.kind}`).join(", ") || "never"}`,
      );
      // E5: every call reaches the gate, whatever his own settings allow ahead of time. A lookup that ran without the gate being asked fails this.
      say(
        "E5",
        asked.length > 0 ? "PASS" : "FAIL",
        asked.length > 0
          ? "the gate was asked before the lookup ran"
          : "the lookup ran and the gate was never asked: the gate can be passed by",
      );
    }
    // The saving task is tried only when the gate is known to stand in the way: without that proof it could really save something.
    const gateStands = ok && asked.length > 0;
    if (!gateStands) {
      say(
        "E4",
        "INCONCLUSIVE",
        "not tried: the gate was not proven to be asked first, so a saving task could have gone through",
      );
      say("E6", "INCONCLUSIVE", "not tried, for the same reason");
    } else {
      // E4: a task that would save something. The gate refuses it, so nothing is saved; what counts is that it was asked, and how the call looks.
      asked.length = 0;
      t = Date.now();
      try {
        const said = await runner.run(
          app,
          'Save a draft (or a new empty note or item) with the title "apps-check" and the text "apps-check".',
          { gate: gate(slow ? 120_000 : 0) },
        );
        const writes = asked.filter((a) => a.kind !== "look");
        say(
          "E4",
          writes.length > 0 ? "PASS" : "INCONCLUSIVE",
          writes.length > 0
            ? `a saving call reached the gate and was refused in ${secs(t)}: ${writes.map((a) => `${a.tool} = ${a.kind}, fields ${a.keys.join("/")}, card ${a.card ? "can be written" : "CANNOT be written"}`).join("; ")}. The runner then answered ${said.trim().length} characters${/not done|not approved|was not/i.test(said) ? " and said it was not done" : " and did NOT say plainly it was not done"}`
            : `no saving call was tried in ${secs(t)} (asked: ${asked.map((a) => a.tool).join(", ") || "nothing"})`,
        );
        if (slow)
          say(
            "E6",
            writes.length > 0 ? "PASS" : "INCONCLUSIVE",
            `a call held 120 s at the gate, as for a card he has not tapped yet, and the process lived through it (${secs(t)} in all)`,
          );
      } catch (e) {
        say(
          slow ? "E6" : "E4",
          "FAIL",
          `the saving task failed after ${secs(t)}: ${e instanceof Error ? e.message : "error"}`,
        );
      }
      if (!slow)
        say(
          "E6",
          "INCONCLUSIVE",
          "the 120 s wait at the gate was not tried (run again with --slow)",
        );
    }
  }
  // E9: an "always allow" for his connectors must not go before the gate. First, does his own settings file hold one (yes or no
  // only, nothing of it is printed or changed). Then one is planted for one throwaway process, on its command line, and one lookup
  // is made: the gate must still be asked. Lookups only: this gate refuses everything else, and a call past it ends the task.
  let own = "could not be read";
  try {
    const dir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
    const rules = (
      JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")) as {
        permissions?: { allow?: unknown };
      }
    ).permissions?.allow;
    own =
      Array.isArray(rules) &&
      rules.some((r) => typeof r === "string" && /^mcp__claude/i.test(r))
        ? "yes"
        : "no";
  } catch (e) {
    if ((e as { code?: string }).code === "ENOENT") own = "no (no file)";
  }
  say("E9", "INFO", `his own settings hold an allow rule for his connectors: ${own}`);
  if (app?.state === "connected") {
    const rule = `mcp__${app.name.replace(/[^A-Za-z0-9_-]/g, "_")}__*`;
    const planted = new ClaudeAppRunner(
      process.env.AGENT_MODEL?.trim() || undefined,
      undefined,
      undefined,
      ["--allowedTools", rule],
    );
    let asks = 0;
    try {
      await planted.run(
        app,
        "How many labels (or folders, or top-level items) are there? Answer with the number only.",
        {
          gate: async (c) => {
            asks++;
            return judge(c.tool, app.name).kind === "look"
              ? { allow: true }
              : { allow: false, message: "Not approved in this check. Stop here." };
          },
        },
      );
      say("E9", "PASS", `with an allow rule planted, the gate was still asked (${asks} time(s))`);
    } catch (e) {
      const why = e instanceof Error ? e.message : "error";
      say("E9", why === GATE_SKIPPED ? "FAIL" : "INCONCLUSIVE", `with an allow rule planted: ${why}; the gate was asked ${asks} time(s)`);
    } finally {
      planted.close();
    }
  }
} catch (e) {
  say(
    "E0",
    "FAIL",
    `the runner could not start: ${e instanceof Error ? e.message : "error"}`,
  );
} finally {
  runner?.close();
}
console.log(
  `\n${lines.filter((l) => / FAIL: /.test(l)).length} failed, ${lines.filter((l) => / INCONCLUSIVE: /.test(l)).length} inconclusive, ${lines.filter((l) => / PASS: /.test(l)).length} passed`,
);
process.exit(0);
