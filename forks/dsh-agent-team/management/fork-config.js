// Active-fork configuration target for DSH 0.3.0+ single-row bundle.
// Both the row id and its exact module specifier must identify one active entry.
export const FORK_PACKAGE = '@local/dsh-agent-team-fork';
export const FORK_BOARD_ROW_ID = 'fork-board';
const ACTIVE_FIBER_STATE = 2;

function entries(ctx) {
  if (!ctx?.configEditor || typeof ctx.configEditor.entries !== 'function') return [];
  return ctx.configEditor.entries();
}

function activeEntry(ctx, id, name, label) {
  const matches = entries(ctx).filter(entry => entry?.options?.id === id);
  if (matches.length === 0) throw new Error(`${label} configuration is unavailable (missing active row ${id}).`);
  if (matches.length > 1) throw new Error(`${label} configuration is ambiguous (${matches.length} rows with id ${id}).`);
  const entry = matches[0];
  if (entry.options?.name !== name) {
    throw new Error(`${label} row ${id} is bound to ${String(entry.options?.name)}, expected ${name}.`);
  }
  if (!entry.fiber || entry.fiber.state !== ACTIVE_FIBER_STATE) {
    throw new Error(`${label} row ${id} is not active.`);
  }
  return entry;
}

/** Exact active single-row plugin entry: id `fork-board` + bare package specifier. */
export function forkBoardConfigEntry(ctx) {
  return activeEntry(ctx, FORK_BOARD_ROW_ID, FORK_PACKAGE, 'Fork Team board');
}
