import { describe, expect, it, vi } from "vite-plus/test";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { managedPolicyDeniedMessage } from "@t3tools/contracts/managedPolicy";

import { clearBrowserProfileData } from "~/browser/browserProfileData";

import { importPolicyRefusal } from "../browserImport/browserImportLauncher.logic";

const environmentId = "environment-a" as EnvironmentId;
const secondEnvironmentId = "environment-b" as EnvironmentId;

describe("clearBrowserProfileData with server browsers", () => {
  it("clears server-hosted profiles without a desktop bridge", async () => {
    const clear = vi.fn().mockResolvedValue(undefined);
    await clearBrowserProfileData(null, [environmentId, secondEnvironmentId], "profile-a", {
      environmentIds: [secondEnvironmentId],
      clear,
    });
    expect(clear).toHaveBeenCalledExactlyOnceWith(secondEnvironmentId, "profile-a");
  });

  it("clears both copies and fails when the server copy fails", async () => {
    const bridge = {
      clearCookies: vi.fn().mockResolvedValue(undefined),
      clearCache: vi.fn().mockResolvedValue(undefined),
    };
    const failure = new Error("server failed");
    await expect(
      clearBrowserProfileData(bridge, [environmentId], "profile-a", {
        environmentIds: [environmentId],
        clear: vi.fn().mockRejectedValue(failure),
      }),
    ).rejects.toBe(failure);
    expect(bridge.clearCookies).toHaveBeenCalledWith(environmentId, "profile-a");
  });
});

const failure = (reason: string) => ({
  message: `Importing cookies from chrome failed: ${reason}.`,
});

describe("importPolicyRefusal", () => {
  it("recovers a managed policy's refusal from the IPC-wrapped message", () => {
    const denied = managedPolicyDeniedMessage("Example Corp", "importing browser cookies");
    expect(
      importPolicyRefusal({
        message: `Error invoking remote method 'desktop:preview-import-cookies': BrowserImportPolicyError: ${denied}`,
      }),
    ).toBe(denied);
    const unreadable =
      "The managed policy at C:\\Program Files\\T3Code\\policy.json could not be read, so importing browser cookies is not allowed.";
    expect(importPolicyRefusal({ message: `Error: ${unreadable}` })).toBe(unreadable);
  });

  it("leaves other failures to their reason token", () => {
    expect(importPolicyRefusal(failure("readFailed"))).toBeUndefined();
  });
});
