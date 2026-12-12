import { expect, it } from "vitest";
import type { RepositoryBinding, RepositorySyncStatus } from "./repositoryApi";
import { canApply, sameDestination } from "./syncReview";

const binding: RepositoryBinding = {
  workspaceRef: "/test", provider: "gitlab", owner: "owner", repo: "repo", branch: "main",
  remotePath: "docs", baseUrl: "https://example.invalid", manifest: {},
};

it.each(["workspaceRef", "provider", "owner", "repo", "branch", "remotePath", "baseUrl"])(
  "requires an unchanged %s before confirming a sync", field => {
    expect(sameDestination(binding, { ...binding, [field]: "changed" })).toBe(false);
    expect(sameDestination(binding, null)).toBe(false);
    expect(sameDestination(binding, { ...binding })).toBe(true);
  },
);

it("requires a bound, conflict-free review and permits an empty baseline checkpoint", () => {
  const status: RepositorySyncStatus = {
    binding, localChanges: 0, remoteChanged: false, conflicts: [], planId: "review", changes: [],
  };
  expect(canApply(status)).toBe(true);
  expect(canApply({ ...status, binding: null })).toBe(false);
  expect(canApply({ ...status, planId: null })).toBe(false);
  expect(canApply({ ...status, conflicts: ["conflict.md"] })).toBe(false);
  expect(canApply({ ...status, changes: [{ path: "a.md", action: "conflict" }] })).toBe(false);
});
