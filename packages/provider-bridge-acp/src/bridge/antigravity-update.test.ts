import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ANTIGRAVITY_ACP_DIALECT } from "../dialect.js";
import {
  getAcpProviderInstallationRun,
  getAcpProviderInstallationStatus,
} from "./provider-maintenance.js";

describe.runIf(process.platform !== "win32")(
  "Antigravity CLI maintenance",
  () => {
    let prefix: string;
    afterEach(async () => {
      await rm(prefix, { recursive: true, force: true });
    });

    async function fixture(stdout: string, exitCode: number, managed = true) {
      prefix = await mkdtemp(path.join(tmpdir(), "bb-agy-cask-"));
      const bin = path.join(prefix, "bin");
      const cask = path.join(
        prefix,
        "Caskroom",
        "antigravity-cli",
        "1.5.15,123",
      );
      const executable = path.join(cask, "agy");
      const command = path.join(bin, "agy");
      const brew = path.join(bin, "brew");
      await mkdir(bin, { recursive: true });
      if (managed) {
        await mkdir(cask, { recursive: true });
        await symlink(executable, command);
      }
      await writeFile(
        managed ? executable : command,
        '#!/bin/sh\nprintf "1.5.15\\n"\n',
        {
          mode: 0o755,
        },
      );
      await writeFile(
        brew,
        `#!/bin/sh
[ "$*" = "outdated --cask --json=v2 antigravity-cli" ] || exit 2
[ "$HOMEBREW_NO_AUTO_UPDATE" = "1" ] || exit 2
printf '%s\\n' '${stdout}'
exit ${exitCode}
`,
        { mode: 0o755 },
      );
      return {
        brew,
        target: {
          command,
          maintenance: ANTIGRAVITY_ACP_DIALECT.maintenance,
          env: process.env,
        },
      };
    }

    function candidate(version: string, pinned = false) {
      return JSON.stringify({
        casks: [{ name: "antigravity-cli", current_version: version, pinned }],
      });
    }

    it.each([0, 1])(
      "plans a native upgrade from Homebrew's JSON with exit code %s",
      async (code) => {
        const { brew, target } = await fixture(candidate("1.5.25,456"), code);
        expect(await getAcpProviderInstallationStatus(target)).toMatchObject({
          currentVersion: "1.5.15",
          latestVersion: "1.5.25",
          needsUpdate: true,
          installAction: {
            kind: "update",
            command: "brew upgrade --cask antigravity-cli",
          },
        });
        expect(
          await getAcpProviderInstallationRun({ ...target, action: "update" }),
        ).toEqual({
          available: true,
          command: {
            command: await realpath(brew),
            args: ["upgrade", "--cask", "antigravity-cli"],
            displayCommand: "brew upgrade --cask antigravity-cli",
          },
          verification: { kind: "version_changed", previousVersion: "1.5.15" },
        });
        await writeFile(brew, "#!/bin/sh\nprintf '%s\\n' '{\"casks\":[]}'\n", {
          mode: 0o755,
        });
        expect(
          await getAcpProviderInstallationRun({ ...target, action: "update" }),
        ).toMatchObject({
          available: false,
        });
      },
    );

    it.each([
      ["current", '{"casks":[]}', 0, true, "1.5.15"],
      ["same CLI version", candidate("1.5.15,456"), 0, true, "1.5.15"],
      ["pinned", candidate("1.5.25,456", true), 0, true, "1.5.25"],
      ["failed", candidate("1.5.25,456"), 2, true, null],
      ["invalid", "bad JSON", 0, true, null],
      ["outside Homebrew", candidate("1.5.25,456"), 0, false, null],
    ])(
      "keeps the installed version without an action when %s",
      async (_, out, code, managed, latest) => {
        const { target } = await fixture(out, code, managed);
        expect(await getAcpProviderInstallationStatus(target)).toMatchObject({
          currentVersion: "1.5.15",
          latestVersion: latest,
          installAction: null,
          needsUpdate: false,
        });
      },
    );
  },
);
