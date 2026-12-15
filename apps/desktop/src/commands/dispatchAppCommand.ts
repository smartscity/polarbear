import type { AppCommand, AppCommandPayload } from "../shared/commands/appCommandTypes";
import { isMarkdownFormatCommand, type MarkdownFormatCommand } from "../shared/commands/markdownFormatCommands";
import { getCommandState, type CommandRuntimeContext } from "./commandState";

type CaptionCommand = Extract<AppCommand, `caption.${string}`>;
type LocalCommand = Extract<AppCommand, `table.${string}` | "edit.copy" | "edit.cut" | "edit.paste">;
type DirectCommand = Exclude<AppCommand, MarkdownFormatCommand | CaptionCommand | LocalCommand>;

export type CommandHandlers<Id extends AppCommand = DirectCommand> =
  Record<Id, (payload?: AppCommandPayload) => void>;

export type CommandRoutes = CommandHandlers & {
  format: (command: MarkdownFormatCommand) => void;
  caption: (command: CaptionCommand) => void;
  reserved: (command: LocalCommand) => void;
};

function isCaptionCommand(command: AppCommand): command is CaptionCommand {
  return command.startsWith("caption.");
}

function isLocalCommand(command: AppCommand): command is LocalCommand {
  return command.startsWith("table.") || command === "edit.copy" || command === "edit.cut" || command === "edit.paste";
}

/** Menu, shortcut and toolbar actions must pass the same checks at execution time. */
export function dispatchAppCommand(
  context: CommandRuntimeContext,
  recoveringDrafts: boolean,
  routes: CommandRoutes,
  command: AppCommand,
  payload?: AppCommandPayload,
) {
  if (recoveringDrafts && command !== "app.quit") return;
  if (!getCommandState(command, context).enabled) return;
  if (isMarkdownFormatCommand(command)) return routes.format(command);
  if (isCaptionCommand(command)) return routes.caption(command);
  if (isLocalCommand(command)) return routes.reserved(command);
  routes[command](payload);
}
