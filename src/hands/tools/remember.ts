import type { Tool } from '../tool-run.js';

/** The tool remember. */
export const rememberTool: Tool = async ({ act }, a) => {
  return act('REMEMBER', a.quiet === true ? { fact: a.fact, quiet: true } : { fact: a.fact });
};
