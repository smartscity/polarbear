import { describe, expect, it, vi } from "vitest";
import { APP_COMMANDS, type AppCommandId } from "../shared/commands/appCommandIds";
import { MARKDOWN_FORMAT_COMMANDS } from "../shared/commands/markdownFormatCommands";
import type { CommandRuntimeContext } from "./commandState";
import { dispatchAppCommand, type CommandRoutes } from "./dispatchAppCommand";

const context: CommandRuntimeContext = {
  activeDocumentId: "notes.md", activeViewMode: "live", selectedTreeItemId: "notes.md",
  repositoryBusy: false, repositoryConnected: true, repositoryLinked: true,
  sidebarOpen: true, theme: "light", workspaceOpen: true,
};

function fixture() {
  const direct = vi.fn(), format = vi.fn(), caption = vi.fn(), reserved = vi.fn();
  const handlers = Object.fromEntries(Object.values(APP_COMMANDS).map(id => [id, direct])) as Record<AppCommandId, typeof direct>;
  const routes: CommandRoutes = { ...handlers, format, caption, reserved };
  return { routes, direct, format, caption, reserved };
}

describe("desktop command dispatch", () => {
  it("blocks every route except quit while a draft recovery decision is pending", () => {
    const { routes, direct, format, caption, reserved } = fixture();
    const quit = vi.fn();
    routes["app.quit"] = quit;
    for (const id of Object.values(APP_COMMANDS)) dispatchAppCommand(context, true, routes, id);
    expect(quit).toHaveBeenCalledOnce();
    for (const callback of [direct, format, caption, reserved]) expect(callback).not.toHaveBeenCalled();
  });

  it("rejects stale menu actions using current document and provider availability", () => {
    const { routes, direct, format } = fixture();
    dispatchAppCommand({ ...context, activeViewMode: "preview" }, false, routes, "format.bold");
    dispatchAppCommand({ ...context, activeDocumentId: "" }, false, routes, "file.save");
    dispatchAppCommand({ ...context, repositoryBusy: true }, false, routes, "repository.syncNow");
    expect(format).not.toHaveBeenCalled();
    expect(direct).not.toHaveBeenCalled();
  });

  it("routes transactions, image insertion and local editing commands to distinct owners", () => {
    const { routes, direct, format, caption, reserved } = fixture();
    for (const id of MARKDOWN_FORMAT_COMMANDS) dispatchAppCommand(context, false, routes, id);
    dispatchAppCommand(context, false, routes, "format.insertImage");
    dispatchAppCommand(context, false, routes, "caption.export");
    dispatchAppCommand(context, false, routes, "table.column.select");
    dispatchAppCommand(context, false, routes, "edit.paste");
    expect(format.mock.calls).toEqual(MARKDOWN_FORMAT_COMMANDS.map(id => [id]));
    expect(direct).toHaveBeenCalledOnce();
    expect(caption).toHaveBeenCalledExactlyOnceWith("caption.export");
    expect(reserved.mock.calls).toEqual([["table.column.select"], ["edit.paste"]]);
  });

  it("forwards the original drag target and source to the move command only", () => {
    const { routes, direct } = fixture();
    const move = vi.fn();
    routes["file.move"] = move;
    const payload = { sourcePath: "notes.md", targetParentPath: "archive" };
    dispatchAppCommand(context, false, routes, "file.move", payload);
    expect(move).toHaveBeenCalledExactlyOnceWith(payload);
    expect(direct).not.toHaveBeenCalled();
  });
});
