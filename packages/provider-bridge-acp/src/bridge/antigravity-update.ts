import { realpath } from "node:fs/promises";
import path from "node:path";
import { execPortableFile } from "@bb/process-utils";
import {
  compareVersions,
  resolveExecutablePath,
  versionFrom,
} from "@bb/provider-bridge-protocol/bridge-kit";
import { z } from "zod";
import type { AcpUpdateContext } from "./provider-maintenance.js";

const CASK = "antigravity-cli";
const caskMarker = `${path.sep}Caskroom${path.sep}${CASK}${path.sep}`;
const outdatedSchema = z.object({
  casks: z.array(
    z.object({
      name: z.string(),
      current_version: z.string(),
      pinned: z.boolean().optional(),
    }),
  ),
});
const outdatedExitSchema = z.object({ code: z.literal(1), stdout: z.string() });

export async function checkAntigravityForUpdate(context: AcpUpdateContext) {
  const executable = await realpath(context.executable);
  const caskIndex = executable.lastIndexOf(caskMarker);
  if (caskIndex === -1) return null;
  const brew = await resolveExecutablePath(
    path.join(executable.slice(0, caskIndex), "bin", "brew"),
    context.env,
  );
  if (brew === null) return null;

  let stdout: string;
  let reportedOutdated = false;
  try {
    ({ stdout } = await execPortableFile(
      brew,
      ["outdated", "--cask", "--json=v2", CASK],
      {
        cwd: process.cwd(),
        env: {
          ...context.env,
          HOMEBREW_NO_AUTO_UPDATE: "1",
          HOMEBREW_NO_ANALYTICS: "1",
        },
        timeout: 10_000,
        maxBuffer: 1024 * 1024,
      },
    ));
  } catch (error) {
    const result = outdatedExitSchema.safeParse(error);
    if (!result.success) return null;
    stdout = result.data.stdout;
    reportedOutdated = true;
  }
  const outdated = outdatedSchema
    .parse(JSON.parse(stdout))
    .casks.find(({ name }) => name === CASK);
  if (outdated === undefined) {
    return reportedOutdated
      ? null
      : { latestVersion: context.currentVersion, command: null };
  }
  const latestVersion = versionFrom(
    outdated.current_version.split(",")[0] ?? null,
  );
  if (latestVersion === null) return null;
  const hasUpgrade =
    outdated.pinned !== true &&
    compareVersions(latestVersion, context.currentVersion) > 0;
  return {
    latestVersion,
    command: hasUpgrade
      ? {
          command: brew,
          args: ["upgrade", "--cask", CASK],
          displayCommand: `brew upgrade --cask ${CASK}`,
        }
      : null,
  };
}
